/**
 * The signing surface of a lease: read the state, send the rental agreement,
 * send the key receipt, send a stored document again, withdraw or discard one,
 * and download the signed PDF.
 *
 * ## The gate
 *
 * Every route begins with `authoriseLease`, which runs the chain
 * `routes/leases.ts` already uses: authenticated, the lease exists, the caller
 * has a role on its property, and that role is enough for what is being asked.
 * A lease that does not exist and a lease on someone else's property give the
 * identical 404, so the id space is not enumerable. Nothing reads a document
 * row, and certainly not a blob column, before that chain has passed: the
 * refusal tests assert zero calls on the store, which is the property commit
 * `431f8c2` added to the bank account routes after an IDOR shipped here.
 *
 * Every route that changes anything asks for `write`, which is `manager` or
 * above, and the download does too: the completed lease carries national
 * register numbers. Only the state route asks for `read`, which an accountant
 * fails because the leases domain is closed to that role.
 *
 * `canSend` in the state response exists because the lease page has no role
 * information of its own; it hides buttons and is never the control. The
 * server-side gate is what actually protects these routes.
 *
 * ## The document look-up
 *
 * Documents are only ever loaded with `loadDocumentForLease(leaseId, id)`,
 * which carries the lease id in the WHERE clause next to the document id.
 * There is no other document query in this file, so no route can be reached
 * with a document id belonging to another landlord's lease.
 */

import { Hono, type Context } from "hono";
import { bodyLimit } from "hono/body-limit";
import type { ContentfulStatusCode } from "hono/utils/http-status";
import { zValidator } from "@hono/zod-validator";
import { eq } from "drizzle-orm";
import { z } from "zod";
import { getDb, leases, readLeaseDocumentBytes } from "@rentular/db";
import type { PropertyManagerRole } from "@rentular/shared";
import { safeErrorMessage } from "../lib/holosign";
import type { SigningErrorCode } from "../lib/holosignErrors";
import { getConnectionStatus } from "../lib/holosignConnections";
import {
  MULTIPART_MAX,
  appendSignaturePage,
  inspectUploadedPdf,
} from "../lib/holosignUpload";
import { renderSignaturePagePdf } from "../lib/pdfLetter";
import {
  listLatestDocuments,
  loadDocumentForLease,
  toDocumentView,
  type LeaseDocumentKind,
  type LeaseDocumentRow,
} from "../lib/leaseDocuments";
import {
  canAccessDomain,
  getUserPropertyRole,
  hasMinimumRole,
} from "../lib/propertyAccess";
import { getScheduleTimezone, todayInZone } from "../lib/timezone";
import {
  CLAUSE_IDS,
  listClauses,
  type ClauseId,
} from "../services/leaseClauses";
import {
  assembleGeneratedDocument,
  documentName,
} from "../services/leaseDocument";
import {
  buildRecipients,
  loadLeaseDocumentContext,
  type LeaseDocumentContext,
} from "../services/leaseDocumentData";
import type {
  KeyReceiptParams,
  LeaseDocumentParams,
} from "../services/leaseDocumentTypes";
import {
  applyParticulars,
  listParticulars,
} from "../services/leaseParticulars";
import { buildSignaturePageContent } from "../services/signaturePageText";
import {
  createAndSend,
  resendDocument,
  withdrawDocument,
  type SendOutcome,
} from "../services/holosignSend";

export const leaseSigningRouter = new Hono();

/** The lease columns the gate reads. Nothing else is needed to authorise. */
const LEASE_GATE_COLUMNS = {
  id: leases.id,
  ownerId: leases.ownerId,
  propertyId: leases.propertyId,
} as const;

export interface AuthorisedLease {
  lease: { id: string; ownerId: string; propertyId: string };
  role: PropertyManagerRole;
}

/**
 * The four gates, in order: a user, a lease, a role on its property, and a
 * role high enough. The role comes back with the lease so the state route can
 * compute `canSend` without a second look-up.
 */
export async function authoriseLease(
  c: Context,
  leaseId: string,
  need: "read" | "write",
): Promise<Response | AuthorisedLease> {
  const userId = c.get("userId") as string | null;
  if (!userId) return c.json({ error: "Authentication required" }, 401);

  const rows = await getDb()
    .select(LEASE_GATE_COLUMNS)
    .from(leases)
    .where(eq(leases.id, leaseId))
    .limit(1);
  const lease = (
    rows as Array<{ id: string; ownerId: string; propertyId: string }>
  )[0];
  // The same answer as a lease on a property the caller has no role on, below.
  if (!lease) return c.json({ error: "Not found" }, 404);

  const role = await getUserPropertyRole(userId, lease.propertyId);
  if (!role) return c.json({ error: "Not found" }, 404);

  if (need === "read" && !canAccessDomain(role, "leases")) {
    return c.json({ error: "Insufficient permissions" }, 403);
  }
  if (need === "write" && !hasMinimumRole(role, "manager")) {
    return c.json({ error: "Insufficient permissions" }, 403);
  }

  return { lease, role };
}

function isResponse(value: Response | AuthorisedLease): value is Response {
  return value instanceof Response;
}

/** The status a stored outcome code answers with. */
const HTTP_FOR_CODE: Partial<Record<SigningErrorCode, ContentfulStatusCode>> = {
  QUOTA_EXCEEDED: 402,
  RATE_LIMITED: 429,
  // 409 and never 403: on these routes a 403 means the caller's role is too
  // low, and a provider refusal on the landlord's own key is not that.
  RECONNECT_REQUIRED: 409,
  NOT_CONNECTED: 409,
  INVALID_STATE: 409,
  IDEMPOTENCY_IN_PROGRESS: 409,
  DOCUMENT_IN_FLIGHT: 409,
  PROVIDER_DOCUMENT_GONE: 409,
  SEND_FORBIDDEN: 409,
  FILE_TOO_LARGE: 413,
  // The three an upload can add. A refused file is the caller's to fix, so
  // they are 400s, except the one about size, which is the 413 it was before.
  INVALID_UPLOAD: 400,
  ENCRYPTED_PDF: 400,
  FILE_TOO_LARGE_AFTER_SIGNATURE_PAGE: 413,
  INTERNAL_ERROR: 502,
  failed: 502,
};

function statusFor(code: string): ContentfulStatusCode {
  return HTTP_FOR_CODE[code as SigningErrorCode] ?? 400;
}

/** One sentence for a developer; the browser reads `code` and shows its own. */
const OUTCOME_MESSAGE = "The signing request did not go through";

/** The answer to a send, resend, withdraw or discard. */
function respondToOutcome(
  c: Context,
  outcome: SendOutcome,
  now: Date,
): Response {
  if (outcome.ok) {
    return c.json({
      data: { document: toDocumentView(outcome.document, now) },
    });
  }
  return c.json(
    {
      error: OUTCOME_MESSAGE,
      code: outcome.code,
      ...(outcome.retryAfterMinutes === undefined ||
      outcome.retryAfterMinutes === null
        ? {}
        : { retryAfterMinutes: outcome.retryAfterMinutes }),
      ...(outcome.document
        ? { document: toDocumentView(outcome.document, now) }
        : {}),
    },
    statusFor(outcome.code),
  );
}

/**
 * A refused upload, under the code the upload library decided on.
 *
 * Deliberately the same envelope as every other refusal on this router, so the
 * browser reads `code` here exactly as it does for a send failure, and nothing
 * out of the landlord's file reaches the response.
 */
function respondToUploadRefusal(c: Context, code: SigningErrorCode): Response {
  return c.json({ error: OUTCOME_MESSAGE, code }, statusFor(code));
}

/** The one printable line that names the property, for the document name. */
function propertyLabelOf(ctx: LeaseDocumentContext): string {
  return ctx.premises.addressLines
    .map((line) => line.trim())
    .filter((line) => line !== "")
    .join(", ");
}

/**
 * The Walloon and Brussels regions hand the tenant a statutory annex with a
 * residential or student lease. Flanders does not, and no region does for a
 * commercial lease.
 */
function annexRequiredFor(ctx: LeaseDocumentContext): boolean {
  if (ctx.region !== "wallonia" && ctx.region !== "brussels") return false;
  return ctx.leaseType !== "commercial";
}

/** The builder parameters for this lease, before the landlord's answers. */
function paramsFrom(
  ctx: LeaseDocumentContext,
  clauseIds: ClauseId[],
  documentDate: string,
): LeaseDocumentParams {
  return {
    region: ctx.region,
    leaseType: ctx.leaseType,
    language: ctx.language,
    landlord: ctx.landlord,
    tenants: ctx.tenants,
    premises: ctx.premises,
    money: ctx.money,
    signingDate: ctx.signingDate,
    startDate: ctx.startDate,
    endDate: ctx.endDate,
    documentDate,
    selectedClauseIds: clauseIds,
    clauseInputs: {},
  };
}

/** A build refusal, with whatever the builder named alongside its code. */
function respondToBuildRefusal(
  c: Context,
  refusal: {
    code: string;
    missing?: string[];
    capMonths?: number;
    clauseIds?: string[];
  },
): Response {
  return c.json(
    {
      error: OUTCOME_MESSAGE,
      code: refusal.code,
      ...(refusal.missing ? { missing: refusal.missing } : {}),
      ...(refusal.capMonths === undefined
        ? {}
        : { capMonths: refusal.capMonths }),
      ...(refusal.clauseIds ? { clauseIds: refusal.clauseIds } : {}),
    },
    statusFor(refusal.code),
  );
}

// ---------------------------------------------------------------------------
// Schemas. Every string is bounded, and the bounds are the column widths.
// ---------------------------------------------------------------------------

const agreementSchema = z.object({
  clauseIds: z.array(z.enum(CLAUSE_IDS)).max(CLAUSE_IDS.length),
  // Bounded on both sides: mass assignment through a free-form record is what
  // `applyParticulars` refuses by key, and this is the size guard in front of it.
  particulars: z
    .record(z.string().max(500))
    .refine((value) => Object.keys(value).length <= 40, {
      message: "At most 40 particulars",
    }),
});

const keyReceiptSchema = z.object({
  direction: z.enum(["in", "out"]),
  handoverDate: z.string().regex(/^\d{4}-\d{2}-\d{2}$/),
  keys: z
    .array(
      z.object({
        description: z.string().min(1).max(120),
        count: z.number().int().min(1).max(99),
      }),
    )
    .min(1)
    .max(30),
  meters: z
    .array(
      z.object({
        name: z.string().min(1).max(120),
        index: z.string().min(1).max(60),
      }),
    )
    .max(20),
  lockChange: z.enum(["none", "landlord", "tenant"]),
});

// ---------------------------------------------------------------------------
// Routes
// ---------------------------------------------------------------------------

/** Everything the signing card needs, in one read. */
leaseSigningRouter.get("/:id/signing", async (c) => {
  const leaseId = c.req.param("id");
  const authorised = await authoriseLease(c, leaseId, "read");
  if (isResponse(authorised)) return authorised;

  try {
    const ctx = await loadLeaseDocumentContext(leaseId);
    if (!ctx) return c.json({ error: "Not found" }, 404);

    const [connection, latest] = await Promise.all([
      getConnectionStatus(authorised.lease.ownerId),
      listLatestDocuments(leaseId),
    ]);
    const now = new Date();

    return c.json({
      data: {
        connectionState: connection.state,
        region: ctx.region,
        leaseType: ctx.leaseType,
        language: ctx.language,
        recipients: buildRecipients(ctx),
        documents: {
          agreement: toDocumentView(latest.agreement, now),
          keyReceipt: toDocumentView(latest.keyReceipt, now),
        },
        clauses: listClauses({
          region: ctx.region,
          leaseType: ctx.leaseType,
          signingDate: ctx.signingDate,
        }),
        particulars: listParticulars({
          region: ctx.region,
          leaseType: ctx.leaseType,
          landlord: ctx.landlord,
          tenants: ctx.tenants,
          premises: ctx.premises,
          money: ctx.money,
          selectedClauseIds: [],
          clauseInputs: {},
        }),
        annexRequired: annexRequiredFor(ctx),
        canSend: hasMinimumRole(authorised.role, "manager"),
      },
    });
  } catch (err) {
    console.error("[Holosign] signing state failed:", safeErrorMessage(err));
    return c.json(
      { error: "Could not read the signing state", code: "failed" },
      500,
    );
  }
});

/** Write and send the rental agreement. */
leaseSigningRouter.post(
  "/:id/signing/agreement",
  zValidator("json", agreementSchema),
  async (c) => {
    const leaseId = c.req.param("id");
    const authorised = await authoriseLease(c, leaseId, "write");
    if (isResponse(authorised)) return authorised;

    const { clauseIds, particulars } = c.req.valid("json");

    try {
      const ctx = await loadLeaseDocumentContext(leaseId);
      if (!ctx) return c.json({ error: "Not found" }, 404);

      const documentDate = todayInZone(getScheduleTimezone());
      const params = applyParticulars(
        paramsFrom(ctx, clauseIds as ClauseId[], documentDate),
        particulars,
      );

      const built = await assembleGeneratedDocument({
        kind: "agreement",
        params,
        propertyLabel: propertyLabelOf(ctx),
      });
      if (!built.ok) return respondToBuildRefusal(c, built);

      const outcome = await createAndSend({
        ctx,
        kind: "agreement",
        source: "generated",
        // propertyLabel is stored flat, not only inside particulars.premises,
        // because the reconciler names the property in the completion email
        // from the row's inputs alone and never reaches for the lease.
        inputs: {
          clauseIds,
          particulars,
          printedClauseIds: built.printedClauseIds,
          propertyLabel: propertyLabelOf(ctx),
        },
        name: built.name,
        pdf: built.pdf,
        anchors: built.anchors,
        pageCount: built.pageCount,
      });
      return respondToOutcome(c, outcome, new Date());
    } catch (err) {
      console.error("[Holosign] agreement send failed:", safeErrorMessage(err));
      return c.json(
        { error: "Could not send the agreement", code: "failed" },
        500,
      );
    }
  },
);

/**
 * Send the landlord's own agreement, with a Rentular signature page behind it.
 *
 * No clause toggle, no particular and no deposit cap applies here. The
 * landlord wrote that text and owns it; Rentular adds one page so there is
 * somewhere to sign, and says on that page that the pages above it were
 * supplied by the parties.
 *
 * The order of the middleware and the first two statements is the security
 * property of this route, and it is asserted in the tests rather than trusted:
 *
 * 1. `bodyLimit` answers 413 on the Content-Length, before a byte is read.
 * 2. `authoriseLease` runs before `formData()`, so a caller with no role on
 *    the property never gets the API to parse a file for them, and learns
 *    nothing from the timing either.
 * 3. `inspectUploadedPdf` decides on the size and the magic bytes before the
 *    parser sees anything.
 *
 * The part's declared content type is not consulted anywhere: a browser sends
 * whatever the operating system guessed from the extension.
 */
leaseSigningRouter.post(
  "/:id/signing/agreement/upload",
  bodyLimit({
    maxSize: MULTIPART_MAX,
    onError: (c) =>
      c.json({ error: OUTCOME_MESSAGE, code: "FILE_TOO_LARGE" }, 413),
  }),
  async (c) => {
    const leaseId = c.req.param("id");
    const authorised = await authoriseLease(c, leaseId, "write");
    if (isResponse(authorised)) return authorised;

    let form: FormData;
    try {
      form = await c.req.formData();
    } catch {
      // A malformed envelope. The parser error says nothing a landlord can use.
      return respondToUploadRefusal(c, "INVALID_UPLOAD");
    }

    const part = form.get("file");
    if (!(part instanceof File)) {
      return respondToUploadRefusal(c, "INVALID_UPLOAD");
    }

    const bytes = Buffer.from(await part.arrayBuffer());
    const inspected = await inspectUploadedPdf(bytes);
    if (!inspected.ok) return respondToUploadRefusal(c, inspected.code);

    try {
      const ctx = await loadLeaseDocumentContext(leaseId);
      if (!ctx) return c.json({ error: "Not found" }, 404);

      const propertyLabel = propertyLabelOf(ctx);
      // Generated from the lease, in the document's own language. Whatever the
      // browser called the file is dropped with the rest of the part headers:
      // it would reach a Content-Disposition at the provider (T-14-97).
      const name = documentName("agreement", ctx.language, propertyLabel);

      const page = await renderSignaturePagePdf(
        buildSignaturePageContent({
          language: ctx.language,
          documentName: name,
          signers: buildRecipients(ctx).map((recipient) => ({
            signerKey: recipient.signerKey,
            role: recipient.role,
            name: recipient.name,
          })),
          uploadedPageCount: inspected.pageCount,
        }),
        // Drawn at the upload's own last page, so the page a tenant signs is
        // not an A4 sheet stapled onto a document of another size.
        { size: inspected.lastPageSize },
      );

      const merged = await appendSignaturePage({
        uploaded: bytes,
        signaturePage: page.bytes,
        anchors: page.anchors,
      });
      if (!merged.ok) return respondToUploadRefusal(c, merged.code);

      const outcome = await createAndSend({
        ctx,
        kind: "agreement",
        source: "uploaded",
        // propertyLabel is stored flat, like both generated paths, because the
        // reconciler names the property from the row's inputs alone.
        inputs: {
          uploaded: true,
          uploadedPageCount: inspected.pageCount,
          propertyLabel,
        },
        name,
        pdf: merged.pdf,
        // The anchors and the count both come out of the merge, so the bounds
        // check in front of the send runs against the bytes being sent.
        anchors: merged.anchors,
        pageCount: merged.pageCount,
      });
      return respondToOutcome(c, outcome, new Date());
    } catch (err) {
      console.error(
        "[Holosign] agreement upload failed:",
        safeErrorMessage(err),
      );
      return c.json(
        { error: "Could not send the agreement", code: "failed" },
        500,
      );
    }
  },
);

/**
 * Write and send the key receipt. Independent of the agreement: the keys can
 * change hands before the lease is signed, and the lease can be signed without
 * a receipt ever being drawn up.
 */
leaseSigningRouter.post(
  "/:id/signing/key-receipt",
  zValidator("json", keyReceiptSchema),
  async (c) => {
    const leaseId = c.req.param("id");
    const authorised = await authoriseLease(c, leaseId, "write");
    if (isResponse(authorised)) return authorised;

    const inputs = c.req.valid("json");

    try {
      const ctx = await loadLeaseDocumentContext(leaseId);
      if (!ctx) return c.json({ error: "Not found" }, 404);

      const params: KeyReceiptParams = {
        region: ctx.region,
        language: ctx.language,
        landlord: ctx.landlord,
        tenants: ctx.tenants,
        premisesAddressLines: ctx.premises.addressLines,
        direction: inputs.direction,
        handoverDate: inputs.handoverDate,
        keys: inputs.keys,
        meters: inputs.meters,
        lockChange: inputs.lockChange,
        documentDate: todayInZone(getScheduleTimezone()),
      };

      const built = await assembleGeneratedDocument({
        kind: "key_receipt",
        params,
        propertyLabel: propertyLabelOf(ctx),
      });
      if (!built.ok) return respondToBuildRefusal(c, built);

      const outcome = await createAndSend({
        ctx,
        kind: "key_receipt",
        source: "generated",
        // The receipt answers live on the document row and nowhere else: no
        // lease column holds a key list or a meter reading. propertyLabel rides
        // along so the reconciler can name the property from the row alone.
        inputs: { ...inputs, propertyLabel: propertyLabelOf(ctx) },
        name: built.name,
        pdf: built.pdf,
        anchors: built.anchors,
        pageCount: built.pageCount,
      });
      return respondToOutcome(c, outcome, new Date());
    } catch (err) {
      console.error(
        "[Holosign] key receipt send failed:",
        safeErrorMessage(err),
      );
      return c.json(
        { error: "Could not send the key receipt", code: "failed" },
        500,
      );
    }
  },
);

/** Send a stored draft or a failed send again, unchanged. */
leaseSigningRouter.post("/:id/signing/:documentId/send", async (c) => {
  const leaseId = c.req.param("id");
  const authorised = await authoriseLease(c, leaseId, "write");
  if (isResponse(authorised)) return authorised;

  try {
    const row = await loadDocumentForLease(leaseId, c.req.param("documentId"));
    if (!row) return c.json({ error: "Not found" }, 404);
    return respondToOutcome(c, await resendDocument(row), new Date());
  } catch (err) {
    console.error("[Holosign] resend failed:", safeErrorMessage(err));
    return c.json(
      { error: "Could not send the document", code: "failed" },
      500,
    );
  }
});

/** Withdraw a document that went out, or discard a stored draft. */
leaseSigningRouter.post("/:id/signing/:documentId/withdraw", async (c) => {
  const leaseId = c.req.param("id");
  const authorised = await authoriseLease(c, leaseId, "write");
  if (isResponse(authorised)) return authorised;

  try {
    const row = await loadDocumentForLease(leaseId, c.req.param("documentId"));
    if (!row) return c.json({ error: "Not found" }, 404);
    return respondToOutcome(c, await withdrawDocument(row), new Date());
  } catch (err) {
    console.error("[Holosign] withdraw failed:", safeErrorMessage(err));
    return c.json(
      { error: "Could not withdraw the document", code: "failed" },
      500,
    );
  }
});

/** A fixed ASCII file name per kind. No landlord or tenant text in a header. */
const PDF_FILE_NAME: Record<LeaseDocumentKind, string> = {
  agreement: "rental-agreement.pdf",
  key_receipt: "key-receipt.pdf",
};

/** The completed PDF has bytes only when the row says so. */
function hasCompletedBytes(row: LeaseDocumentRow): boolean {
  return row.status === "completed" && (row.completedPdfBytes ?? 0) > 0;
}

/**
 * The signed document, out of Rentular's own storage. Never a redirect and
 * never a provider URL: the tenant data in it leaves through this process or
 * not at all.
 */
leaseSigningRouter.get("/:id/signing/:documentId/pdf", async (c) => {
  const leaseId = c.req.param("id");
  const authorised = await authoriseLease(c, leaseId, "write");
  if (isResponse(authorised)) return authorised;

  try {
    const row = await loadDocumentForLease(leaseId, c.req.param("documentId"));
    // One answer for a document that is not there, belongs to another lease,
    // is not finished, or has no stored bytes.
    if (!row || !hasCompletedBytes(row))
      return c.json({ error: "Not found" }, 404);

    const bytes = await readLeaseDocumentBytes({
      documentId: row.id,
      leaseId,
      column: "completed",
    });
    if (!bytes) return c.json({ error: "Not found" }, 404);

    return c.body(new Uint8Array(bytes), 200, {
      "Content-Type": "application/pdf",
      "Content-Disposition": `attachment; filename="${PDF_FILE_NAME[row.kind]}"`,
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    });
  } catch (err) {
    console.error("[Holosign] pdf stream failed:", safeErrorMessage(err));
    return c.json(
      { error: "Could not read the document", code: "failed" },
      500,
    );
  }
});
