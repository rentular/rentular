/**
 * The Holosign account-request connect flow.
 *
 * A landlord connects their Holosign account without ever seeing a key:
 * Rentular asks Holosign to email them an approval link, the landlord approves
 * in Holosign, and Rentular collects the key itself. There is no webhook for
 * approvals, so the request is a durable row that a minute-level job polls for
 * up to seven days. Nothing about this flow lives in a session, a redirect or a
 * component's state, which is what makes it survive a restart, a reload and a
 * second device.
 *
 * This is not OAuth. There is no authorization code, no state token and no
 * redirect carrying a grant, so the signed state JWT the bank connect flows
 * carry has no part in it and none of it is copied here: correlation is the
 * provider's request id stored on our own row.
 *
 * Two different keys appear here and they are never interchangeable. The
 * platform key is Rentular's own and may do exactly three things, the three
 * account-request calls. A landlord's collected key is written by
 * `saveConnection` inside the same function that received it, is never
 * returned, never put in a job payload and never logged; every later call on it
 * goes through `withLandlordClient`.
 *
 * Every provider claim encoded here comes from the pinned 2026-12-23 spec and
 * has not been exercised against the live API, so each one is a named constant
 * or a comment rather than a number buried in a branch.
 */

import { randomUUID } from "crypto";
import { eq, desc, inArray } from "drizzle-orm";
import { getDb, holosignAccountRequests } from "@rentular/db";
import {
  HolosignClient,
  HolosignApiError,
  safeErrorMessage,
  type HolosignAccountRequest,
} from "../lib/holosign";
import {
  getConnectionStatus,
  loadConnection,
  reconnectEmail,
  saveConnection,
  saveWebhookSecret,
  type HolosignConnectionStatus,
  type HolosignRequestRow,
} from "../lib/holosignConnections";
import { getScheduleTimezone, todayInZone } from "../lib/timezone";

/**
 * How long a declined address stays unusable, in days.
 *
 * The provider returns neither the moment of the decline nor the end of the
 * lock, so Rentular counts from the moment it first saw the decline. That can
 * only be late, never early: the real lock started when the landlord clicked
 * Decline, which is before or at the poll that told us. A landlord is therefore
 * never told an address is free while it is still locked.
 */
export const DECLINE_LOCK_DAYS = 30;

/** The provider documents polling at about once a minute per request. */
export const POLL_MIN_INTERVAL_MS = 55_000;

/**
 * Rentular's own ceiling on new requests a day, under the provider's 100.
 *
 * The cap that actually bites is the other one, 25 approval emails a day across
 * the whole platform, and the response never says whether an email went out. So
 * this is deliberately a soft cap with headroom: it stops a loop from eating
 * the day's allowance without having to guess which requests cost an email.
 */
export const PLATFORM_DAILY_REQUEST_SOFT_CAP = 90;

/** How many different addresses one landlord may have asked in thirty days. */
export const OWNER_DISTINCT_EMAILS_PER_30_DAYS = 3;

/** Request statuses that are still waiting on the provider. */
const OPEN_REQUEST_STATUSES = ["pending", "approved"] as const;

/** How many of a landlord's own requests the caps are computed over. */
const OWNER_REQUEST_LOOKBACK = 50;

/** How many open requests one poll run works through. */
const POLL_BATCH_SIZE = 200;

const THIRTY_DAYS_MS = 30 * 24 * 60 * 60 * 1000;

export interface ConnectDeps {
  /** Builds the client on Rentular's own platform key. */
  makePlatformClient?: () => HolosignClient;
  /** Builds a client on a key that is not stored yet, for the paste path. */
  makeKeyClient?: (apiKey: string) => HolosignClient;
  now?: () => Date;
}

export type StartConnectResult =
  | { ok: true; status: HolosignConnectionStatus }
  | { ok: false; code: "ASK_AGAIN_TOMORROW" | "EMAIL_LOCKED" | "FORBIDDEN" };

export type PasteKeyResult =
  | { ok: true; status: HolosignConnectionStatus }
  | { ok: false; code: "BAD_KEY" };

export interface PollSummary {
  polled: number;
  skipped: number;
  /** True when the run gave up early, so the next run starts over. */
  stopped: boolean;
}

function nowOf(deps: ConnectDeps): Date {
  return deps.now ? deps.now() : new Date();
}

/**
 * The client on Rentular's own key, or null when there is no key to build it
 * from. Only the three account-request calls are ever made on it: it must never
 * create, send, read or download a document, which the provider refuses anyway
 * with a 403.
 */
function platformClient(deps: ConnectDeps): HolosignClient | null {
  if (deps.makePlatformClient) return deps.makePlatformClient();
  const key = process.env.HOLOSIGN_PLATFORM_API_KEY;
  if (!key) return null;
  return new HolosignClient(key);
}

/** A client on a key the landlord pasted, which is not stored yet. */
function keyClient(apiKey: string, deps: ConnectDeps): HolosignClient {
  return deps.makeKeyClient ? deps.makeKeyClient(apiKey) : new HolosignClient(apiKey);
}

/** The provider trims and lowercases the address, so comparisons do too. */
function normalizeEmail(value: string): string {
  return value.trim().toLowerCase();
}

function toDate(value: string | null | undefined): Date | null {
  if (!value) return null;
  const at = new Date(value);
  return Number.isNaN(at.getTime()) ? null : at;
}

function toTime(value: unknown): number | null {
  if (value instanceof Date) return Number.isNaN(value.getTime()) ? null : value.getTime();
  if (typeof value === "string" && value !== "") {
    const at = new Date(value);
    return Number.isNaN(at.getTime()) ? null : at.getTime();
  }
  return null;
}

/**
 * The `return_url` to offer, or undefined.
 *
 * The spec takes an https URL only, and the page shows it as a button rather
 * than redirecting, so nothing comes back through it and it carries no state.
 * On a development install over plain http it is simply left out.
 */
function returnUrlForApproval(): string | undefined {
  const web = (process.env.WEB_URL || "").trim().replace(/\/$/, "");
  if (!web.startsWith("https://")) return undefined;
  return `${web}/settings?tab=signing`;
}

async function updateRequest(id: string, values: Record<string, unknown>): Promise<void> {
  await getDb()
    .update(holosignAccountRequests)
    .set(values)
    .where(eq(holosignAccountRequests.id, id));
}

/** This landlord's recent requests, newest first. */
async function recentRequests(ownerId: string): Promise<HolosignRequestRow[]> {
  return (await getDb()
    .select()
    .from(holosignAccountRequests)
    .where(eq(holosignAccountRequests.ownerId, ownerId))
    .orderBy(desc(holosignAccountRequests.createdAt))
    .limit(OWNER_REQUEST_LOOKBACK)) as HolosignRequestRow[];
}

/**
 * True when this address is inside a live thirty day decline lock.
 *
 * Checked against the address about to be asked rather than against the state
 * the landlord's panel happens to be showing, because the lock is a fact about
 * an address and a date and not about a screen. That is what makes it hold for
 * all three entry points at once: a first connect, a reconnect at the stored
 * address, and a switch to another address after a decline.
 */
function lockedAddress(rows: HolosignRequestRow[], email: string, now: Date): boolean {
  return rows.some((row) => {
    if (row.status !== "declined") return false;
    if (normalizeEmail(row.email) !== email) return false;
    const until = toTime(row.lockedUntil);
    return until !== null && until > now.getTime();
  });
}

/**
 * Ask the owner of an address to let Rentular use their Holosign account.
 *
 * Every cap is checked before the provider is called, because the cost of being
 * wrong is one of the platform's 25 approval emails for the day, and those are
 * shared by every landlord onboarding that day.
 */
export async function startConnect(
  p: { ownerId: string; accountEmail: string; requestedEmail?: string | null },
  deps: ConnectDeps = {},
): Promise<StartConnectResult> {
  const now = nowOf(deps);
  const today = todayInZone(getScheduleTimezone(), now);

  // Which address. A reconnect has to be asked at the address the connection
  // was made with, because Holosign ties the account to the address and not to
  // our row; everything else is asked at the landlord's own account email
  // unless they typed another one.
  let askAt: string;
  if (p.requestedEmail && p.requestedEmail.trim() !== "") {
    askAt = normalizeEmail(p.requestedEmail);
  } else {
    const conn = await loadConnection(p.ownerId);
    askAt = normalizeEmail(
      conn && conn.status === "reconnect_required"
        ? await reconnectEmail(p.ownerId, p.accountEmail)
        : p.accountEmail,
    );
  }

  const mine = await recentRequests(p.ownerId);

  if (lockedAddress(mine, askAt, now)) {
    console.log(`[Holosign] Owner ${p.ownerId} asked for an address inside its decline lock`);
    return { ok: false, code: "EMAIL_LOCKED" };
  }

  // One provider call per landlord per calendar day while a request is open. A
  // calendar day in the schedule timezone, not 24 hours: the landlord is told
  // "ask again tomorrow" and tomorrow is a date on their wall, not an instant.
  const latest = mine[0];
  if (
    latest &&
    (OPEN_REQUEST_STATUSES as readonly string[]).includes(latest.status) &&
    latest.lastAskedOn === today
  ) {
    return { ok: false, code: "ASK_AGAIN_TOMORROW" };
  }

  const within30Days = mine.filter((row) => {
    const created = toTime(row.createdAt);
    return created !== null && now.getTime() - created <= THIRTY_DAYS_MS;
  });
  const distinct = new Set(within30Days.map((row) => normalizeEmail(row.email)));
  if (!distinct.has(askAt) && distinct.size >= OWNER_DISTINCT_EMAILS_PER_30_DAYS) {
    console.log(
      `[Holosign] Owner ${p.ownerId} has asked ${distinct.size} addresses in thirty days, refusing another`,
    );
    return { ok: false, code: "ASK_AGAIN_TOMORROW" };
  }

  // Platform-wide, counted on the day of the last ask. Bounded by the cap
  // itself, so a full page means the cap is reached and nothing larger is read.
  const askedToday = await getDb()
    .select()
    .from(holosignAccountRequests)
    .where(eq(holosignAccountRequests.lastAskedOn, today))
    .limit(PLATFORM_DAILY_REQUEST_SOFT_CAP);
  if (askedToday.length >= PLATFORM_DAILY_REQUEST_SOFT_CAP) {
    console.log(
      `[Holosign] ${askedToday.length} account requests already asked today, over the platform soft cap`,
    );
    return { ok: false, code: "ASK_AGAIN_TOMORROW" };
  }

  const client = platformClient(deps);
  if (!client) {
    console.error("[Holosign] No platform credential is configured, cannot ask for an account");
    return { ok: false, code: "FORBIDDEN" };
  }

  let fresh: HolosignAccountRequest;
  try {
    fresh = await client.createAccountRequest({
      name: process.env.HOLOSIGN_PLATFORM_NAME || "Rentular",
      email: askAt,
      returnUrl: returnUrlForApproval(),
    });
  } catch (err) {
    if (err instanceof HolosignApiError && (err.status === 401 || err.status === 403)) {
      // Rentular's own account, not the landlord's: either the platform
      // credential is wrong or our account address is still unconfirmed.
      console.error(
        `[Holosign] The platform account may not create account requests (${err.status} ${err.code})`,
      );
      return { ok: false, code: "FORBIDDEN" };
    }
    throw err;
  }

  await storeAskedRequest(p.ownerId, fresh, today, now);
  return { ok: true, status: await getConnectionStatus(p.ownerId) };
}

/**
 * Write what the POST answered onto a row, keyed on the provider's request id.
 *
 * A `200` means an earlier request for this address came back instead of a new
 * one, so the same provider id can arrive twice and must land on the same row.
 */
async function storeAskedRequest(
  ownerId: string,
  fresh: HolosignAccountRequest,
  today: string,
  now: Date,
): Promise<void> {
  const declined = fresh.status === "declined";
  const settled = {
    status: fresh.status,
    email: fresh.email,
    expiresAt: toDate(fresh.expires_at),
    declinedAt: declined ? now : null,
    lockedUntil: declined ? new Date(now.getTime() + DECLINE_LOCK_DAYS * 24 * 60 * 60 * 1000) : null,
    lastAskedOn: today,
    updatedAt: now,
  };

  const existing = await getDb()
    .select()
    .from(holosignAccountRequests)
    .where(eq(holosignAccountRequests.providerRequestId, fresh.id))
    .limit(1);

  if (existing[0]) {
    await updateRequest((existing[0] as HolosignRequestRow).id, settled);
  } else {
    await getDb().insert(holosignAccountRequests).values({
      id: randomUUID(),
      ownerId,
      providerRequestId: fresh.id,
      keyCollected: false,
      lastPolledAt: null,
      lastError: null,
      createdAt: now,
      ...settled,
    });
  }
  console.log(`[Holosign] Owner ${ownerId} asked for an account, request state ${fresh.status}`);
}

/**
 * Move one row to wherever the provider's own fields say it is.
 *
 * `status` and `key_collected` from a fresh read are the only inputs. Nothing
 * here guesses from an error, a deadline or how long a row has been waiting.
 */
export async function advanceRequest(
  row: HolosignRequestRow,
  fresh: HolosignAccountRequest,
  deps: ConnectDeps = {},
): Promise<void> {
  const now = nowOf(deps);

  if (fresh.status === "pending") {
    // Still waiting. `expires_at` is the approval deadline in this state, and
    // the collection deadline in the next one, so it is refreshed and nothing
    // else is touched.
    await updateRequest(row.id, {
      expiresAt: toDate(fresh.expires_at),
      lastPolledAt: now,
      updatedAt: now,
    });
    return;
  }

  if (fresh.status === "approved") {
    if (!fresh.key_collected) {
      await updateRequest(row.id, {
        status: "approved",
        expiresAt: toDate(fresh.expires_at),
        lastPolledAt: now,
        updatedAt: now,
      });
      await collectKey(row, fresh, deps);
      return;
    }
    if (!row.keyCollected) {
      // The key for this request has been handed out and it did not reach our
      // store, so it is gone: the provider shows it once. Nothing to recover
      // from here, the landlord needs a fresh request.
      await updateRequest(row.id, {
        status: "failed",
        lastPolledAt: now,
        lastError: "The key for this request was collected elsewhere and Rentular does not hold it",
        updatedAt: now,
      });
      console.error(`[Holosign] Account request ${row.id} was collected without reaching the store`);
    }
    return;
  }

  if (fresh.status === "declined") {
    await updateRequest(row.id, {
      status: "declined",
      declinedAt: now,
      lockedUntil: new Date(now.getTime() + DECLINE_LOCK_DAYS * 24 * 60 * 60 * 1000),
      lastPolledAt: now,
      updatedAt: now,
    });
    console.log(`[Holosign] Account request ${row.id} was declined, address locked for thirty days`);
    return;
  }

  await updateRequest(row.id, { status: "expired", lastPolledAt: now, updatedAt: now });
}

/**
 * Collect the key of an approved request and store it, in one function.
 *
 * The freshly read request comes in as a parameter and no read is made here, so
 * the decision to collect was taken on the same bytes the provider just
 * answered. The key is handed straight to `saveConnection`: it is not returned,
 * not put in a job payload and not logged, so the only place it exists after
 * this call is three encrypted columns.
 */
export async function collectKey(
  row: HolosignRequestRow,
  fresh: HolosignAccountRequest,
  deps: ConnectDeps = {},
): Promise<void> {
  const now = nowOf(deps);
  const client = platformClient(deps);
  if (!client) {
    console.error("[Holosign] No platform credential is configured, cannot collect");
    return;
  }

  let collected: { apiKey: string };
  try {
    collected = await client.collectAccountRequestKey(row.providerRequestId);
  } catch (err) {
    if (err instanceof HolosignApiError && err.status === 409) {
      // One INVALID_STATE for four different causes, and the body does not say
      // which. Nothing is written and nothing is reported: the next poll reads
      // the request and its own status and key_collected decide what this row
      // becomes. Branching on a cause here would be a guess.
      return;
    }
    throw err;
  }

  await saveConnection({
    ownerId: row.ownerId,
    email: fresh.email,
    apiKey: collected.apiKey,
    source: "account_request",
    accountRequestId: row.id,
  });
  await updateRequest(row.id, {
    status: "collected",
    keyCollected: true,
    lastPolledAt: now,
    lastError: null,
    updatedAt: now,
  });
}

/**
 * One pass over every request that is still waiting on the provider.
 *
 * There is no webhook for approvals, so this is the only way an approval is
 * ever noticed. A refused platform credential stops the whole run rather than
 * burning one call per open row against the rate limit.
 */
export async function pollOpenRequests(deps: ConnectDeps = {}): Promise<PollSummary> {
  const now = nowOf(deps);
  const client = platformClient(deps);
  if (!client) {
    console.error("[Holosign] No platform credential is configured, account requests not polled");
    return { polled: 0, skipped: 0, stopped: true };
  }

  const rows = (await getDb()
    .select()
    .from(holosignAccountRequests)
    .where(inArray(holosignAccountRequests.status, [...OPEN_REQUEST_STATUSES]))
    .limit(POLL_BATCH_SIZE)) as HolosignRequestRow[];

  const withClient: ConnectDeps = { ...deps, makePlatformClient: () => client };
  let polled = 0;
  let skipped = 0;

  for (const row of rows) {
    const last = toTime(row.lastPolledAt);
    if (last !== null && now.getTime() - last < POLL_MIN_INTERVAL_MS) {
      skipped += 1;
      continue;
    }

    try {
      const fresh = await client.getAccountRequest(row.providerRequestId);
      await advanceRequest(row, fresh, withClient);
      polled += 1;
    } catch (err) {
      if (err instanceof HolosignApiError && (err.status === 401 || err.status === 403)) {
        console.error(
          `[Holosign] The platform account may not read account requests (${err.status} ${err.code}), poll stopped`,
        );
        return { polled, skipped, stopped: true };
      }
      console.error(`[Holosign] Account request ${row.id} could not be advanced: ${safeErrorMessage(err)}`);
      await updateRequest(row.id, {
        lastPolledAt: now,
        lastError: safeErrorMessage(err).slice(0, 1000),
        updatedAt: now,
      });
    }
  }

  return { polled, skipped, stopped: false };
}

/**
 * Store a key the landlord pasted, after Holosign has accepted it.
 *
 * The way back in when the account-request flow cannot be used, and the only
 * way the connected state can be reached at all today, because the provider has
 * no sandbox. The key is proved before it is stored: an unverified key would
 * look connected and then fail on the first lease that mattered.
 */
export async function pasteKey(
  p: { ownerId: string; accountEmail: string; apiKey: string; webhookSecret?: string | null },
  deps: ConnectDeps = {},
): Promise<PasteKeyResult> {
  try {
    await keyClient(p.apiKey, deps).verifyKey();
  } catch (err) {
    if (err instanceof HolosignApiError && err.status === 401) {
      console.error(`[Holosign] Owner ${p.ownerId} pasted a credential the provider refused`);
      return { ok: false, code: "BAD_KEY" };
    }
    throw err;
  }

  await saveConnection({
    ownerId: p.ownerId,
    email: p.accountEmail,
    apiKey: p.apiKey,
    source: "pasted",
    accountRequestId: null,
  });
  if (p.webhookSecret && p.webhookSecret.trim() !== "") {
    await saveWebhookSecret(p.ownerId, p.webhookSecret.trim());
  }
  return { ok: true, status: await getConnectionStatus(p.ownerId) };
}
