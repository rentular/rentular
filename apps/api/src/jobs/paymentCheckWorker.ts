import { Worker, Queue } from "bullmq";
import { eq, and, lt, inArray, or, isNull, ne, notLike } from "drizzle-orm";
import {
  getDb,
  payments,
  leases,
  leaseTenants,
  tenants,
  paymentFollowUpSettings,
  paymentReminders,
  bankConnections,
  properties,
  users,
} from "@rentular/db";
import { BALANCE_CHECK_CRON } from "@rentular/shared";
import {
  determineReminderLevel,
  decideFinalReminder,
  resolveSmsTemplate,
  DEFAULT_SETTINGS,
  FALLBACK_TENANT_LANGUAGE,
  FINAL_REMINDER_HOLD_DAYS,
} from "../services/paymentFollowUp";
import {
  fmtDueDate,
  isReminderTestPhase,
  resolveReminderChannel,
  sendReminderViaPreferredChannel,
} from "../services/reminderChannel";
import { sendLandlordLateEmail } from "../services/landlordLateEmail";
import { getLandlordNotificationRecipients } from "../lib/notificationRecipients";
import { getLeaseEmailRecipients } from "../lib/leaseRecipients";
import { copyAlreadyQueued, copySubject, queueTenantCopy } from "../services/tenantCopyEmail";
import { syncBankConnection } from "../services/bankConnectionSync";
import {
  createMonitoringGuard,
  runReauthWarnings,
  warnConnectionNow,
  type StaleMonitoring,
} from "../services/bankReauthWarnings";
import { queueSms } from "./smsQueueWorker";
import { getSmsAllowance, SmsNotAllowedError } from "../lib/billing";
import { isSmsConfigured, normalizePhoneNumber } from "../lib/sms";
import { isWhatsAppConfigured } from "../lib/whatsapp";
import { sendWhatsAppLogged } from "../lib/communicationLog";
import { getScheduleTimezone, todayInZone } from "../lib/timezone";
import { renderTemplate } from "../lib/email";
import { ensureExpectedPaymentsForAllActive, depositNoteLike } from "../services/expectedPayments";
import type { SupportedLanguage } from "@rentular/shared";
import {
  indexationDateFor,
  loadIndexRecords,
  loadMonthStatus,
  rowIdsForMonth,
} from "../services/monthReceived";
import { formatReminderAmount, type RemainderContext } from "../services/reminderText";
import { sweepRemainderRows } from "../services/remainderRows";
import { isOverdueReminderRow } from "../services/reminderRows";
import { isSepaAutoCollectEnabled } from "../services/sepaCollection";
import { holdForWaitingTransfer, loadWaitingTransfer } from "../services/transferReview";
import { autoAssignByIban } from "../services/ibanMatcher";
import { autoAssignByAmount } from "../services/amountMatcher";
import { beforeTrackingWindow, cappedReminderAmount, loadContractBalance } from "../services/contractBalance";
import {
  combineReminder,
  companionRow,
  daysBetween,
  isMuteActive,
  isOpenRentRow,
  ladderState,
  muteOf,
  mutedRows,
  planForPayment,
  type Mute,
} from "../services/reminderMute";
import type { CarriedAmount } from "../services/reminderText";

/** Every row of a lease, with what the mute and reminder rules need. */
async function loadLeaseRows(db: ReturnType<typeof getDb>, leaseId: string) {
  return db
    .select({
      id: payments.id,
      status: payments.status,
      amount: payments.amount,
      dueDate: payments.dueDate,
      paidDate: payments.paidDate,
      notes: payments.notes,
      isIgnored: payments.isIgnored,
    })
    .from(payments)
    .where(eq(payments.leaseId, leaseId));
}

type LeaseRow = Awaited<ReturnType<typeof loadLeaseRows>>[number];

/** The contract's reminder mute, or null. */
async function loadMute(db: ReturnType<typeof getDb>, leaseId: string): Promise<Mute | null> {
  const row = (
    await db
      .select({ remindersMutedUntil: leases.remindersMutedUntil, remindersMutedAt: leases.remindersMutedAt })
      .from(leases)
      .where(eq(leases.id, leaseId))
      .limit(1)
  )[0];
  return row ? muteOf(row) : null;
}

/**
 * The settlement of every open row a mute involves: the rows that were muted
 * and the rent due on the mute end date. Other rows are not looked at.
 */
async function muteSettlements(
  db: ReturnType<typeof getDb>,
  lease: Parameters<typeof periodSettlement>[1],
  rows: LeaseRow[],
  mute: Mute | null,
  today: string,
): Promise<Map<string, Awaited<ReturnType<typeof periodSettlement>>>> {
  const out = new Map<string, Awaited<ReturnType<typeof periodSettlement>>>();
  if (!mute) return out;
  const involved = [...mutedRows(rows, mute), companionRow(rows, mute)].filter(
    (r): r is LeaseRow => !!r && isOpenRentRow(r),
  );
  for (const r of involved) out.set(r.id, await periodSettlement(db, lease, r.dueDate, today));
  return out;
}

/**
 * Run the account-number and amount matchers over the transfers already
 * imported, right before tenant reminders go out. The 19:00 sync runs them
 * too, but if it was slow or failed for one connection, a tenant who paid
 * would otherwise be reminded on stale data. Local work only: no bank call.
 */
async function rematchImportedTransfers(db: ReturnType<typeof getDb>): Promise<void> {
  const conns = await db
    .select({ id: bankConnections.id, ownerId: bankConnections.ownerId })
    .from(bankConnections)
    .where(eq(bankConnections.status, "active"));
  let assigned = 0;
  for (const conn of conns) {
    try {
      assigned += await autoAssignByIban(db, conn.ownerId, conn.id);
      assigned += await autoAssignByAmount(db, conn.ownerId, conn.id);
    } catch (err) {
      console.error(`[PaymentCheck] rematch failed for connection ${conn.id}:`, err);
    }
  }
  console.log(`[PaymentCheck] pre-reminder matching: ${assigned} transfer(s) booked`);
}

const QUEUE_NAME = "payment-check";

/**
 * How far a rent period is settled, using the exact rule from monthReceived:
 * the rent in force on the due date plus charges minus deductions, fully
 * received to the cent by paid rows or ledger allocations. Used so the worker
 * never duns or sends a due/overdue notice for rent recorded paid (the ledger
 * can leave the auto-generated pending record behind), and so a partially paid
 * period asks only for what is still missing.
 */
async function periodSettlement(
  db: ReturnType<typeof getDb>,
  lease: {
    id: string;
    monthlyRent: string | null;
    monthlyCharges: string | null;
    paymentDay: number | null;
  },
  dueDate: string,
  today: string,
): Promise<{
  settled: boolean;
  received: number;
  shortfall: number;
  remainder: RemainderContext | null;
  /** What the whole contract owes; null when it was not computed (no rent set). */
  owed: number | null;
}> {
  if (!(Number(lease.monthlyRent || 0) > 0)) {
    return { settled: false, received: 0, shortfall: 0, remainder: null, owed: null };
  }
  const s = await loadMonthStatus(db, lease, String(dueDate).slice(0, 7));
  // Reminders follow the contract balance: an even contract, or one in
  // credit, is never reminded, and a month never asks more than it owes. An
  // open row for a month before the tracking window is a leftover of the
  // expected-payments generator, never a debt.
  const balance = await loadContractBalance(db, lease.id, today);
  const owed = balance ? balance.owed : null;
  if (balance && beforeTrackingWindow(balance, String(dueDate).slice(0, 7))) {
    return { settled: true, received: s.received, shortfall: 0, remainder: null, owed };
  }
  if (owed != null && !(owed > 0)) {
    return { settled: true, received: s.received, shortfall: 0, remainder: null, owed };
  }
  let remainder: RemainderContext | null = null;
  if (s.received > 0.01 && !s.settled && (owed == null || s.shortfall <= owed)) {
    const records =
      s.oldRent != null ? ((await loadIndexRecords(db, [lease.id])).get(lease.id) ?? []) : [];
    remainder = {
      expected: s.expected,
      received: s.received,
      oldRent: s.oldRent,
      indexationDate: s.oldRent != null ? indexationDateFor(records, s.dueDate) : null,
    };
  }
  return { settled: s.settled, received: s.received, shortfall: s.shortfall, remainder, owed };
}

/**
 * What a reminder asks for: the shortfall when part was paid, else the row
 * amount, capped at what the whole contract owes.
 */
function amountDueFor(
  s: { settled: boolean; received: number; shortfall: number; owed: number | null },
  rowAmount: string | number,
): number {
  const month = s.received > 0.01 && !s.settled ? s.shortfall : Number(rowAmount);
  if (s.owed == null) return month;
  return cappedReminderAmount(month, s.owed) ?? 0;
}

const connection = {
  host: process.env.REDIS_HOST || "localhost",
  port: Number(process.env.REDIS_PORT) || 6379,
  maxRetriesPerRequest: null,
};

const paymentCheckQueue = new Queue(QUEUE_NAME, { connection });

/** Daily re-login warnings for bank connections, in the morning. */
const REAUTH_WARNING_CRON = "0 9 * * *";

/**
 * While the bank data behind a lease is stale (its connection expired or
 * failed), no automatic tenant message goes out for it: the tenant may well
 * have paid. The landlord gets the "expired" re-login warning instead, once.
 */
async function holdForStaleBank(stale: StaleMonitoring | null, what: string, paymentId: string): Promise<boolean> {
  if (!stale) return false;
  console.log(
    `[PaymentCheck] ${what} held for ${paymentId}: bank connection ${stale.connectionId} (${stale.bankName}) needs a re-login`,
  );
  try {
    await warnConnectionNow(stale.connectionId);
  } catch (err) {
    console.error(`[PaymentCheck] re-login warning failed for ${stale.connectionId}:`, err);
  }
  return true;
}

// Process payment checks

/**
 * Send a friendly SMS to tenants whose rent is due today and still unpaid, if
 * their landlord enabled it. Runs in the evening after the payment sync, once
 * per payment, in the tenant's language. Skipped entirely in test phase.
 */
async function sendDueDateTenantSms(
  db: ReturnType<typeof getDb>,
  today: string,
): Promise<void> {
  if ((!isSmsConfigured() && !isWhatsAppConfigured()) || isReminderTestPhase()) return;
  const staleBankFor = createMonitoringGuard(db);
  try {
    await ensureExpectedPaymentsForAllActive();
  } catch (err) {
    console.error("[PaymentCheck] due-sms generation failed:", err);
  }

  const dueToday = await db
    .select({
      paymentId: payments.id,
      amount: payments.amount,
      dueDate: payments.dueDate,
      leaseId: payments.leaseId,
    })
    .from(payments)
    .where(
      and(
        eq(payments.dueDate, today),
        eq(payments.status, "pending"),
        eq(payments.isIgnored, false),
        or(isNull(payments.notes), notLike(payments.notes, depositNoteLike)),
      ),
    );

  let sent = 0;
  for (const p of dueToday) {
    try {
      const lease = (
        await db
          .select({
            id: leases.id,
            ownerId: leases.ownerId,
            propertyId: leases.propertyId,
            status: leases.status,
            monthlyRent: leases.monthlyRent,
            monthlyCharges: leases.monthlyCharges,
            paymentDay: leases.paymentDay,
            bankAccountId: leases.bankAccountId,
          })
          .from(leases)
          .where(eq(leases.id, p.leaseId))
          .limit(1)
      )[0];
      if (!lease) continue;
      // No rent is asked for on a draft contract, here as in the overdue pass
      // (see reminderRows.ts). Terminated and expired leases are not skipped.
      if (lease.status === "draft") continue;
      const settlement = await periodSettlement(db, lease, p.dueDate, today);
      if (settlement.settled) continue;
      if (await holdForStaleBank(await staleBankFor(lease), "due-date message", p.paymentId)) continue;
      const amountDue = amountDueFor(settlement, p.amount);

      // A muted contract gets no due-date message either. And on the mute end
      // date the evening reminder asks for this rent together with the muted
      // amounts, so no separate nudge goes out.
      const mute = await loadMute(db, p.leaseId);
      if (isMuteActive(mute, today)) continue;
      if (mute && mute.until === String(p.dueDate).slice(0, 10)) {
        const leaseRows = await loadLeaseRows(db, p.leaseId);
        const settlements = await muteSettlements(db, lease, leaseRows, mute, today);
        const muted = mutedRows(leaseRows, mute).filter((r) => settlements.get(r.id)?.settled === false);
        if (muted.length > 0) continue;
      }

      // The landlord's own short text is read here too, so the due-date nudge
      // uses the same template the overdue reminders use (D-15).
      const settings = (
        await db
          .select({
            enabled: paymentFollowUpSettings.smsDueReminderEnabled,
            smsTemplates: paymentFollowUpSettings.smsTemplates,
            smsFriendlyMessage: paymentFollowUpSettings.smsFriendlyMessage,
          })
          .from(paymentFollowUpSettings)
          .where(eq(paymentFollowUpSettings.ownerId, lease.ownerId))
          .limit(1)
      )[0];
      if (!settings?.enabled) continue;

      const tenant = (
        await db
          .select({
            firstName: tenants.firstName,
            lastName: tenants.lastName,
            phone: tenants.phone,
            language: tenants.language,
            preferredChannel: tenants.preferredChannel,
          })
          .from(leaseTenants)
          .innerJoin(tenants, eq(tenants.id, leaseTenants.tenantId))
          .where(and(eq(leaseTenants.leaseId, p.leaseId), eq(leaseTenants.isPrimary, true)))
          .limit(1)
      )[0];
      if (!tenant?.phone) continue;
      // The due-date nudge goes over SMS or WhatsApp (short message). Tenants who
      // prefer email get the normal overdue escalation instead, not a due-day ping.
      let dueChannel: "sms" | "whatsapp" =
        tenant.preferredChannel === "whatsapp" ? "whatsapp" : "sms";
      if (dueChannel === "whatsapp" && !isWhatsAppConfigured()) continue;

      // The landlord's plan may not cover SMS. The nudge then goes over
      // WhatsApp, and without a bridge it is dropped rather than replaced by an
      // email: there is no due-day email variant by design, and the tenant is
      // still reached by the normal overdue escalation a few days later
      // (BILL-03, D-17).
      if (dueChannel === "sms") {
        const allowance = await getSmsAllowance(lease.ownerId);
        if (!allowance.allowed) {
          if (isWhatsAppConfigured()) {
            dueChannel = "whatsapp";
            console.log(
              `[PaymentCheck] SMS not allowed (${allowance.reason}) for owner ${lease.ownerId}; due-date nudge by WhatsApp`,
            );
          } else {
            console.log(
              `[PaymentCheck] SMS not allowed (${allowance.reason}) for owner ${lease.ownerId}; due-date nudge skipped (tenant reached by the normal email escalation)`,
            );
            continue;
          }
        }
      }

      // Once per payment.
      const already = await db
        .select({ id: paymentReminders.id })
        .from(paymentReminders)
        .where(and(eq(paymentReminders.paymentId, p.paymentId), inArray(paymentReminders.channel, ["sms", "whatsapp"])));
      if (already.length > 0) continue;

      const prop = (
        await db
          .select({ name: properties.name })
          .from(properties)
          .where(eq(properties.id, lease.propertyId))
          .limit(1)
      )[0];

      const lang = (tenant.language || FALLBACK_TENANT_LANGUAGE) as SupportedLanguage;
      const tpl = resolveSmsTemplate(settings.smsTemplates, settings.smsFriendlyMessage, lang, "friendly");
      const tenantName = `${tenant.firstName} ${tenant.lastName}`.trim();

      // A transfer that may already pay this rent is waiting for review: no nudge.
      const waiting = await loadWaitingTransfer(db, {
        leaseId: p.leaseId,
        ownerId: lease.ownerId,
        dueDate: String(p.dueDate),
        amount: amountDue,
      });
      if (waiting) {
        await holdForWaitingTransfer(db, {
          hit: waiting,
          paymentId: p.paymentId,
          leaseId: p.leaseId,
          ownerId: lease.ownerId,
          tenantName,
          propertyName: prop?.name || "",
          amount: amountDue,
          dueDate: String(p.dueDate),
          what: "due-date message",
        });
        continue;
      }
      const body = renderTemplate(tpl, {
        tenantName,
        amount: formatReminderAmount(amountDue, lang),
        dueDate: fmtDueDate(p.dueDate),
        propertyName: prop?.name || "",
        daysPastDue: "0",
        ownerName: "",
      });

      const dueLog = {
        ownerId: lease.ownerId,
        leaseId: p.leaseId,
        type: "due_date_sms" as const,
        recipientName: tenantName,
        metadata: { trigger: "schedule", paymentId: p.paymentId, amount: amountDue },
      };
      // The nudge has no email variant for the tenant by design, but a tenant
      // whose correspondence goes to an administrator is still owed the copy
      // once a send is attempted, whether or not the phone send succeeds.
      const dueCopy = (await getLeaseEmailRecipients(p.leaseId)).copyOnly;
      let dueCopySent = false;
      const queueDueCopy = async (usedChannel: "sms" | "whatsapp"): Promise<void> => {
        if (!dueCopy || dueCopySent) return;
        dueCopySent = true;
        try {
          const already = await copyAlreadyQueued({
            leaseId: p.leaseId,
            type: "due_date_sms",
            paymentId: p.paymentId,
            since: String(p.dueDate).slice(0, 10),
          });
          if (already) return;
          await queueTenantCopy({
            copy: dueCopy,
            subject: copySubject(tenant.language, tenantName),
            body,
            copyOf: usedChannel,
            meta: dueLog,
          });
        } catch (err) {
          console.error(`[PaymentCheck] due-date copy failed for ${p.paymentId}:`, err);
        }
      };

      try {
        if (dueChannel === "whatsapp") {
          await sendWhatsAppLogged({ to: normalizePhoneNumber(tenant.phone), body }, dueLog);
        } else {
          try {
            await queueSms({ to: normalizePhoneNumber(tenant.phone), body }, undefined, dueLog);
          } catch (err) {
            if (!(err instanceof SmsNotAllowedError)) throw err;
            // Refused at the queue: another send took the last slot since the
            // allowance was read. Same handling as above.
            if (!isWhatsAppConfigured()) {
              console.log(
                `[PaymentCheck] SMS not allowed (${err.reason}) for owner ${lease.ownerId} at queue time; due-date nudge skipped (tenant reached by the normal email escalation)`,
              );
              continue;
            }
            dueChannel = "whatsapp";
            console.log(
              `[PaymentCheck] SMS not allowed (${err.reason}) for owner ${lease.ownerId} at queue time; due-date nudge by WhatsApp`,
            );
            await sendWhatsAppLogged({ to: normalizePhoneNumber(tenant.phone), body }, dueLog);
          }
        }
      } catch (err) {
        // The send failed and the evening job will try again tomorrow. The
        // copy still goes out now, and copyAlreadyQueued stops it repeating.
        await queueDueCopy(dueChannel);
        throw err;
      }
      await queueDueCopy(dueChannel);
      // The channel recorded is the one the message really went out on.
      await db.insert(paymentReminders).values({
        id: crypto.randomUUID(),
        paymentId: p.paymentId,
        type: "friendly",
        channel: dueChannel,
        sentAt: new Date(),
      });
      sent++;
    } catch (err) {
      console.error(`[PaymentCheck] due-date SMS failed for ${p.paymentId}:`, err);
    }
  }
  console.log(`[PaymentCheck] due-date tenant SMS: sent ${sent}`);
}

const worker = new Worker(
  QUEUE_NAME,
  async (job) => {
    const db = getDb();
    const today = todayInZone(getScheduleTimezone());

    // Dedicated evening job (~19:15 local): a friendly due-date SMS to tenants,
    // run after the 19:00 payment sync so people who already paid aren't nudged.
    if (job.name === "bank-reauth-warnings") {
      await runReauthWarnings();
      return { ok: true };
    }

    if (job.name === "due-reminder-sms") {
      await rematchImportedTransfers(db);
      await sendDueDateTenantSms(db, today);
      return { ok: true };
    }

    console.log(
      `[PaymentCheck] Running balance check at ${new Date().toISOString()}`
    );

    // Overdue tenant reminders run ONLY in the dedicated evening job (19:15),
    // after the 19:00 bank sync, so tenants who paid today are excluded and
    // nobody is texted at 02:00/12:00. Balance-check runs skip this block.
    if (job.name === "overdue-reminders") {
    // =======================================================
    // Phase A: Overdue payment reminders
    // =======================================================
    console.log("[PaymentCheck] Phase A: Checking overdue payments...");

    // Book any transfer that came in but was not matched yet, so nobody who
    // paid is reminded.
    try {
      await rematchImportedTransfers(db);
    } catch (err) {
      console.error("[PaymentCheck] pre-reminder matching failed:", err);
    }

    // A partly paid month gets a pending row for exactly the missing amount
    // first, so it is reminded like any unpaid rent below.
    try {
      const r = await sweepRemainderRows(db, today);
      console.log(
        `[PaymentCheck] remainder rows: ${r.inserted} added, ${r.updated} updated, ${r.cancelled} cancelled`,
      );
    } catch (err) {
      console.error("[PaymentCheck] remainder sweep failed:", err);
    }

    const overduePayments = await db
      .select({
        paymentId: payments.id,
        amount: payments.amount,
        dueDate: payments.dueDate,
        status: payments.status,
        leaseId: payments.leaseId,
        isIgnored: payments.isIgnored,
        notes: payments.notes,
        gocardlessPaymentId: payments.gocardlessPaymentId,
        sepaAutoRetriedAt: payments.sepaAutoRetriedAt,
        landlordNotifiedAt: payments.landlordNotifiedAt,
        landlordFinalNotifiedAt: payments.landlordFinalNotifiedAt,
        finalReminderHeldAt: payments.finalReminderHeldAt,
      })
      .from(payments)
      .where(
        and(
          lt(payments.dueDate, today),
          // Failed debits are candidates too: the rent is still owed. Which of
          // them are reminded is decided per row below, once the lease is
          // known (D-06, D-39).
          inArray(payments.status, ["pending", "failed"]),
          eq(payments.isIgnored, false),
          // Deposits (waarborg) are not dunned like rent.
          or(isNull(payments.notes), notLike(payments.notes, depositNoteLike))
        )
      );

    let sentCount = 0;
    const staleBankFor = createMonitoringGuard(db);

    for (const payment of overduePayments) {
      try {
        // Get the lease (for ownerId, propertyId, late fee settings)
        const leaseData = await db
          .select({
            id: leases.id,
            ownerId: leases.ownerId,
            propertyId: leases.propertyId,
            status: leases.status,
            paymentMethod: leases.paymentMethod,
            gocardlessMandateId: leases.gocardlessMandateId,
            monthlyRent: leases.monthlyRent,
            monthlyCharges: leases.monthlyCharges,
            paymentDay: leases.paymentDay,
            latePaymentFeeEnabled: leases.latePaymentFeeEnabled,
            latePaymentFeeAmount: leases.latePaymentFeeAmount,
            latePaymentFeeEnforcement: leases.latePaymentFeeEnforcement,
            landlordLateNotify: leases.landlordLateNotify,
            bankAccountId: leases.bankAccountId,
          })
          .from(leases)
          .where(eq(leases.id, payment.leaseId))
          .limit(1);

        if (leaseData.length === 0) continue;
        const lease = leaseData[0]!;

        // A failed debit the daily job will still retry is not reminded yet;
        // every other failed debit is (D-06, D-39).
        if (
          !isOverdueReminderRow(payment, lease, {
            today,
            autoCollectEnabled: isSepaAutoCollectEnabled(),
          })
        ) {
          continue;
        }

        // Skip rent that has been recorded paid (a payment or ledger allocation
        // covers it), even if this pending record was left behind. When part of
        // the rent came in, only the rest is asked for.
        const settlement = await periodSettlement(db, lease, payment.dueDate, today);
        if (settlement.settled) continue;
        const ownDue = amountDueFor(settlement, payment.amount);

        // Reminders muted for the contract (see reminderMute.ts). While muted
        // nothing goes out for any open amount: no tenant reminder, no
        // landlord notice, no transfer-review hold. From the mute end date the
        // ladder starts over from that date, with one reminder covering all
        // amounts that were muted plus the rent due on that date.
        const leaseRows = await loadLeaseRows(db, payment.leaseId);
        const monthRowIds = [
          ...new Set([
            payment.paymentId,
            ...rowIdsForMonth(leaseRows, String(payment.dueDate).slice(0, 7), lease.paymentDay),
          ]),
        ];
        const mute = await loadMute(db, payment.leaseId);
        const muteSettled = await muteSettlements(db, lease, leaseRows, mute, today);
        const plan = planForPayment({
          payment: { id: payment.paymentId, status: payment.status, dueDate: String(payment.dueDate) },
          leaseRows,
          mute,
          today,
          isUnsettled: (r) => muteSettled.get(r.id)?.settled === false,
        });
        if (plan.kind === "paused") {
          console.log(`[PaymentCheck] reminders muted until ${plan.until}: nothing sent for ${payment.paymentId}`);
          continue;
        }
        if (plan.kind === "rides_along") {
          console.log(`[PaymentCheck] ${payment.paymentId} is reminded together with ${plan.lead.id} (mute ended)`);
          continue;
        }
        if (await holdForStaleBank(await staleBankFor(lease), "tenant reminder", payment.paymentId)) continue;
        const combined = combineReminder({
          plan,
          payment: { id: payment.paymentId, dueDate: String(payment.dueDate) },
          ownDue,
          owed: settlement.owed,
          extraFor: (row) => {
            const s = muteSettled.get(row.id);
            return s ? amountDueFor(s, row.amount) : 0;
          },
        });
        const amountDue = combined.amount;
        const carried: CarriedAmount[] = combined.carried;
        // The month sentence would describe only part of a combined amount.
        const remainderContext = carried.length > 0 ? null : settlement.remainder;
        // Rows whose reminders and landlord notices are recorded with this one.
        const stampRows = [payment.paymentId, ...combined.alsoRecord];

        // Primary tenant addressed, co-tenants copied on the reminder email.
        const tenantRec = await getLeaseEmailRecipients(payment.leaseId);
        if (!tenantRec.primary || !tenantRec.to) continue;
        const tenant = tenantRec.primary;

        // Get property name
        const propertyData = await db
          .select({ name: properties.name })
          .from(properties)
          .where(eq(properties.id, lease.propertyId))
          .limit(1);

        const propertyName = propertyData[0]?.name || "Unknown property";

        // Get owner name
        const ownerData = await db
          .select({ name: users.name, email: users.email, locale: users.locale })
          .from(users)
          .where(eq(users.id, lease.ownerId))
          .limit(1);

        const ownerName =
          ownerData[0]?.name || ownerData[0]?.email || "Your landlord";

        // A transfer that may already pay this rent came in but could not be
        // booked: send nothing to the tenant, and ask the landlord (once per
        // payment) to check it on the reconciliation page.
        const waiting = await loadWaitingTransfer(db, {
          leaseId: payment.leaseId,
          ownerId: lease.ownerId,
          dueDate: String(payment.dueDate),
          amount: amountDue,
        });
        if (waiting) {
          const reviewRecipients = await getLandlordNotificationRecipients(
            lease.propertyId,
            ownerData[0]?.email,
          );
          await holdForWaitingTransfer(db, {
            hit: waiting,
            paymentId: payment.paymentId,
            leaseId: payment.leaseId,
            ownerId: lease.ownerId,
            tenantName: `${tenant.firstName} ${tenant.lastName}`.trim(),
            propertyName,
            amount: amountDue,
            dueDate: String(payment.dueDate),
            to: reviewRecipients.to || undefined,
            cc: reviewRecipients.cc || undefined,
            what: "tenant reminder",
          });
          continue;
        }

        // Reminders already sent for this rent month, on any of its rows: a
        // remainder row continues the ladder of the month's paid rows, so the
        // tenant never gets the same level twice for one month. After a mute
        // only what was sent from the mute end date on counts.
        const existingReminders = await db
          .select({
            paymentId: paymentReminders.paymentId,
            type: paymentReminders.type,
            sentAt: paymentReminders.sentAt,
          })
          .from(paymentReminders)
          .where(inArray(paymentReminders.paymentId, monthRowIds));
        const ladder = ladderState({
          dueDate: String(payment.dueDate),
          restart: plan.kind === "resumed" ? plan.mute : null,
          reminders: existingReminders,
          landlordNotifiedAt: payment.landlordNotifiedAt,
          landlordFinalNotifiedAt: payment.landlordFinalNotifiedAt,
          finalReminderHeldAt: payment.finalReminderHeldAt,
          tz: getScheduleTimezone(),
        });
        const stamp = (set: Partial<typeof payments.$inferInsert>) =>
          db.update(payments).set(set).where(inArray(payments.id, stampRows));

        // Email the landlord (with one-click action links) the first time this
        // payment is seen late, if enabled for the contract. Once per payment.
        if (lease.landlordLateNotify && !ladder.landlordNotifiedAt) {
          const recipients = await getLandlordNotificationRecipients(
            lease.propertyId,
            ownerData[0]?.email,
          );
          if (recipients.to) {
            const dueMs = new Date(payment.dueDate).getTime();
            const daysLate = Math.max(
              0,
              Math.floor((Date.now() - dueMs) / 86_400_000),
            );
            try {
              await sendLandlordLateEmail({
                ownerId: lease.ownerId,
                leaseId: lease.id,
                paymentId: payment.paymentId,
                to: recipients.to,
                cc: recipients.cc,
                ownerLocale: ownerData[0]?.locale || "en",
                tenantName: `${tenant.firstName} ${tenant.lastName}`.trim(),
                propertyName,
                amount: amountDue,
                dueDate: payment.dueDate,
                daysPastDue: daysLate,
                kind: "late",
              });
              await stamp({ landlordNotifiedAt: new Date() });
            } catch (err) {
              console.error("[PaymentCheck] landlord late email failed:", err);
            }
          }
        }

        // Get owner's follow-up settings, fall back to DEFAULT_SETTINGS
        const settingsData = await db
          .select()
          .from(paymentFollowUpSettings)
          .where(eq(paymentFollowUpSettings.ownerId, lease.ownerId))
          .limit(1);

        const settings = settingsData[0] || null;

        // If settings exist but disabled, skip
        if (settings && !settings.enabled) continue;

        // Build the FollowUpSettings object
        const followUpSettings = settings
          ? {
              enabled: settings.enabled,
              friendlyReminderDays: settings.friendlyReminderDays,
              formalReminderDays: settings.formalReminderDays,
              finalReminderDays: settings.finalReminderDays,
              interestEnabled: settings.interestEnabled,
              annualInterestRate: Number(settings.annualInterestRate || "3.75"),
              // The templates go through exactly as they are on disk. Filling
              // them in here would hide the difference between a landlord's own
              // text and the English column default, which is the distinction
              // the resolver in paymentFollowUp.ts has to make (D-12, D-13).
              friendlySubject: settings.friendlySubject,
              friendlyBody: settings.friendlyBody,
              formalSubject: settings.formalSubject,
              formalBody: settings.formalBody,
              finalSubject: settings.finalSubject,
              finalBody: settings.finalBody,
              smsEnabled: settings.smsEnabled,
              smsFriendlyMessage: settings.smsFriendlyMessage,
              smsFormalMessage: settings.smsFormalMessage,
              smsFinalMessage: settings.smsFinalMessage,
              emailTemplates: settings.emailTemplates,
              smsTemplates: settings.smsTemplates,
            }
          : DEFAULT_SETTINGS;

        // Days past due, counted from the mute end date after a mute: the
        // landlord gave the tenant until then.
        const daysPastDue = daysBetween(ladder.referenceDate, today);
        const remindersSent = ladder.remindersSent;

        // Build the OverduePayment info object
        const paymentInfo = {
          paymentId: payment.paymentId,
          leaseId: payment.leaseId,
          amount: amountDue,
          dueDate: ladder.referenceDate,
          daysPastDue,
          tenantName: `${tenant.firstName} ${tenant.lastName}`,
          tenantEmail: tenantRec.to,
          tenantPhone: tenant.phone,
          tenantLanguage: (tenant.language || FALLBACK_TENANT_LANGUAGE) as SupportedLanguage,
          propertyName,
          ownerName,
          isIgnored: payment.isIgnored,
          remindersSent,
          latePaymentFeeEnabled: lease.latePaymentFeeEnabled,
          latePaymentFeeAmount: Number(
            lease.latePaymentFeeAmount || "15.00"
          ),
          latePaymentFeeEnforcement: lease.latePaymentFeeEnforcement,
          remainder: remainderContext,
          carried,
        };

        const level = determineReminderLevel(paymentInfo, followUpSettings);

        // The automatic third reminder is gated: the landlord is emailed first
        // and gets FINAL_REMINDER_HOLD_DAYS calendar days to mark the rent paid,
        // record the payment, or hold the reminder. The tenant gets nothing
        // until the hold period is over. Manual reminders are not gated.
        if (level === "final") {
          const decision = decideFinalReminder({
            landlordFinalNotifiedAt: ladder.landlordFinalNotifiedAt,
            finalReminderHeldAt: ladder.finalReminderHeldAt,
            now: new Date(),
          });

          if (decision === "notify_landlord") {
            // Sent regardless of the contract's landlordLateNotify toggle.
            const recipients = await getLandlordNotificationRecipients(
              lease.propertyId,
              ownerData[0]?.email,
            );
            if (!recipients.to) {
              console.log(
                `[PaymentCheck] no landlord recipient for final_pending on ${payment.paymentId}`,
              );
              continue;
            }
            const [y, m, d] = today.split("-").map(Number) as [number, number, number];
            const sendOn = new Date(Date.UTC(y, m - 1, d + FINAL_REMINDER_HOLD_DAYS))
              .toISOString()
              .slice(0, 10);
            const channel = resolveReminderChannel(tenant.preferredChannel, tenant.phone);
            try {
              await sendLandlordLateEmail({
                ownerId: lease.ownerId,
                leaseId: lease.id,
                paymentId: payment.paymentId,
                to: recipients.to,
                cc: recipients.cc,
                ownerLocale: ownerData[0]?.locale || "en",
                tenantName: `${tenant.firstName} ${tenant.lastName}`.trim(),
                propertyName,
                amount: amountDue,
                dueDate: payment.dueDate,
                daysPastDue,
                kind: "final_pending",
                channel,
                sendOn,
              });
              await stamp({ landlordFinalNotifiedAt: new Date() });
              console.log(
                `[PaymentCheck] Emailed landlord about pending third reminder for ${payment.paymentId} (sends ${sendOn} via ${channel})`,
              );
            } catch (err) {
              // Not stamped, so the next evening run retries the landlord email.
              console.error("[PaymentCheck] landlord final_pending email failed:", err);
            }
            continue;
          }

          if (decision === "wait" || decision === "held") {
            console.log(`[PaymentCheck] final reminder ${decision} for ${payment.paymentId}`);
            continue;
          }
          // "send": fall through to the normal send below.
        }

        if (level) {
          const usedChannel = await sendReminderViaPreferredChannel({
            payment: paymentInfo,
            level,
            settings: followUpSettings,
            ownerId: lease.ownerId,
            ownerEmail: ownerData[0]?.email,
            preferredChannel: tenant.preferredChannel,
            cc: tenantRec.cc,
            copy: tenantRec.copyOnly,
          });

          // Record the reminder, also on the rows it covered, so each keeps
          // its own ladder if the other gets paid.
          const sentAt = new Date();
          await db.insert(paymentReminders).values(
            stampRows.map((paymentId) => ({
              id: crypto.randomUUID(),
              paymentId,
              type: level,
              channel: usedChannel,
              sentAt,
            })),
          );

          sentCount++;
          console.log(
            `[PaymentCheck] Sent ${level} reminder for payment ${payment.paymentId} via ${usedChannel}`
          );
        }
      } catch (err) {
        console.error(
          `[PaymentCheck] Error processing payment ${payment.paymentId}:`,
          err
        );
      }
    }

    console.log(
      `[PaymentCheck] Processed ${overduePayments.length} overdue payments, sent ${sentCount} reminders`
    );
    return { ok: true };
    }

    // =======================================================
    // Phase A2: Due-today heads-up to the landlord / managers
    // A notice on the due date itself (before it is late), so the person who
    // manages the property knows rent is expected today. Owner is CC'd.
    // =======================================================
    console.log("[PaymentCheck] Phase A2: Checking rent due today...");
    try {
      // Make sure the current month's expected records exist so due-today rent
      // has a record to notify about and act on.
      await ensureExpectedPaymentsForAllActive();
    } catch (err) {
      console.error("[PaymentCheck] expected-payment generation failed:", err);
    }

    const dueToday = await db
      .select({
        paymentId: payments.id,
        amount: payments.amount,
        dueDate: payments.dueDate,
        leaseId: payments.leaseId,
      })
      .from(payments)
      .where(
        and(
          eq(payments.dueDate, today),
          eq(payments.status, "pending"),
          eq(payments.isIgnored, false),
          isNull(payments.landlordDueNotifiedAt),
          or(isNull(payments.notes), notLike(payments.notes, depositNoteLike))
        )
      );

    let dueSent = 0;
    for (const payment of dueToday) {
      try {
        const leaseData = await db
          .select({
            id: leases.id,
            ownerId: leases.ownerId,
            propertyId: leases.propertyId,
            monthlyRent: leases.monthlyRent,
            monthlyCharges: leases.monthlyCharges,
            paymentDay: leases.paymentDay,
            landlordLateNotify: leases.landlordLateNotify,
          })
          .from(leases)
          .where(eq(leases.id, payment.leaseId))
          .limit(1);
        if (leaseData.length === 0) continue;
        const lease = leaseData[0]!;
        if (!lease.landlordLateNotify) continue;

        // Already recorded paid (payment or ledger allocation)? Do not notify.
        const settlement = await periodSettlement(db, lease, payment.dueDate, today);
        if (settlement.settled) continue;
        const amountDue = amountDueFor(settlement, payment.amount);

        const tenantData = await db
          .select({ firstName: tenants.firstName, lastName: tenants.lastName })
          .from(leaseTenants)
          .innerJoin(tenants, eq(leaseTenants.tenantId, tenants.id))
          .where(eq(leaseTenants.leaseId, payment.leaseId))
          .limit(1);
        const tenantName = tenantData[0]
          ? `${tenantData[0].firstName} ${tenantData[0].lastName}`.trim()
          : "Tenant";

        const propertyData = await db
          .select({ name: properties.name })
          .from(properties)
          .where(eq(properties.id, lease.propertyId))
          .limit(1);
        const propertyName = propertyData[0]?.name || "Unknown property";

        const ownerData = await db
          .select({ email: users.email, locale: users.locale })
          .from(users)
          .where(eq(users.id, lease.ownerId))
          .limit(1);

        const recipients = await getLandlordNotificationRecipients(
          lease.propertyId,
          ownerData[0]?.email,
        );
        if (!recipients.to) continue;

        await sendLandlordLateEmail({
          ownerId: lease.ownerId,
          leaseId: lease.id,
          paymentId: payment.paymentId,
          to: recipients.to,
          cc: recipients.cc,
          ownerLocale: ownerData[0]?.locale || "en",
          tenantName,
          propertyName,
          amount: amountDue,
          dueDate: payment.dueDate,
          daysPastDue: 0,
          kind: "due",
        });
        await db
          .update(payments)
          .set({ landlordDueNotifiedAt: new Date() })
          .where(eq(payments.id, payment.paymentId));
        dueSent++;
      } catch (err) {
        console.error(
          `[PaymentCheck] due-today heads-up failed for payment ${payment.paymentId}:`,
          err,
        );
      }
    }
    console.log(`[PaymentCheck] Phase A2: sent ${dueSent} due-today heads-up emails`);

    // =======================================================
    // Phase B: Bank account monitoring (D-07)
    // Poll active connections for incoming transactions
    // =======================================================
    console.log("[PaymentCheck] Phase B: Starting bank account monitoring poll...");

    const activeConnections = await db
      .select()
      .from(bankConnections)
      .where(eq(bankConnections.status, "active"));

    if (activeConnections.length > 0) {
      let totalMatched = 0;
      let totalMismatched = 0;

      for (const conn of activeConnections) {
        try {
          // Phase 09-03: Delegate to the shared syncBankConnection service
          // (single source of truth, also called by POST /:id/sync). The
          // 90-day first-sync backfill is computed inside the service per
          // RESEARCH Pitfall 8; the previous inline 3-day window is removed.
          const result = await syncBankConnection(conn.id);
          totalMatched += result.matched;
          totalMismatched += result.mismatched;
          console.log(
            `[PaymentCheck] Bank ${conn.iban || conn.id}: fetched=${result.fetched} matched=${result.matched} mismatched=${result.mismatched} unmatched=${result.unmatched} skippedDuplicates=${result.skippedDuplicates} byAmount=${result.amountAssigned}`
          );
        } catch (err) {
          console.error(
            `[PaymentCheck] Failed to poll bank connection ${conn.id}:`,
            err
          );
          await db
            .update(bankConnections)
            .set({
              errorMessage: String(err),
              updatedAt: new Date(),
            })
            .where(eq(bankConnections.id, conn.id));
        }
      }

      console.log(
        `[PaymentCheck] Bank monitoring complete: ${totalMatched} matched, ${totalMismatched} mismatched across ${activeConnections.length} connections`
      );
    } else {
      console.log("[PaymentCheck] No active bank connections to poll");
    }

    // Consent expiry warnings run in their own morning job
    // (bank-reauth-warnings, see services/bankReauthWarnings.ts).

    console.log("[PaymentCheck] Balance check completed");

    // Phase D: Roll the expected-payment schedule forward so each month's
    // expected (pending) rent payment appears. Forward-only, so this never
    // creates a past-due payment that would trigger reminders.
    try {
      console.log("[PaymentCheck] Phase D: Generating expected payments...");
      const gen = await ensureExpectedPaymentsForAllActive();
      console.log(
        `[PaymentCheck] Phase D: ${gen.created} expected payment(s) created across ${gen.leases} active lease(s)`
      );
    } catch (err) {
      console.error("[PaymentCheck] Phase D: expected-payment generation failed:", err);
    }
  },
  { connection }
);

worker.on("failed", (job, err) => {
  console.error(`[PaymentCheck] Job ${job?.id} failed:`, err);
});

// Schedule balance checks 3x per day: 00:00, 10:00, 17:00
export async function setupPaymentCheckSchedule(): Promise<void> {
  // Remove any existing repeatable jobs
  const existing = await paymentCheckQueue.getRepeatableJobs();
  for (const job of existing) {
    await paymentCheckQueue.removeRepeatableByKey(job.key);
  }

  const tz = getScheduleTimezone();

  // Add the 3 daily checks (in the scheduling timezone, not UTC)
  for (const cron of BALANCE_CHECK_CRON) {
    await paymentCheckQueue.add(
      "check-overdue-payments",
      { scheduledAt: cron },
      {
        repeat: { pattern: cron, tz },
        removeOnComplete: { count: 100 },
        removeOnFail: { count: 50 },
      }
    );
  }

  // Evening (19:15 local), after the 19:00 bank sync: the overdue tenant
  // reminders, and the friendly due-date nudge. Both land in the payment-action
  // sweet spot and exclude anyone whose payment synced at 19:00.
  for (const name of ["overdue-reminders", "due-reminder-sms"]) {
    await paymentCheckQueue.add(
      name,
      { scheduledAt: "15 19 * * *" },
      {
        repeat: { pattern: "15 19 * * *", tz },
        removeOnComplete: { count: 100 },
        removeOnFail: { count: 50 },
      },
    );
  }

  // Morning: re-login warnings for bank connections that are about to expire.
  await paymentCheckQueue.add(
    "bank-reauth-warnings",
    { scheduledAt: REAUTH_WARNING_CRON },
    {
      repeat: { pattern: REAUTH_WARNING_CRON, tz },
      removeOnComplete: { count: 100 },
      removeOnFail: { count: 50 },
    },
  );

  console.log(`[PaymentCheck] Scheduled balance checks at 00:00, 12:00, 19:00 + overdue-reminders & due-SMS at 19:15 + bank re-login warnings at 09:00, timezone ${tz}`);
}

export { paymentCheckQueue, worker };
