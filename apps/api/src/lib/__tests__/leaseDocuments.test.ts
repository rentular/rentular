/**
 * The signing document store: one assertion set per behaviour the send
 * pipeline, the webhook and the reconciler all lean on.
 *
 * The database is mocked the way gocardlessConnections.test.ts mocks it, with
 * one difference: `@rentular/db` is only partially mocked, so `leaseDocuments`
 * is the real Drizzle table. That lets a WHERE clause and an ORDER BY be
 * rendered to SQL with the real column names (the pattern of
 * scripts/__tests__/fireAlarmReminderSql.test.ts), which is the only way to
 * assert the two clauses this module is relied on for: the id-plus-lease-id
 * read and the oldest-reconciled-first batch.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { MySqlDialect } from "drizzle-orm/mysql-core";
import type { SQLWrapper } from "drizzle-orm";

type Call = {
  op: "select" | "insert" | "update" | "execute";
  columns?: Record<string, unknown>;
  values?: Record<string, unknown>;
  set?: Record<string, unknown>;
  where?: SQLWrapper;
  orderBy?: SQLWrapper[];
  limit?: number;
  statement?: SQLWrapper;
};

const calls: Call[] = [];
let selectResults: unknown[][] = [];
let updateResults: unknown[] = [];
let insertError: unknown = null;

function nextSelect(): unknown[] {
  return selectResults.length > 0 ? (selectResults.shift() as unknown[]) : [];
}

function nextUpdate(): unknown {
  return updateResults.length > 0 ? updateResults.shift() : [{ affectedRows: 1 }];
}

const fakeDb = {
  select(columns: Record<string, unknown>) {
    const call: Call = { op: "select", columns };
    calls.push(call);
    const tail = {
      orderBy(...orderBy: SQLWrapper[]) {
        call.orderBy = orderBy;
        return {
          limit(limit: number) {
            call.limit = limit;
            return Promise.resolve(nextSelect());
          },
          then(resolve: (rows: unknown[]) => unknown) {
            return Promise.resolve(nextSelect()).then(resolve);
          },
        };
      },
      limit(limit: number) {
        call.limit = limit;
        return Promise.resolve(nextSelect());
      },
      then(resolve: (rows: unknown[]) => unknown) {
        return Promise.resolve(nextSelect()).then(resolve);
      },
    };
    return {
      from() {
        return {
          where(where: SQLWrapper) {
            call.where = where;
            return tail;
          },
          ...tail,
        };
      },
    };
  },
  insert() {
    return {
      values(values: Record<string, unknown>) {
        calls.push({ op: "insert", values });
        if (insertError) return Promise.reject(insertError);
        return Promise.resolve([{ affectedRows: 1 }]);
      },
    };
  },
  update() {
    return {
      set(set: Record<string, unknown>) {
        const call: Call = { op: "update", set };
        calls.push(call);
        return {
          where(where: SQLWrapper) {
            call.where = where;
            return Promise.resolve(nextUpdate());
          },
        };
      },
    };
  },
  execute(statement: SQLWrapper) {
    calls.push({ op: "execute", statement });
    return Promise.resolve(nextUpdate());
  },
};

const writeBytes = vi.fn(async (..._args: unknown[]) => ({
  bytes: 1234,
  sha256: "a".repeat(64),
}));

vi.mock("@rentular/db", async (importOriginal) => {
  const actual = (await importOriginal()) as Record<string, unknown>;
  return {
    ...actual,
    getDb: () => fakeDb,
    writeLeaseDocumentBytes: (...args: unknown[]) =>
      (writeBytes as unknown as (...a: unknown[]) => unknown)(...args),
  };
});

import {
  COMPLETED_DELIVERY_BACKOFF_MINUTES,
  COMPLETED_DELIVERY_MAX_ATTEMPTS,
  DOCUMENT_COLUMNS,
  DocumentInFlightError,
  NON_TERMINAL_STATUSES,
  OPEN_STATUSES,
  ORPHAN_DRAFT_GRACE_SECONDS,
  SEND_CONFIRM_GRACE_SECONDS,
  SENDING_SLOW_SECONDS,
  TERMINAL_STATUSES,
  applyProviderDocument,
  bumpAttempt,
  closeOrphanDrafts,
  createDocumentRow,
  deliveryDue,
  listLatestDocuments,
  listNonTerminalDocuments,
  listUndeliveredCompleted,
  loadDocumentByProviderId,
  loadDocumentForLease,
  loadOpenDocument,
  mapProviderStatus,
  markCompletedDelivered,
  markProviderDraft,
  markProviderGone,
  markSendFailed,
  markSending,
  markVoidedLocally,
  nextStatus,
  recordSignerDelivery,
  reopenForResend,
  returnToDraft,
  shouldReturnToDraft,
  storeCompletedPdf,
  toDocumentView,
  touchReconciled,
  type DocumentSigner,
  type LeaseDocumentRow,
} from "../leaseDocuments";

const dialect = new MySqlDialect();

function render(value: SQLWrapper | undefined): { sql: string; params: unknown[] } {
  if (!value) return { sql: "", params: [] };
  const { sql, params } = dialect.sqlToQuery(value.getSQL());
  return { sql, params };
}

function renderOrder(parts: SQLWrapper[] | undefined): string {
  return (parts ?? []).map((p) => render(p).sql).join(", ");
}

const NOW = new Date("2026-03-01T12:00:00Z");

function signer(over: Partial<DocumentSigner> = {}): DocumentSigner {
  return {
    signerKey: "tenant-0",
    role: "tenant",
    name: "Tine Peeters",
    email: "tine@example.com",
    order: 0,
    signedAt: null,
    deliveredAt: null,
    deliveryAttempts: 0,
    lastDeliveryAttemptAt: null,
    ...over,
  };
}

function row(over: Partial<LeaseDocumentRow> = {}): LeaseDocumentRow {
  return {
    id: "doc-1",
    leaseId: "lease-1",
    ownerId: "owner-1",
    kind: "agreement",
    source: "generated",
    status: "draft",
    attempt: 1,
    providerDocumentId: null,
    language: "nl",
    inputs: null,
    signers: [signer()],
    anchors: [],
    pageCount: 3,
    openSlot: "lease-1:agreement",
    sendRequestedAt: null,
    errorCode: null,
    retryAfterAt: null,
    sourcePdfSha256: "b".repeat(64),
    sentAt: null,
    expiresAt: null,
    completedAt: null,
    completedPdfBytes: null,
    completedPdfSha256: null,
    completedDeliveredAt: null,
    lastReconciledAt: null,
    createdAt: new Date("2026-02-01T00:00:00Z"),
    updatedAt: new Date("2026-02-01T00:00:00Z"),
    ...over,
  };
}

const PDF = Buffer.concat([Buffer.from("%PDF-1.7\n", "ascii"), Buffer.alloc(32, 0x20)]);

beforeEach(() => {
  calls.length = 0;
  selectResults = [];
  updateResults = [];
  insertError = null;
  writeBytes.mockClear();
  vi.restoreAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("mapProviderStatus", () => {
  it("maps the eight known statuses to themselves and anything else to null", () => {
    for (const status of [...OPEN_STATUSES, ...TERMINAL_STATUSES]) {
      expect(mapProviderStatus(status)).toBe(status);
    }
    expect(mapProviderStatus("archived")).toBeNull();
    expect(mapProviderStatus("")).toBeNull();
    expect(mapProviderStatus("COMPLETED")).toBeNull();
  });
});

describe("nextStatus", () => {
  it("completes a sent row only once its bytes are stored", () => {
    expect(nextStatus("sent", "completed", false)).toBe("sent");
    expect(nextStatus("sent", "completed", true)).toBe("completed");
  });

  it("never leaves a terminal status and keeps the current one for an unknown provider status", () => {
    for (const terminal of TERMINAL_STATUSES) {
      expect(nextStatus(terminal, "sent", true)).toBe(terminal);
      expect(nextStatus(terminal, "draft", false)).toBe(terminal);
      expect(nextStatus(terminal, "completed", true)).toBe(terminal);
    }
    expect(nextStatus("sent", "archived", false)).toBe("sent");
    expect(nextStatus("draft", "nonsense", false)).toBe("draft");
  });

  it("moves forward through the open statuses and never back", () => {
    expect(nextStatus("sending", "sent", false)).toBe("sent");
    expect(nextStatus("sent", "partially_signed", false)).toBe("partially_signed");
    expect(nextStatus("partially_signed", "sent", false)).toBe("partially_signed");
  });

  it("does not move a sending row back to draft on its own", () => {
    expect(nextStatus("sending", "draft", false)).toBe("sending");
  });
});

describe("shouldReturnToDraft", () => {
  it("is true only for a sending row the provider still calls a draft, after the grace", () => {
    const at = (seconds: number) =>
      new Date(NOW.getTime() - seconds * 1000);
    expect(
      shouldReturnToDraft(
        { status: "sending", sendRequestedAt: at(SEND_CONFIRM_GRACE_SECONDS - 1) },
        "draft",
        NOW,
      ),
    ).toBe(false);
    expect(
      shouldReturnToDraft(
        { status: "sending", sendRequestedAt: at(SEND_CONFIRM_GRACE_SECONDS) },
        "draft",
        NOW,
      ),
    ).toBe(true);
    expect(
      shouldReturnToDraft({ status: "sending", sendRequestedAt: null }, "draft", NOW),
    ).toBe(true);
  });

  it("is false for every other row status and every other provider status", () => {
    const old = new Date(NOW.getTime() - 86_400_000);
    for (const status of [...OPEN_STATUSES, ...TERMINAL_STATUSES]) {
      if (status === "sending") continue;
      expect(shouldReturnToDraft({ status, sendRequestedAt: old }, "draft", NOW)).toBe(false);
    }
    for (const provider of ["sent", "completed", "voided", "expired", "sending", "nonsense"]) {
      expect(
        shouldReturnToDraft({ status: "sending", sendRequestedAt: old }, provider, NOW),
      ).toBe(false);
    }
  });
});

describe("createDocumentRow", () => {
  const params = {
    leaseId: "lease-1",
    ownerId: "owner-1",
    kind: "agreement" as const,
    source: "generated" as const,
    language: "nl" as const,
    inputs: { clauseIds: ["a"] },
    signers: [signer()],
    anchors: [
      {
        signerKey: "tenant-0",
        page: 3,
        xPt: 10,
        yPt: 20,
        widthPt: 160,
        heightPt: 40,
        pageWidthPt: 595,
        pageHeightPt: 842,
      },
    ],
    pageCount: 3,
  };

  it("stores the anchors, the page count and the open slot of the lease and kind", async () => {
    const created = await createDocumentRow(params);
    const insert = calls.find((c) => c.op === "insert");
    expect(insert?.values).toMatchObject({
      leaseId: "lease-1",
      kind: "agreement",
      status: "draft",
      pageCount: 3,
      openSlot: "lease-1:agreement",
    });
    expect(insert?.values?.anchors).toEqual(params.anchors);
    expect(created.openSlot).toBe("lease-1:agreement");
    expect(created.pageCount).toBe(3);
  });

  it("throws DocumentInFlightError on the unique open slot and writes nothing else", async () => {
    insertError = { code: "ER_DUP_ENTRY", message: "Duplicate entry 'lease-1:agreement'" };
    await expect(createDocumentRow(params)).rejects.toBeInstanceOf(DocumentInFlightError);
    expect(calls.filter((c) => c.op === "insert")).toHaveLength(1);
    expect(calls.filter((c) => c.op === "update")).toHaveLength(0);
    expect(calls.filter((c) => c.op === "execute")).toHaveLength(0);
  });

  it("refuses a page count below one or not an integer before any insert", async () => {
    await expect(createDocumentRow({ ...params, pageCount: 0 })).rejects.toThrow(/page count/i);
    await expect(createDocumentRow({ ...params, pageCount: 2.5 })).rejects.toThrow(/page count/i);
    expect(calls).toHaveLength(0);
  });
});

describe("the open slot is released on every terminal status", () => {
  it("storeCompletedPdf, markSendFailed, markVoidedLocally, markProviderGone and closeOrphanDrafts all null it", async () => {
    await storeCompletedPdf(row({ status: "sent" }), PDF, NOW);
    await markSendFailed("doc-1", "QUOTA_EXCEEDED", null);
    await markVoidedLocally("doc-1");
    await markProviderGone("doc-1");
    await closeOrphanDrafts(NOW);

    const wrote = calls.filter((c) => c.op === "update" || c.op === "execute");
    expect(wrote).toHaveLength(5);
    for (const call of wrote) {
      const text =
        call.op === "update"
          ? JSON.stringify(call.set)
          : render(call.statement).sql;
      const releases =
        call.op === "update"
          ? (call.set as { openSlot?: unknown }).openSlot === null
          : /open_slot\s*=\s*NULL/i.test(text);
      expect(releases).toBe(true);
    }
  });

  it("lets the lease take the slot again afterwards", async () => {
    await markProviderGone("doc-1");
    calls.length = 0;
    await createDocumentRow({
      leaseId: "lease-1",
      ownerId: "owner-1",
      kind: "agreement",
      source: "generated",
      language: "nl",
      inputs: null,
      signers: [signer()],
      anchors: [],
      pageCount: 1,
    });
    expect(calls.filter((c) => c.op === "insert")).toHaveLength(1);
  });
});

describe("markProviderGone", () => {
  it("closes the row, drops the source bytes and names the four open statuses, in one statement", async () => {
    await markProviderGone("doc-1");
    const execs = calls.filter((c) => c.op === "execute");
    expect(execs).toHaveLength(1);
    const { sql, params } = render(execs[0]?.statement);
    expect(sql).toMatch(/status\s*=\s*'send_failed'/i);
    expect(sql).toMatch(/error_code\s*=\s*'PROVIDER_DOCUMENT_GONE'/i);
    expect(sql).toMatch(/open_slot\s*=\s*NULL/i);
    expect(sql).toMatch(/retry_after_at\s*=\s*NULL/i);
    expect(sql).toMatch(/source_pdf\s*=\s*NULL/i);
    expect(sql).toMatch(/source_pdf_sha256\s*=\s*NULL/i);
    for (const status of OPEN_STATUSES) {
      expect(sql).toContain(`'${status}'`);
    }
    expect(sql).not.toMatch(/'completed'|'voided'|'expired'/);
    expect(params).toContain("doc-1");
  });

  it("leaves a row it closed unable to resend and unable to move again", () => {
    const closed = row({
      status: "send_failed",
      errorCode: "PROVIDER_DOCUMENT_GONE",
      openSlot: null,
      sourcePdfSha256: null,
    });
    expect(toDocumentView(closed, NOW)?.canResend).toBe(false);
    expect(nextStatus(closed.status, "sent", false)).toBe("send_failed");
    expect(nextStatus(closed.status, "completed", true)).toBe("send_failed");
  });
});

describe("closeOrphanDrafts", () => {
  it("matches only a byte-less draft past the grace and returns the number closed", async () => {
    updateResults = [[{ affectedRows: 2 }]];
    const closed = await closeOrphanDrafts(NOW);
    expect(closed).toBe(2);

    const update = calls.find((c) => c.op === "update");
    expect(update?.set).toMatchObject({ status: "voided", openSlot: null });
    const { sql, params } = render(update?.where);
    expect(sql).toMatch(/`status`\s*=\s*\?/);
    expect(sql).toMatch(/`source_pdf_sha256` is null/i);
    expect(sql).toMatch(/`created_at`\s*<=\s*\?/);
    expect(params[0]).toBe("draft");

    // Drizzle binds a timestamp as the UTC string the driver sends.
    const cutoff = new Date(`${String(params[1]).replace(" ", "T")}Z`);
    expect(cutoff.getTime()).toBe(NOW.getTime() - ORPHAN_DRAFT_GRACE_SECONDS * 1000);

    // The boundary, read off the cutoff the statement actually binds.
    const at = (seconds: number) => new Date(NOW.getTime() - seconds * 1000);
    expect(at(ORPHAN_DRAFT_GRACE_SECONDS - 1).getTime() <= cutoff.getTime()).toBe(false);
    expect(at(ORPHAN_DRAFT_GRACE_SECONDS).getTime() <= cutoff.getTime()).toBe(true);
  });

  it("never matches a draft whose bytes were stored, however old", async () => {
    await closeOrphanDrafts(NOW);
    const { sql } = render(calls.find((c) => c.op === "update")?.where);
    // `is null` on the digest is what excludes every draft that has bytes.
    expect(sql).toMatch(/`source_pdf_sha256` is null/i);
  });
});

describe("markSending", () => {
  it("carries the draft status in its WHERE and reports that it changed a row", async () => {
    updateResults = [[{ affectedRows: 1 }]];
    expect(await markSending("doc-1", NOW)).toBe(true);
    const update = calls.find((c) => c.op === "update");
    expect(update?.set).toMatchObject({ status: "sending", sendRequestedAt: NOW });
    const { params } = render(update?.where);
    expect(params).toContain("draft");
    expect(params).toContain("doc-1");
  });

  it("reports false when the row was discarded or already sending", async () => {
    updateResults = [[{ affectedRows: 0 }]];
    expect(await markSending("doc-1", NOW)).toBe(false);
  });
});

describe("markSendFailed", () => {
  it("cannot rewrite a voided row, because only draft and sending are in its WHERE", async () => {
    updateResults = [[{ affectedRows: 0 }]];
    await markSendFailed("doc-1", "RATE_LIMITED", new Date(NOW.getTime() + 60_000));
    const update = calls.find((c) => c.op === "update");
    const { params } = render(update?.where);
    expect(params).toContain("draft");
    expect(params).toContain("sending");
    expect(params).not.toContain("voided");
    expect(update?.set).toMatchObject({ status: "send_failed", errorCode: "RATE_LIMITED" });
  });
});

describe("returnToDraft", () => {
  it("clears the error and keeps the attempt, the provider id, the slot and the bytes", async () => {
    await returnToDraft("doc-1");
    const update = calls.find((c) => c.op === "update");
    expect(update?.set).toMatchObject({ status: "draft", errorCode: null, retryAfterAt: null });
    const keys = Object.keys(update?.set ?? {});
    for (const kept of ["attempt", "providerDocumentId", "openSlot", "pageCount", "anchors", "sourcePdfSha256"]) {
      expect(keys).not.toContain(kept);
    }
  });
});

describe("reopenForResend", () => {
  it("takes the slot, increments the attempt and returns the new one", async () => {
    updateResults = [[{ affectedRows: 1 }]];
    selectResults = [[{ attempt: 3 }]];
    expect(await reopenForResend("doc-1", "lease-1", "agreement")).toBe(3);
    const update = calls.find((c) => c.op === "update");
    expect(update?.set).toMatchObject({ status: "draft", openSlot: "lease-1:agreement" });
    expect(render(update?.set?.attempt as SQLWrapper).sql).toMatch(/`attempt`\s*\+\s*1/);
    const { params } = render(update?.where);
    expect(params).toContain("send_failed");
  });

  it("throws DocumentInFlightError when another row holds the slot and changes nothing", async () => {
    updateResults = [];
    const boom = { code: "ER_DUP_ENTRY", message: "Duplicate entry" };
    const original = fakeDb.update;
    fakeDb.update = () => ({
      set(set: Record<string, unknown>) {
        calls.push({ op: "update", set });
        return { where: () => Promise.reject(boom) };
      },
    });
    try {
      await expect(reopenForResend("doc-1", "lease-1", "agreement")).rejects.toBeInstanceOf(
        DocumentInFlightError,
      );
    } finally {
      fakeDb.update = original;
    }
    expect(calls.filter((c) => c.op === "select")).toHaveLength(0);
  });
});

describe("listNonTerminalDocuments", () => {
  it("takes the batch oldest reconciled first, never-reconciled rows ahead of them", async () => {
    selectResults = [[]];
    await listNonTerminalDocuments(25);
    const select = calls.find((c) => c.op === "select");
    const order = renderOrder(select?.orderBy);
    expect(order).toMatch(/`last_reconciled_at` asc/);
    expect(order).toMatch(/`created_at` asc/);
    expect(order.indexOf("last_reconciled_at")).toBeLessThan(order.indexOf("created_at"));
    expect(select?.limit).toBe(25);
    const { params } = render(select?.where);
    for (const status of NON_TERMINAL_STATUSES) {
      expect(params).toContain(status);
    }
  });

  it("touchReconciled moves a processed row to the back", async () => {
    await touchReconciled("doc-1");
    const update = calls.find((c) => c.op === "update");
    expect(update?.set).toHaveProperty("lastReconciledAt");
    expect((update?.set as { lastReconciledAt: Date }).lastReconciledAt).toBeInstanceOf(Date);
  });
});

describe("listUndeliveredCompleted", () => {
  it("asks for completed rows with no delivery stamp, oldest completion first", async () => {
    selectResults = [[]];
    await listUndeliveredCompleted(10);
    const select = calls.find((c) => c.op === "select");
    expect(renderOrder(select?.orderBy)).toMatch(/`completed_at` asc/);
    const { sql, params } = render(select?.where);
    expect(params).toContain("completed");
    expect(sql).toMatch(/`completed_delivered_at` is null/i);
    expect(select?.limit).toBe(10);
  });
});

describe("deliveryDue", () => {
  it("is false once delivered and false once the attempts are used up", () => {
    expect(deliveryDue(signer({ deliveredAt: NOW.toISOString() }), NOW)).toBe(false);
    expect(
      deliveryDue(
        signer({
          deliveryAttempts: COMPLETED_DELIVERY_MAX_ATTEMPTS,
          lastDeliveryAttemptAt: new Date(0).toISOString(),
        }),
        NOW,
      ),
    ).toBe(false);
  });

  it("is true for a signer never attempted", () => {
    expect(deliveryDue(signer(), NOW)).toBe(true);
  });

  it("waits the backoff of the attempt count before each retry", () => {
    for (let attempts = 1; attempts <= COMPLETED_DELIVERY_BACKOFF_MINUTES.length; attempts += 1) {
      const wait = COMPLETED_DELIVERY_BACKOFF_MINUTES[attempts - 1]!;
      const tooEarly = signer({
        deliveryAttempts: attempts,
        lastDeliveryAttemptAt: new Date(NOW.getTime() - (wait * 60_000 - 1000)).toISOString(),
      });
      const due = signer({
        deliveryAttempts: attempts,
        lastDeliveryAttemptAt: new Date(NOW.getTime() - wait * 60_000).toISOString(),
      });
      expect(deliveryDue(tooEarly, NOW)).toBe(false);
      expect(deliveryDue(due, NOW)).toBe(true);
    }
  });
});

describe("recordSignerDelivery", () => {
  const two = [signer(), signer({ signerKey: "landlord", role: "landlord", email: "l@example.com", order: 1 })];

  it("stamps one signer delivered and leaves the other untouched", async () => {
    selectResults = [[row({ signers: two })]];
    const updated = await recordSignerDelivery("doc-1", "tenant-0", "delivered", NOW);
    expect(updated.signers?.[0]?.deliveredAt).toBe(NOW.toISOString());
    expect(updated.signers?.[1]?.deliveredAt).toBeNull();
    expect(updated.signers?.[1]?.deliveryAttempts).toBe(0);
  });

  it("counts a failure on that signer only", async () => {
    selectResults = [[row({ signers: two })]];
    const updated = await recordSignerDelivery("doc-1", "landlord", "failed", NOW);
    expect(updated.signers?.[1]).toMatchObject({
      deliveryAttempts: 1,
      lastDeliveryAttemptAt: NOW.toISOString(),
      deliveredAt: null,
    });
    expect(updated.signers?.[0]?.deliveryAttempts).toBe(0);
  });

  it("changes nothing for an unknown signer key", async () => {
    selectResults = [[row({ signers: two })]];
    const updated = await recordSignerDelivery("doc-1", "tenant-9", "delivered", NOW);
    expect(updated.signers).toEqual(two);
    expect(calls.filter((c) => c.op === "update")).toHaveLength(0);
  });
});

describe("applyProviderDocument", () => {
  it("merges signed_at by email and preserves every delivery field", async () => {
    const stored = [
      signer({ deliveryAttempts: 2, lastDeliveryAttemptAt: "2026-02-20T00:00:00.000Z" }),
      signer({ signerKey: "landlord", role: "landlord", email: "Owner@Example.com", order: 1, deliveredAt: "2026-02-21T00:00:00.000Z" }),
    ];
    const updated = await applyProviderDocument(row({ status: "sent", signers: stored }), {
      status: "partially_signed",
      sent_at: "2026-02-19T10:00:00.000Z",
      completed_at: null,
      expires_at: "2026-03-19T10:00:00.000Z",
      signers: [
        { name: "Tine Peeters", email: "TINE@example.com", signed_at: "2026-02-22T09:00:00.000Z" },
        { name: "Owner", email: "owner@example.com", signed_at: null },
      ],
    });
    expect(updated.status).toBe("partially_signed");
    expect(updated.signers?.[0]).toMatchObject({
      signedAt: "2026-02-22T09:00:00.000Z",
      deliveryAttempts: 2,
      lastDeliveryAttemptAt: "2026-02-20T00:00:00.000Z",
    });
    expect(updated.signers?.[1]).toMatchObject({
      signedAt: null,
      deliveredAt: "2026-02-21T00:00:00.000Z",
    });
    expect(updated.sentAt?.toISOString()).toBe("2026-02-19T10:00:00.000Z");
    expect(updated.expiresAt?.toISOString()).toBe("2026-03-19T10:00:00.000Z");
    expect(updated.openSlot).toBe("lease-1:agreement");
  });

  it("releases the slot when the provider status is terminal", async () => {
    for (const provider of ["voided", "expired", "send_failed"]) {
      calls.length = 0;
      const updated = await applyProviderDocument(row({ status: "sent" }), {
        status: provider,
        sent_at: null,
        completed_at: null,
        expires_at: null,
        signers: [],
      });
      expect(updated.status).toBe(provider);
      expect(updated.openSlot).toBeNull();
      expect((calls.find((c) => c.op === "update")?.set as { openSlot?: unknown }).openSlot).toBeNull();
    }
  });
});

describe("storeCompletedPdf", () => {
  it("writes the bytes first, then completes the row and drops the source bytes", async () => {
    await storeCompletedPdf(row({ status: "sent" }), PDF, NOW);
    expect(writeBytes).toHaveBeenCalledTimes(1);
    expect(writeBytes.mock.calls[0]?.[0]).toMatchObject({ documentId: "doc-1", column: "completed" });
    const exec = calls.find((c) => c.op === "execute");
    const { sql, params } = render(exec?.statement);
    expect(sql).toMatch(/status\s*=\s*'completed'/i);
    expect(sql).toMatch(/completed_at\s*=\s*\?/i);
    expect(sql).toMatch(/open_slot\s*=\s*NULL/i);
    expect(sql).toMatch(/source_pdf\s*=\s*NULL/i);
    expect(sql).toMatch(/source_pdf_sha256\s*=\s*NULL/i);
    expect(params).toContain("doc-1");
  });

  it("refuses bytes that are not a PDF and writes nothing", async () => {
    await expect(
      storeCompletedPdf(row({ status: "sent" }), Buffer.from("<html>not a pdf"), NOW),
    ).rejects.toThrow(/%PDF-/);
    expect(writeBytes).not.toHaveBeenCalled();
    expect(calls).toHaveLength(0);
  });
});

describe("DOCUMENT_COLUMNS", () => {
  it("names neither blob column", () => {
    const keys = Object.keys(DOCUMENT_COLUMNS);
    expect(keys).not.toContain("sourcePdf");
    expect(keys).not.toContain("completedPdf");
    expect(keys).toContain("sourcePdfSha256");
    expect(keys).toContain("completedPdfBytes");
    expect(keys).toContain("id");
  });

  it("is the select list of every read in this module", async () => {
    selectResults = [[], [], []];
    await loadDocumentForLease("lease-1", "doc-1");
    await listLatestDocuments("lease-1");
    await listNonTerminalDocuments(5);
    for (const select of calls.filter((c) => c.op === "select")) {
      expect(Object.keys(select.columns ?? {})).not.toContain("sourcePdf");
      expect(Object.keys(select.columns ?? {})).not.toContain("completedPdf");
    }
  });
});

describe("loadDocumentForLease", () => {
  it("filters on the id and the lease id in one and(...)", async () => {
    selectResults = [[]];
    await loadDocumentForLease("lease-1", "doc-1");
    const { sql, params } = render(calls.find((c) => c.op === "select")?.where);
    expect(sql).toMatch(/`id` = \?/);
    expect(sql).toMatch(/`lease_id` = \?/);
    expect(sql).toMatch(/ and /);
    expect(params).toEqual(["doc-1", "lease-1"]);
  });
});

describe("loadOpenDocument and loadDocumentByProviderId", () => {
  it("reads the slot holder by the slot value", async () => {
    selectResults = [[row()]];
    const found = await loadOpenDocument("lease-1", "key_receipt");
    expect(found?.id).toBe("doc-1");
    const { sql, params } = render(calls.find((c) => c.op === "select")?.where);
    expect(sql).toMatch(/`open_slot` = \?/);
    expect(params).toEqual(["lease-1:key_receipt"]);
  });

  it("scopes a provider id read to the owner", async () => {
    selectResults = [[]];
    await loadDocumentByProviderId("owner-1", "prov-9");
    const { sql, params } = render(calls.find((c) => c.op === "select")?.where);
    expect(sql).toMatch(/`owner_id` = \?/);
    expect(sql).toMatch(/`provider_document_id` = \?/);
    expect(params).toEqual(["owner-1", "prov-9"]);
  });
});

describe("listLatestDocuments", () => {
  it("returns the newest row per kind by createdAt", async () => {
    selectResults = [
      [
        row({ id: "old-agreement", createdAt: new Date("2026-01-01T00:00:00Z") }),
        row({ id: "new-receipt", kind: "key_receipt", createdAt: new Date("2026-02-10T00:00:00Z") }),
        row({ id: "new-agreement", createdAt: new Date("2026-02-01T00:00:00Z") }),
        row({ id: "old-receipt", kind: "key_receipt", createdAt: new Date("2026-01-10T00:00:00Z") }),
      ],
    ];
    const latest = await listLatestDocuments("lease-1");
    expect(latest.agreement?.id).toBe("new-agreement");
    expect(latest.keyReceipt?.id).toBe("new-receipt");
  });
});

describe("toDocumentView", () => {
  it("returns null for a null row", () => {
    expect(toDocumentView(null, NOW)).toBeNull();
  });

  it("has a PDF only once bytes were stored", () => {
    expect(toDocumentView(row({ completedPdfBytes: null }), NOW)?.hasPdf).toBe(false);
    expect(toDocumentView(row({ completedPdfBytes: 0 }), NOW)?.hasPdf).toBe(false);
    expect(toDocumentView(row({ completedPdfBytes: 1 }), NOW)?.hasPdf).toBe(true);
  });

  it("turns retryAfterAt into whole minutes, at least one, and null once past", () => {
    expect(toDocumentView(row({ retryAfterAt: null }), NOW)?.retryAfterMinutes).toBeNull();
    expect(
      toDocumentView(row({ retryAfterAt: new Date(NOW.getTime() - 1000) }), NOW)?.retryAfterMinutes,
    ).toBeNull();
    expect(
      toDocumentView(row({ retryAfterAt: new Date(NOW.getTime() + 1000) }), NOW)?.retryAfterMinutes,
    ).toBe(1);
    expect(
      toDocumentView(row({ retryAfterAt: new Date(NOW.getTime() + 61_000) }), NOW)?.retryAfterMinutes,
    ).toBe(2);
  });

  it("can resend exactly a draft or send_failed row whose bytes are still held", () => {
    const can = (over: Partial<LeaseDocumentRow>) => toDocumentView(row(over), NOW)?.canResend;
    expect(can({ status: "draft", sourcePdfSha256: "c".repeat(64) })).toBe(true);
    expect(can({ status: "send_failed", sourcePdfSha256: "c".repeat(64) })).toBe(true);
    expect(can({ status: "draft", sourcePdfSha256: null })).toBe(false);
    expect(can({ status: "send_failed", sourcePdfSha256: null })).toBe(false);
    for (const status of ["sending", "sent", "partially_signed", "completed", "expired", "voided"] as const) {
      expect(can({ status, sourcePdfSha256: "c".repeat(64) })).toBe(false);
    }
  });

  it("names the signers a completed PDF could not be emailed to", () => {
    const used = signer({
      name: "Bad Address",
      deliveryAttempts: COMPLETED_DELIVERY_MAX_ATTEMPTS,
      deliveredAt: null,
    });
    const fine = signer({ name: "Good Address", deliveredAt: NOW.toISOString() });
    const trying = signer({ name: "Still Trying", deliveryAttempts: 1 });
    expect(
      toDocumentView(row({ status: "completed", signers: [used, fine, trying] }), NOW)?.undeliveredTo,
    ).toEqual(["Bad Address"]);
    expect(
      toDocumentView(row({ status: "sent", signers: [used, fine, trying] }), NOW)?.undeliveredTo,
    ).toEqual([]);
  });

  it("calls a send slow only after the floor, and only while sending", () => {
    const at = (seconds: number) => new Date(NOW.getTime() - seconds * 1000);
    const slow = (over: Partial<LeaseDocumentRow>) => toDocumentView(row(over), NOW)?.sendingSlow;
    expect(slow({ status: "sending", sendRequestedAt: at(SENDING_SLOW_SECONDS - 1) })).toBe(false);
    expect(slow({ status: "sending", sendRequestedAt: at(SENDING_SLOW_SECONDS) })).toBe(true);
    expect(slow({ status: "sending", sendRequestedAt: null })).toBe(false);
    for (const status of ["draft", "sent", "partially_signed", "completed", "send_failed", "expired", "voided"] as const) {
      expect(slow({ status, sendRequestedAt: at(3600) })).toBe(false);
    }
  });
});

describe("bumpAttempt and the small writes", () => {
  it("increments the attempt by exactly one and returns the new value", async () => {
    updateResults = [[{ affectedRows: 1 }]];
    selectResults = [[{ attempt: 4 }]];
    expect(await bumpAttempt("doc-1")).toBe(4);
    const update = calls.find((c) => c.op === "update");
    expect(render(update?.set?.attempt as SQLWrapper).sql).toMatch(/`attempt`\s*\+\s*1/);
  });

  it("records the provider draft id and the completed delivery stamp", async () => {
    await markProviderDraft("doc-1", "prov-7");
    expect(calls.find((c) => c.op === "update")?.set).toMatchObject({
      providerDocumentId: "prov-7",
    });
    calls.length = 0;
    await markCompletedDelivered("doc-1");
    expect(calls.find((c) => c.op === "update")?.set).toHaveProperty("completedDeliveredAt");
  });
});
