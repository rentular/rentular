/**
 * Processing of GoCardless webhook events.
 *
 * Hosted install: events come from Rentular's partner app and carry
 * links.organisation, the landlord's GoCardless organisation. Each event is
 * applied only to the landlord whose connection has that organisation id, and
 * every lookup (payments, leases, tenants) is limited to that landlord's data.
 * An event without an organisation, or for an organisation nobody connected,
 * is recorded as skipped and never touches anyone's data.
 *
 * Self-hosted install: one landlord, one creditor, events are applied as they
 * come (scope null).
 *
 * The data access is behind WebhookStore so the routing can be tested without
 * a database; createDbWebhookStore() is the real one.
 */

import { and, count, eq, inArray, sql } from "drizzle-orm";
import { getDb, webhookEvents, payments, leases, tenants, properties } from "@rentular/db";
import type { GoCardlessEvent } from "../lib/gocardless";
import { findOwnerByOrganisation, revokeConnection } from "../lib/gocardlessConnections";
import {
  transitionPayment,
  GC_PAYMENT_STATUS_MAP,
  GC_MANDATE_STATUS_MAP,
  MANDATE_TERMINAL_STATUSES,
  type PaymentStatus,
} from "./paymentStateMachine";
import { sendMandateNotice } from "./sepaMandateNotice";
import { todayInZone } from "../lib/timezone";

/** null: unscoped (self-hosted). A string: only this landlord's data. */
export type OwnerScope = string | null;

/**
 * Only an action that means money is moving, or has moved, may create a review
 * row for a payment Rentular has never seen.
 *
 * A late cancelled or failed event can arrive for a GoCardless payment that
 * Rentular already replaced after an indexation, and the row it belonged to
 * is long gone. Creating a 0.00 row for it leaves a collectable
 * row on the lease that the daily SEPA job, or its automatic retry, could act
 * on later: a debit for an amount nobody decided. There is also nothing to
 * review in a cancellation of something we do not have.
 */
const AUTO_CREATE_ACTIONS: ReadonlySet<string> = new Set([
  "created",
  "submitted",
  "confirmed",
  "paid_out",
  "charged_back",
]);

/**
 * The cause GoCardless reports when one payment was cancelled on purpose,
 * either through Rentular's own cancel action or in the GoCardless dashboard.
 * Such a row ends as cancelled and the landlord is told nothing, because the
 * landlord is the one who did it.
 */
const DELIBERATE_CANCEL_CAUSE = "payment_cancelled";

/**
 * Causes of a payments.cancelled event that positively mean the mandate, or
 * the bank account behind it, is gone. A debit cancelled for one of these is
 * an instrument that failed, not a debt that was written off, so its row goes
 * back to pending and the rent is chased as usual (D-39).
 *
 * This is an allowlist of values that have been CONFIRMED against a primary
 * source, and it is empty today. gocardless-nodejs@4.8.2 declares
 * EventDetails.cause as a bare `string` (types/Types.d.ts:1383) and ships no
 * cause enum at all: the single `payment_cancelled` literal in the package is
 * CustomerNotificationType.PaymentCancelled, a customer-notification type
 * rather than an event cause. No fixture in this repository carries one
 * either. Until one value is confirmed, D-39's resume is inactive for debits
 * and every non-deliberate cancellation takes the notice branch below, which
 * is the safe direction (D-41).
 *
 * Do not add a value here from memory or by analogy. A wrong entry resumes a
 * row the landlord deliberately cancelled, and the daily job can then debit a
 * tenant who did nothing wrong, who finds out from their bank statement.
 */
export const DEAD_MANDATE_CAUSES: ReadonlySet<string> = new Set<string>([]);

/**
 * Mirrors isDuplicateKeyError in services/bankStatementImporter.ts (not
 * imported across services for six lines). mysql2 surfaces ER_DUP_ENTRY both
 * as `.code` and in the message; accept either.
 */
function isDuplicateKeyError(err: unknown): boolean {
  if (!err) return false;
  const e = err as { code?: string; message?: string };
  if (e.code === "ER_DUP_ENTRY") return true;
  return typeof e.message === "string" && e.message.includes("Duplicate entry");
}

export interface WebhookStore {
  eventSeen(eventId: string): Promise<boolean>;
  recordEvent(row: {
    id: string;
    eventId: string;
    resourceType: string;
    action: string;
    resourceId: string;
    payload: unknown;
    status: "processing" | "skipped";
    errorMessage?: string | null;
  }): Promise<void>;
  markEvent(id: string, status: "processed" | "failed", errorMessage?: string): Promise<void>;
  ownerForOrganisation(organisationId: string): Promise<string | null>;
  revokeOwner(ownerId: string, reason: string): Promise<void>;
  findPayment(gcPaymentId: string, owner: OwnerScope): Promise<WebhookPaymentRow | null>;
  transitionPayment(paymentId: string, status: PaymentStatus, paidDate?: string): Promise<boolean>;
  findLeaseForMandate(mandateId: string, owner: OwnerScope): Promise<{ id: string } | null>;
  insertPayment(row: { leaseId: string; status: PaymentStatus; gcPaymentId: string; dueDate: string }): Promise<void>;
  leasesForMandate(mandateId: string, owner: OwnerScope): Promise<Array<{ id: string; notes: string | null }>>;
  /** How many rows of these leases are still pending or processing. For the log only. */
  countOpenPayments(leaseIds: string[]): Promise<number>;
  /**
   * One conditional UPDATE: back to pending, the GoCardless id dropped and a
   * new SEPA attempt counted, but only while the row is still processing and
   * still holds this GoCardless payment. True when it applied.
   */
  releaseCancelledDebit(paymentId: string, gcPaymentId: string): Promise<boolean>;
  /** Drop the landlord-notice stamp of a cancelled row, so the next notice is not deduped away. */
  clearMandateNoticeStamp(paymentId: string): Promise<void>;
  flagLease(leaseId: string, notes: string): Promise<void>;
  clearTenantMandate(mandateId: string, owner: OwnerScope): Promise<void>;
}

/**
 * Everything the cancelled-debit rule needs about a row: its own status to
 * decide the branch, and the lease, property, owner, amount and due date the
 * landlord notice is written from. The owner comes from the property rather
 * than from the event, so a self-hosted install reaches the right landlord
 * even though its events carry no organisation link.
 */
export type WebhookPaymentRow = {
  id: string;
  status: PaymentStatus;
  leaseId: string;
  propertyId: string;
  ownerId: string;
  amount: string;
  dueDate: string;
};

export interface WebhookContext {
  hosted: boolean;
  store: WebhookStore;
  today?: () => string;
  /**
   * Test seam, like `today`. Production passes nothing and gets
   * DEAD_MANDATE_CAUSES, which is empty; a test injects a confirmed cause so
   * the release path is covered before any value is added for real.
   */
  deadMandateCauses?: ReadonlySet<string>;
}

export type EventOutcome = "processed" | "duplicate" | "skipped" | "failed";

function resourceIdOf(event: GoCardlessEvent): string {
  return (
    event.links?.[event.resource_type] ||
    event.links?.payment ||
    event.links?.mandate ||
    event.links?.organisation ||
    ""
  );
}

export async function processGoCardlessEvent(
  event: GoCardlessEvent,
  ctx: WebhookContext,
): Promise<EventOutcome> {
  const { store } = ctx;
  const today = ctx.today ?? (() => todayInZone());

  if (await store.eventSeen(event.id)) {
    console.log(`[Webhook] Skipping duplicate event ${event.id}`);
    return "duplicate";
  }

  const base = {
    id: crypto.randomUUID(),
    eventId: event.id,
    resourceType: event.resource_type,
    action: event.action,
    resourceId: resourceIdOf(event),
    payload: event,
  };

  let owner: OwnerScope = null;
  if (ctx.hosted) {
    const organisationId = event.links?.organisation;
    const resolved = organisationId ? await store.ownerForOrganisation(organisationId) : null;
    if (!resolved) {
      const reason = organisationId
        ? `No landlord has connected GoCardless organisation ${organisationId}`
        : "Event has no organisation link";
      console.warn(`[Webhook] ${event.resource_type}.${event.action} (${event.id}) ignored: ${reason}`);
      await store.recordEvent({ ...base, status: "skipped", errorMessage: reason });
      return "skipped";
    }
    owner = resolved;
  }

  console.log(`[Webhook] Processing ${event.resource_type}.${event.action} (${event.id})`);
  await store.recordEvent({ ...base, status: "processing" });

  try {
    switch (event.resource_type) {
      case "payments":
        await handlePaymentEvent(event, owner, store, today, ctx.deadMandateCauses ?? DEAD_MANDATE_CAUSES);
        break;
      case "mandates":
        await handleMandateEvent(event, owner, store, today);
        break;
      case "organisations":
        if (event.action === "disconnected" && owner) {
          // Not a documented partner event; kept as a harmless extra. The
          // documented signal is a 401 access_token_revoked on an API call,
          // handled in lib/gocardless.ts.
          await store.revokeOwner(owner, "Disconnected in GoCardless");
          console.log(`[Webhook] Landlord ${owner} disconnected their GoCardless account`);
        }
        break;
      case "payouts":
        console.log(`[Webhook] Payout ${event.links?.payout} ${event.action}`);
        break;
      default:
        console.log(`[Webhook] Unhandled resource type: ${event.resource_type}.${event.action}`);
    }
    await store.markEvent(base.id, "processed");
    return "processed";
  } catch (err) {
    await store.markEvent(base.id, "failed", String(err));
    throw err;
  }
}

async function handlePaymentEvent(
  event: GoCardlessEvent,
  owner: OwnerScope,
  store: WebhookStore,
  today: () => string,
  deadCauses: ReadonlySet<string>,
): Promise<void> {
  const gcPaymentId = event.links?.payment;
  const internalStatus: PaymentStatus | undefined = GC_PAYMENT_STATUS_MAP[event.action];
  if (!gcPaymentId || !internalStatus) {
    console.log(`[Webhook] No status mapping for payment action: ${event.action}, skipping`);
    return;
  }

  const payment = await store.findPayment(gcPaymentId, owner);
  if (payment) {
    if (event.action === "cancelled" && payment.status === "processing") {
      // Only a row Rentular still believes is in flight. A row Rentular
      // cancelled itself through POST /payments/:id/cancel is already
      // cancelled by the time this event arrives, so it falls straight
      // through to the ordinary mapping and nobody is written to.
      const handled = await handleCancelledDebit(event, gcPaymentId, payment, store, deadCauses, today);
      if (handled) return;
    }

    const transitioned = await store.transitionPayment(
      payment.id,
      internalStatus,
      internalStatus === "paid" ? today() : undefined,
    );
    console.log(
      transitioned
        ? `[Webhook] Payment ${gcPaymentId} transitioned to ${internalStatus}`
        : `[Webhook] Payment ${gcPaymentId} transition to ${internalStatus} skipped (invalid from current state)`
    );
    return;
  }

  // Auto-create unknown payment for review (D-12), on the landlord's own lease.
  if (!AUTO_CREATE_ACTIONS.has(event.action)) {
    console.log(`[Webhook] Ignoring ${event.action} for unknown payment ${gcPaymentId}: no row created`);
    return;
  }

  const mandateId = event.links?.mandate;
  const lease = mandateId ? await store.findLeaseForMandate(mandateId, owner) : null;
  if (lease) {
    try {
      await store.insertPayment({ leaseId: lease.id, status: internalStatus, gcPaymentId, dueDate: today() });
    } catch (err) {
      // The unique index on payments.gocardless_payment_id has done its job:
      // the id is already attached to a row, so there is nothing to create and
      // the event is fully handled.
      if (!isDuplicateKeyError(err)) throw err;
      console.log(`[Webhook] Payment ${gcPaymentId} is already attached to a row; nothing created`);
      return;
    }
    console.log(`[Webhook] Auto-created payment for ${gcPaymentId} on lease ${lease.id} (needs review)`);
  } else {
    console.log(
      `[Webhook] Cannot resolve payment ${gcPaymentId} - no lease found for mandate ${mandateId || "unknown"}`
    );
  }
}

/**
 * A payments.cancelled event for a row Rentular still has in flight (D-41).
 *
 * GoCardless cancelling a debit says nothing on its own about whether the rent
 * is still owed, so the cause decides. Returns true when this function has
 * fully handled the event, false when the caller should apply the ordinary
 * mapping to cancelled.
 */
async function handleCancelledDebit(
  event: GoCardlessEvent,
  gcPaymentId: string,
  payment: WebhookPaymentRow,
  store: WebhookStore,
  deadCauses: ReadonlySet<string>,
  today: () => string,
): Promise<boolean> {
  const cause = event.details?.cause;

  // (a) Somebody cancelled this one payment on purpose. The debt went with it.
  if (cause === DELIBERATE_CANCEL_CAUSE) return false;

  // (b) The mandate or its bank account is gone, by a cause that has been
  // confirmed to mean that. The instrument failed, not the debt (D-39), so the
  // row goes back to pending and the ordinary reminders pick it up. Clearing
  // the GoCardless id is safe: a cancelled payment is terminal at GoCardless
  // and can never confirm later, so no money can still arrive for it. The
  // attempt counter goes up in the same UPDATE, because plan 02's idempotency
  // key carries it, and without that a resubmit would resolve with the
  // cancelled payment instead of creating a new one (D-44).
  if (cause && deadCauses.has(cause)) {
    const released = await store.releaseCancelledDebit(payment.id, gcPaymentId);
    console.log(
      released
        ? `[Webhook] Payment ${gcPaymentId} cancelled at GoCardless (${cause}): row ${payment.id} is pending again`
        : `[Webhook] Payment ${gcPaymentId} cancelled at GoCardless (${cause}): row ${payment.id} changed under us, nothing released`,
    );
    return true;
  }

  // (c) A missing details object, a missing or empty cause, or a cause nobody
  // has confirmed. The row stays cancelled and is never resumed.
  //
  // This fails toward cancelled on purpose. A row returned to pending is
  // exposed to automatic collection, so guessing "the mandate died" from an
  // unreadable cause could debit a tenant for rent the landlord deliberately
  // cancelled: money taken from someone who did nothing wrong, who hears about
  // it from their bank statement. Rent that is visibly not chased is a gap the
  // landlord can see and close by hand, so that is the direction to fail in.
  const transitioned = await store.transitionPayment(payment.id, "cancelled");
  if (!transitioned) {
    console.log(
      `[Webhook] Payment ${gcPaymentId} cancelled at GoCardless with unclear cause (${cause || "none"}): row ${payment.id} refused the transition, nothing written`,
    );
    return true;
  }

  // The stamp is one column shared by every notice reason, so a "missing" or
  // "dead" notice sent earlier in this row's life would make the call below
  // return false without sending, and D-41's promise that the landlord is told
  // would not hold. Clearing cannot loop: this branch only runs for a row that
  // was processing, the row is now cancelled, and events are deduplicated by
  // event id.
  await store.clearMandateNoticeStamp(payment.id);

  try {
    await sendMandateNotice(getDb(), {
      paymentId: payment.id,
      leaseId: payment.leaseId,
      propertyId: payment.propertyId,
      ownerId: payment.ownerId,
      amount: payment.amount,
      dueDate: payment.dueDate,
      reason: "cancel_unclear",
    });
  } catch (err) {
    // A notice that cannot be queued must not fail the event: the row is
    // already cancelled and replaying the event would not change that. Only
    // the message is logged, never the error object, which can carry the
    // GoCardless bearer token.
    console.error(
      `[Webhook] Payment ${gcPaymentId}: queueing the cancel_unclear notice failed:`,
      err instanceof Error ? err.message : "unknown error",
    );
  }

  console.log(
    `[Webhook] Payment ${gcPaymentId} cancelled at GoCardless with unclear cause (${cause || "none"}) on ${today()}: row ${payment.id} stays cancelled, landlord notified`,
  );
  return true;
}

async function handleMandateEvent(
  event: GoCardlessEvent,
  owner: OwnerScope,
  store: WebhookStore,
  today: () => string,
): Promise<void> {
  const mandateId = event.links?.mandate;
  const mandateStatus = GC_MANDATE_STATUS_MAP[event.action];
  if (!mandateId || !mandateStatus) {
    console.log(`[Webhook] No status mapping for mandate action: ${event.action}, skipping`);
    return;
  }

  if (!MANDATE_TERMINAL_STATUSES.includes(mandateStatus)) {
    console.log(`[Webhook] Mandate ${mandateId} ${event.action}`);
    return;
  }

  const affected = await store.leasesForMandate(mandateId, owner);

  // Cancelling a payment instrument does not cancel the debt (D-39, D-04). The
  // rent is owed whichever way it was going to be paid, so no payment status
  // is written here at all: pending rows stay pending, which keeps them in the
  // ordinary reminder ladder and in reach of the mandate notice of plan 16,
  // and processing rows are left to their own payment events, which are the
  // only thing that knows whether that debit confirmed, failed or was
  // cancelled. The count below is for the log line and nothing else.
  //
  // Until this plan, a dead mandate set every open row of the lease to
  // cancelled. A cancelled row keeps its month occupied in the generator and
  // is never reminded, so that rent left without a trace.
  const open = await store.countOpenPayments(affected.map((l) => l.id));
  for (const lease of affected) {
    const flagNote = `Mandate ${mandateId} ${event.action} on ${today()} -- SEPA collection stopped, action required.`;
    await store.flagLease(lease.id, lease.notes ? `${lease.notes}\n${flagNote}` : flagNote);
  }
  await store.clearTenantMandate(mandateId, owner);
  console.log(
    `[Webhook] Mandate ${mandateId} ${event.action}: flagged ${affected.length} lease(s), cleared mandate, kept ${open} open payments`
  );
}

/** The database-backed store. Every owner-scoped query joins the property owner. */
export function createDbWebhookStore(): WebhookStore {
  const db = getDb();
  return {
    async eventSeen(eventId) {
      const rows = await db
        .select({ id: webhookEvents.id })
        .from(webhookEvents)
        .where(eq(webhookEvents.eventId, eventId))
        .limit(1);
      return rows.length > 0;
    },
    async recordEvent(row) {
      await db.insert(webhookEvents).values({
        ...row,
        payload: row.payload as Record<string, unknown>,
        errorMessage: row.errorMessage ?? null,
        receivedAt: new Date(),
        processedAt: row.status === "skipped" ? new Date() : null,
      });
    },
    async markEvent(id, status, errorMessage) {
      await db
        .update(webhookEvents)
        .set(
          status === "processed"
            ? { status, processedAt: new Date() }
            : { status, errorMessage: errorMessage ?? null }
        )
        .where(eq(webhookEvents.id, id));
    },
    async ownerForOrganisation(organisationId) {
      const found = await findOwnerByOrganisation(organisationId);
      return found?.ownerId ?? null;
    },
    async revokeOwner(ownerId, reason) {
      await revokeConnection(ownerId, reason);
    },
    async findPayment(gcPaymentId, owner) {
      const rows = await db
        .select({
          id: payments.id,
          status: payments.status,
          leaseId: payments.leaseId,
          propertyId: leases.propertyId,
          ownerId: properties.ownerId,
          amount: payments.amount,
          dueDate: payments.dueDate,
        })
        .from(payments)
        .innerJoin(leases, eq(payments.leaseId, leases.id))
        .innerJoin(properties, eq(leases.propertyId, properties.id))
        .where(
          owner
            ? and(eq(payments.gocardlessPaymentId, gcPaymentId), eq(properties.ownerId, owner))
            : eq(payments.gocardlessPaymentId, gcPaymentId)
        )
        .limit(1);
      return rows[0] ?? null;
    },
    async transitionPayment(paymentId, status, paidDate) {
      return transitionPayment(paymentId, status, { paidDate });
    },
    async findLeaseForMandate(mandateId, owner) {
      const rows = await db
        .select({ id: leases.id })
        .from(leases)
        .innerJoin(properties, eq(leases.propertyId, properties.id))
        .where(
          owner
            ? and(eq(leases.gocardlessMandateId, mandateId), eq(properties.ownerId, owner))
            : eq(leases.gocardlessMandateId, mandateId)
        )
        .limit(1);
      return rows[0] ?? null;
    },
    async insertPayment(row) {
      await db.insert(payments).values({
        id: crypto.randomUUID(),
        leaseId: row.leaseId,
        status: row.status,
        amount: "0.00",
        dueDate: row.dueDate,
        method: "gocardless",
        gocardlessPaymentId: row.gcPaymentId,
        notes: "Auto-created from webhook - amount unknown, needs review",
        createdAt: new Date(),
        updatedAt: new Date(),
      });
    },
    async leasesForMandate(mandateId, owner) {
      return db
        .select({ id: leases.id, notes: leases.notes })
        .from(leases)
        .innerJoin(properties, eq(leases.propertyId, properties.id))
        .where(
          owner
            ? and(eq(leases.gocardlessMandateId, mandateId), eq(properties.ownerId, owner))
            : eq(leases.gocardlessMandateId, mandateId)
        );
    },
    async countOpenPayments(leaseIds) {
      if (leaseIds.length === 0) return 0;
      const rows = await db
        .select({ n: count() })
        .from(payments)
        .where(and(inArray(payments.leaseId, leaseIds), inArray(payments.status, ["pending", "processing"])));
      return Number(rows[0]?.n ?? 0);
    },
    async releaseCancelledDebit(paymentId, gcPaymentId) {
      // One compare-and-set, no read first. The three conditions are the whole
      // safety: the row must still be the one that holds this cancelled
      // GoCardless payment and must still be processing, or somebody else has
      // moved it on and their intent wins. sepa_attempt is incremented as an
      // expression on the column rather than from a value read earlier, so two
      // events cannot both write the same number.
      const result = (await db
        .update(payments)
        .set({
          status: "pending",
          gocardlessPaymentId: null,
          sepaAttempt: sql`${payments.sepaAttempt} + 1`,
          updatedAt: new Date(),
        })
        .where(
          and(
            eq(payments.id, paymentId),
            eq(payments.status, "processing"),
            eq(payments.gocardlessPaymentId, gcPaymentId),
          ),
        )) as unknown as Array<{ affectedRows?: number }>;
      return (result?.[0]?.affectedRows ?? 0) > 0;
    },
    async clearMandateNoticeStamp(paymentId) {
      // Scoped to a cancelled row, so this can never clear the dedupe of a row
      // that is still being collected. updatedAt is left alone: dropping a
      // stamp is not a change to the payment.
      await db
        .update(payments)
        .set({ landlordMandateNotifiedAt: null })
        .where(and(eq(payments.id, paymentId), eq(payments.status, "cancelled")));
    },
    async flagLease(leaseId, notes) {
      await db
        .update(leases)
        .set({ notes, gocardlessMandateId: null, updatedAt: new Date() })
        .where(eq(leases.id, leaseId));
    },
    async clearTenantMandate(mandateId, owner) {
      await db
        .update(tenants)
        .set({ gocardlessMandateId: null, updatedAt: new Date() })
        .where(
          owner
            ? and(eq(tenants.gocardlessMandateId, mandateId), eq(tenants.ownerId, owner))
            : eq(tenants.gocardlessMandateId, mandateId)
        );
    },
  };
}
