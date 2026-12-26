import { createHash } from "node:crypto";
import { getPool } from "./connection";

/**
 * Reading and writing the two LONGBLOB columns of `lease_documents`.
 *
 * The bytes go over the binary protocol through `pool.execute()` rather than
 * through drizzle. Drizzle's mysql2 driver always takes the text path, where a
 * Buffer parameter is hex-expanded to two characters per byte, so a 4 MB PDF
 * would travel as an 8 MB statement and need a `max_allowed_packet` of about
 * 8.1 MB instead of 4. `execute` prepares the statement and writes one length
 * prefix plus one copy of the bytes.
 *
 * Bytes never travel through a BullMQ payload: a Buffer serialises to
 * {"type":"Buffer","data":[...]} and comes back as a plain object, so a worker
 * fetches and writes the bytes inside the job and only identifiers go through
 * the queue.
 */

/**
 * The largest blob this helper will store. The operator is told to check that
 * `max_allowed_packet` on the server clears 16777216, which leaves room for
 * this cap plus the rest of the statement.
 */
export const LEASE_DOCUMENT_MAX_BYTES = 12_000_000;

/** Which of the two blob columns of `lease_documents` is meant. */
export type LeaseDocumentBlobColumn = "completed" | "source";

/**
 * The real column names, in a fixed map. Nothing here is ever built from
 * caller input, so no caller can steer the statement.
 */
const BLOB_COLUMNS: Record<
  LeaseDocumentBlobColumn,
  { bytes: string; byteLength: string | null; sha256: string }
> = {
  completed: {
    bytes: "completed_pdf",
    byteLength: "completed_pdf_bytes",
    sha256: "completed_pdf_sha256",
  },
  source: {
    bytes: "source_pdf",
    byteLength: null,
    sha256: "source_pdf_sha256",
  },
};

/** The slice of mysql2's pool this module uses, so a test needs no database. */
export interface BlobExecutor {
  execute: (sql: string, values: unknown[]) => Promise<unknown>;
}

function columnsFor(column: LeaseDocumentBlobColumn) {
  const columns = Object.prototype.hasOwnProperty.call(BLOB_COLUMNS, column)
    ? BLOB_COLUMNS[column]
    : undefined;
  if (!columns) {
    throw new Error(
      `Unknown lease document blob column; expected "completed" or "source".`,
    );
  }
  return columns;
}

/**
 * Store a PDF in one of the two blob columns, together with its byte length
 * (where the column exists) and its sha256 hex digest, in a single statement,
 * so the three can never disagree.
 */
export async function writeLeaseDocumentBytes(
  params: {
    documentId: string;
    column: LeaseDocumentBlobColumn;
    bytes: Buffer;
  },
  executor: BlobExecutor = getPool() as unknown as BlobExecutor,
): Promise<{ bytes: number; sha256: string }> {
  const { documentId, column, bytes } = params;

  if (!Buffer.isBuffer(bytes)) {
    throw new Error("Lease document bytes must be a Buffer.");
  }
  if (!bytes.subarray(0, 5).equals(Buffer.from("%PDF-", "ascii"))) {
    throw new Error("Lease document bytes must start with %PDF-.");
  }
  if (bytes.length > LEASE_DOCUMENT_MAX_BYTES) {
    throw new Error(
      `Lease document of ${bytes.length} bytes is over the ${LEASE_DOCUMENT_MAX_BYTES} byte cap.`,
    );
  }

  const columns = columnsFor(column);
  const sha256 = createHash("sha256").update(bytes).digest("hex");

  const assignments = [`${columns.bytes} = ?`];
  const values: unknown[] = [bytes];
  if (columns.byteLength) {
    assignments.push(`${columns.byteLength} = ?`);
    values.push(bytes.length);
  }
  assignments.push(`${columns.sha256} = ?`);
  values.push(sha256);
  values.push(documentId);

  const result = await executor.execute(
    `UPDATE lease_documents SET ${assignments.join(", ")} WHERE id = ?`,
    values,
  );

  // mysql2 returns [header, fields]. A write that matched no row means the
  // document was deleted underneath us, which must not look like a success.
  const header = Array.isArray(result) ? result[0] : undefined;
  if (
    header &&
    typeof header === "object" &&
    typeof (header as { affectedRows?: unknown }).affectedRows === "number" &&
    (header as { affectedRows: number }).affectedRows === 0
  ) {
    throw new Error(`Lease document ${documentId} is missing; nothing was written.`);
  }

  return { bytes: bytes.length, sha256 };
}

/**
 * Read a stored PDF back. The lease id is part of the WHERE clause, so bytes
 * are never loaded for a document outside the lease the caller was authorised
 * for, and a mismatched pair is indistinguishable from an absent row.
 */
export async function readLeaseDocumentBytes(
  params: {
    documentId: string;
    leaseId: string;
    column: LeaseDocumentBlobColumn;
  },
  executor: BlobExecutor = getPool() as unknown as BlobExecutor,
): Promise<Buffer | null> {
  const { documentId, leaseId, column } = params;
  const columns = columnsFor(column);

  const result = await executor.execute(
    `SELECT ${columns.bytes} FROM lease_documents WHERE id = ? AND lease_id = ? LIMIT 1`,
    [documentId, leaseId],
  );

  const rows = Array.isArray(result) ? result[0] : undefined;
  if (!Array.isArray(rows) || rows.length === 0) return null;

  const value = (rows[0] as Record<string, unknown>)[columns.bytes];
  return Buffer.isBuffer(value) ? value : null;
}
