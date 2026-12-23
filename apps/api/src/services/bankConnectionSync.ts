/**
 * Phase 09 Plan 03 Task 1 — Single source-of-truth sync service.
 *
 * Called by:
 *   1. paymentCheckWorker Phase B (cron-driven polling, see jobs/paymentCheckWorker.ts)
 *   2. POST /api/v1/bank-connections/:id/sync (manual landlord-triggered, see routes/bankConnections.ts)
 *
 * Pipeline:
 *   1. Load bank_connections row by id. Skip with zero result if not active.
 *   2. Decrypt access + refresh tokens (lib/encryption.ts AES-256-GCM triplet).
 *   3. Construct PontoConnectProvider with the per-landlord tokens (factory accepts optional tokens).
 *   4. Compute dateFrom — lastSyncAt if present, otherwise 90 days ago
 *      (CHANGED from the inline 3-day fallback in worker Phase B per RESEARCH Pitfall 8 —
 *      first-sync backfill window must be wide enough to catch the previous rent cycle).
 *   5. Fetch transactions via provider.getTransactions.
 *   6. Persist into bank_statements via importBankStatements (encrypted at rest + dedup safe).
 *   7. Feed inserted rows into processIncomingTransactions (the existing Phase 2 matcher).
 *   8. Update bank_statements.matchedPaymentId + matchStatus + matchedAt for matched rows.
 *   9. Update bank_connections.lastSyncAt + clear errorMessage.
 *
 * On thrown error: do NOT swallow. The worker's per-iteration try/catch writes
 * errorMessage to bank_connections (T-09-03-09 — the message must not contain
 * the access token; only the row id is logged here, not the token).
 */

import { eq, and } from "drizzle-orm";
import {
  getDb,
  bankConnections,
  bankStatements,
} from "@rentular/db";
import { getBankAccountDataProvider } from "../lib/bankAccountData";
import { refreshAccessToken, syncAccountTransactions } from "../lib/pontoConnect";
import { decrypt, encrypt } from "../lib/encryption";
import { syncBankTrackingQuantity } from "../lib/billingStripe";
import { importBankStatements } from "./bankStatementImporter";
import { processIncomingTransactions } from "./transactionMatcher";
import type { ProcessOutcome } from "./transactionMatcher";
import { autoAssignByIban } from "./ibanMatcher";
import { autoAssignByAmount } from "./amountMatcher";
import type { IncomingTransaction } from "../lib/bankAccountData";
import { ymdInZone } from "../lib/timezone";
import { fetchEnableBankingTransactions } from "./enableBankingSync";
import { warnConnectionNow } from "./bankReauthWarnings";

export interface SyncResult {
  fetched: number;
  matched: number;
  mismatched: number;
  unmatched: number;
  skippedDuplicates: number;
  amountAssigned: number;
}

// 90-day backfill on first sync (RESEARCH Pitfall 8). The literal multiplication
// is preserved in source so the acceptance-criterion grep matches.
const FIRST_SYNC_BACKFILL_MS = 90 * 24 * 60 * 60 * 1000;

function decryptTriplet(
  encryptedColumn: string | null,
  ivColumn: string | null,
  authTagColumn: string | null,
): string {
  if (!encryptedColumn || !ivColumn || !authTagColumn) {
    throw new Error(
      "[BankSync] missing encrypted token triplet on bank_connections row",
    );
  }
  return decrypt(encryptedColumn, ivColumn, authTagColumn);
}

function isoDate(d: Date): string {
  return ymdInZone(d);
}

// Per-connection in-flight lock. Refresh tokens are single-use (Ibanity), so two
// concurrent syncs of the same connection (e.g. cron + manual "Sync now") must
// not both try to exchange the same refresh token. Callers share the in-flight
// promise instead of racing.
const inFlight = new Map<string, Promise<SyncResult>>();

/**
 * Sync one connection. Pass the landlord's IP and user agent when they asked
 * for the sync themselves: Ponto wants the IP, Enable Banking the PSU headers.
 */
export function syncBankConnection(
  connectionId: string,
  customerIpAddress?: string,
  customerUserAgent?: string,
): Promise<SyncResult> {
  const existing = inFlight.get(connectionId);
  if (existing) return existing;
  const p = runSync(connectionId, customerIpAddress, customerUserAgent).finally(() =>
    inFlight.delete(connectionId),
  );
  inFlight.set(connectionId, p);
  return p;
}

type ConnectionRow = typeof bankConnections.$inferSelect;

const EMPTY_RESULT: SyncResult = {
  fetched: 0,
  matched: 0,
  mismatched: 0,
  unmatched: 0,
  skippedDuplicates: 0,
  amountAssigned: 0,
};

/** Ponto: rotate the tokens, ask Ponto to synchronize, read the transactions. */
async function fetchPontoTransactions(
  db: ReturnType<typeof getDb>,
  conn: ConnectionRow,
  customerIpAddress?: string,
): Promise<{ transactions: IncomingTransaction[]; dateFrom: string }> {
  const connectionId = conn.id;
  const externalAccountId = conn.externalAccountId!;
  const model = conn.pontoModel ?? "ppm";

  // Ponto access tokens are short-lived and refresh tokens are single-use and
  // rotate on every exchange (Ibanity docs). So each sync exchanges the stored
  // refresh token for a fresh access token, then persists BOTH rotated tokens
  // encrypted before using them. The in-flight lock above prevents two syncs of
  // the same connection racing on the single-use refresh token.
  const refreshToken = decryptTriplet(
    conn.encryptedRefreshToken,
    conn.refreshTokenIv,
    conn.refreshTokenAuthTag,
  );

  let accessToken: string;
  try {
    const fresh = await refreshAccessToken(refreshToken, model);
    accessToken = fresh.accessToken;
    const encA = encrypt(fresh.accessToken);
    const encR = encrypt(fresh.refreshToken);
    await db
      .update(bankConnections)
      .set({
        encryptedAccessToken: encA.encrypted,
        tokenIv: encA.iv,
        tokenAuthTag: encA.tag,
        encryptedRefreshToken: encR.encrypted,
        refreshTokenIv: encR.iv,
        refreshTokenAuthTag: encR.tag,
        updatedAt: new Date(),
      })
      .where(eq(bankConnections.id, connectionId));
  } catch (err) {
    // Refresh failed: the consent is likely expired or revoked upstream. Flag
    // the connection so the UI can prompt re-authorization. Never log the token.
    console.error(
      `[BankSync] Connection ${connectionId} token refresh failed:`,
      (err as Error).message,
    );
    await db
      .update(bankConnections)
      .set({
        status: "expired",
        errorMessage: "Ponto token refresh failed; re-authorization required",
        updatedAt: new Date(),
      })
      .where(eq(bankConnections.id, connectionId));
    await warnConnectionNow(connectionId).catch((e) =>
      console.error(`[BankSync] Re-login warning failed for ${connectionId}:`, e),
    );
    // An expired consent is no longer a monitored account, so it stops being
    // billed from here (D-08). The count pushed is absolute and read from the
    // database, and the daily billingReconcileWorker is the safety net if this
    // call cannot reach Stripe.
    await syncBankTrackingQuantity(conn.ownerId).catch((e) =>
      console.error(
        `[BankSync] quantity sync after expiry failed for ${connectionId}:`,
        (e as Error).message,
      ),
    );
    throw new Error(
      `[BankSync] Connection ${connectionId} token refresh failed; marked expired`,
    );
  }

  // Provider with the freshly-refreshed access token, bound to the connection's
  // Ponto application (PPM/CPM).
  const provider = getBankAccountDataProvider({ accessToken, model });

  // Ponto only exposes transactions AFTER a synchronization pulls them from the
  // bank. Trigger one and wait. Requires the customer IP (PSD2): the landlord's
  // request IP for a manual "Sync now", or PONTO_SYNC_IP for background cron.
  const customerIp = customerIpAddress || process.env.PONTO_SYNC_IP;
  if (customerIp) {
    try {
      const status = await syncAccountTransactions({
        accessToken,
        accountId: externalAccountId,
        customerIpAddress: customerIp,
        model,
      });
      console.log(
        `[BankSync] Connection ${connectionId} synchronization: ${status}`,
      );
    } catch (err) {
      console.warn(
        `[BankSync] Connection ${connectionId} synchronization failed; reading available data:`,
        (err as Error).message,
      );
    }
  } else {
    console.warn(
      `[BankSync] Connection ${connectionId}: no customer IP (set PONTO_SYNC_IP or pass one); reading cached transactions only`,
    );
  }

  // dateFrom: lastSyncAt → that ISO date; else first-sync backfill = now - 90 days
  const dateFrom = conn.lastSyncAt
    ? isoDate(conn.lastSyncAt)
    : isoDate(new Date(Date.now() - FIRST_SYNC_BACKFILL_MS));

  // Fetch transactions from provider
  const transactions = await provider.getTransactions({
    accountId: externalAccountId,
    dateFrom,
  });

  return { transactions, dateFrom };
}

/**
 * Link every bank statement row the OGM matcher matched to its payment.
 *
 * One update per reported match, keyed on (connection_id,
 * external_transaction_id), the table's unique index, so each one touches a
 * single row. A row the matcher did not report is left alone and keeps
 * match_status "unmatched" with matched_payment_id and matched_at NULL: it is
 * then still picked up by the IBAN and amount passes. A row that matched
 * nothing must never read as matched, because a landlord seeing that believes
 * a tenant paid and stops chasing real arrears.
 *
 * A failed row is logged and skipped rather than failing the sync, with ids
 * only: no counterparty name and no IBAN.
 */
export async function persistOgmMatches(
  db: ReturnType<typeof getDb>,
  connectionId: string,
  results: ProcessOutcome["results"],
): Promise<void> {
  for (const r of results) {
    try {
      // eslint-disable-next-line @typescript-eslint/no-explicit-any
      await (db as any)
        .update(bankStatements)
        .set({
          matchedPaymentId: r.paymentId,
          matchStatus: r.confidence === "exact" ? "matched" : "mismatched_amount",
          matchedAt: new Date(),
        })
        .where(
          and(
            eq(bankStatements.connectionId, connectionId),
            eq(bankStatements.externalTransactionId, r.transactionId),
          ),
        );
    } catch (err) {
      console.error(
        `[BankSync] Connection ${connectionId}: linking statement ${r.transactionId} to payment ${r.paymentId} failed`,
        err,
      );
    }
  }
}

async function runSync(
  connectionId: string,
  customerIpAddress?: string,
  customerUserAgent?: string,
): Promise<SyncResult> {
  const db = getDb();

  // Load the connection row
  const rows = await db
    .select()
    .from(bankConnections)
    .where(eq(bankConnections.id, connectionId))
    .limit(1);

  const conn = rows[0];
  if (!conn) {
    throw new Error(`[BankSync] Connection ${connectionId} not found`);
  }

  if (conn.status !== "active") {
    console.log(
      `[BankSync] Connection ${connectionId} is ${conn.status}; skipping sync`,
    );
    return {
      fetched: 0,
      matched: 0,
      mismatched: 0,
      unmatched: 0,
      skippedDuplicates: 0,
      amountAssigned: 0,
    };
  }

  if (!conn.externalAccountId) {
    console.warn(
      `[BankSync] Connection ${connectionId} has no externalAccountId; skipping sync`,
    );
    return {
      fetched: 0,
      matched: 0,
      mismatched: 0,
      unmatched: 0,
      skippedDuplicates: 0,
      amountAssigned: 0,
    };
  }

  let fetchedWindow: { transactions: IncomingTransaction[]; dateFrom: string } | null;
  if (conn.provider === "enable_banking") {
    fetchedWindow = await fetchEnableBankingTransactions(db, conn, {
      ipAddress: customerIpAddress,
      userAgent: customerUserAgent,
    });
  } else {
    fetchedWindow = await fetchPontoTransactions(db, conn, customerIpAddress);
  }
  if (!fetchedWindow) return { ...EMPTY_RESULT };
  const { transactions, dateFrom } = fetchedWindow;

  console.log(
    `[BankSync] Connection ${connectionId}: fetched ${transactions.length} transactions since ${dateFrom}`,
  );

  // Persist into bank_statements (encrypted + dedup-safe)
  const { inserted, skippedDuplicates } = await importBankStatements(
    connectionId,
    transactions,
  );

  // Map inserted rows back into IncomingTransaction shape for the matcher.
  // We re-use the original transaction objects to preserve full fidelity
  // (debtorName etc. are needed by the matcher's notes).
  const insertedIds = new Set(inserted.map((r) => r.externalTransactionId));
  const matchableTransactions: IncomingTransaction[] = transactions.filter(
    (t) => insertedIds.has(t.transactionId),
  );

  const matchResult = await processIncomingTransactions(
    conn.ownerId,
    matchableTransactions,
  );

  // Persist the matcher outcome back onto bank_statements, one row per match.
  await persistOgmMatches(db, connectionId, matchResult.results);

  // Second matching pass: auto-assign still-unmatched credits whose sender
  // IBAN is a known tenant account (structured-communication matcher above
  // only handles OGM transfers). Best-effort — never fail the sync.
  let ibanAssigned = 0;
  try {
    ibanAssigned = await autoAssignByIban(db, conn.ownerId, connectionId);
  } catch (err) {
    console.warn(
      `[BankSync] Connection ${connectionId}: IBAN auto-assign pass failed`,
      err,
    );
  }

  // Third matching pass: assign by unique amount and learn the sender IBAN.
  let amountAssigned = 0;
  try {
    amountAssigned = await autoAssignByAmount(db, conn.ownerId, connectionId);
  } catch (err) {
    console.warn(
      `[BankSync] Connection ${connectionId}: amount auto-assign pass failed`,
      err,
    );
  }

  // Update lastSyncAt + clear errorMessage
  await db
    .update(bankConnections)
    .set({
      lastSyncAt: new Date(),
      errorMessage: null,
      updatedAt: new Date(),
    })
    .where(eq(bankConnections.id, connectionId));

  return {
    fetched: transactions.length,
    matched: matchResult.matched + ibanAssigned + amountAssigned,
    mismatched: matchResult.mismatched,
    unmatched: Math.max(
      0,
      matchResult.unmatched - ibanAssigned - amountAssigned,
    ),
    skippedDuplicates,
    amountAssigned,
  };
}
