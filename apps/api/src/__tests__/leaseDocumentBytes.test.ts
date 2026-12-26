/**
 * The lease document blob helper, tested with a fake executor so no database
 * is involved.
 *
 * Three things are worth holding down here:
 *  - the bytes go over the binary protocol. Drizzle's mysql2 driver always
 *    takes the text path, where a Buffer parameter is hex-expanded to two
 *    characters per byte, so a 4 MB PDF becomes an 8 MB statement. The helper
 *    must call `execute` and never `query`.
 *  - the blob column is picked from a fixed map, never interpolated from the
 *    caller's input, so no caller can steer the statement.
 *  - a read is scoped by lease id as well as document id, so bytes are never
 *    loaded for a document outside the lease the caller was authorised for.
 */

import { describe, it, expect } from "vitest";
import { createHash } from "node:crypto";
import {
  LEASE_DOCUMENT_MAX_BYTES,
  writeLeaseDocumentBytes,
  readLeaseDocumentBytes,
} from "@rentular/db";

interface Call {
  sql: string;
  values: unknown[];
}

/** Records what the helper would send and hands back a canned result. */
function fakeExecutor(result: unknown = [{ affectedRows: 1 }, []]) {
  const calls: Call[] = [];
  return {
    calls,
    executor: {
      execute: async (sql: string, values: unknown[]) => {
        calls.push({ sql, values });
        return result;
      },
      // Present on purpose: if the helper ever reaches for the text protocol
      // this test fails instead of quietly doubling the wire size.
      query: async () => {
        throw new Error("the helper must not use the text protocol");
      },
    },
  };
}

const pdf = Buffer.from("%PDF-1.7\nsmall but well formed\n%%EOF\n", "utf8");
const pdfSha = createHash("sha256").update(pdf).digest("hex");

describe("writeLeaseDocumentBytes", () => {
  it("caps a stored blob at 12,000,000 bytes", () => {
    expect(LEASE_DOCUMENT_MAX_BYTES).toBe(12_000_000);
  });

  it("refuses a value that is not a Buffer", async () => {
    const { executor, calls } = fakeExecutor();
    await expect(
      writeLeaseDocumentBytes(
        {
          documentId: "doc-1",
          column: "completed",
          bytes: "%PDF-1.7" as unknown as Buffer,
        },
        executor,
      ),
    ).rejects.toThrow(/must be a Buffer/);
    expect(calls).toHaveLength(0);
  });

  it("refuses a Buffer that does not start with the PDF magic bytes", async () => {
    const { executor, calls } = fakeExecutor();
    await expect(
      writeLeaseDocumentBytes(
        {
          documentId: "doc-1",
          column: "completed",
          bytes: Buffer.from("PK\u0003\u0004 a zip, not a pdf", "utf8"),
        },
        executor,
      ),
    ).rejects.toThrow(/%PDF-/);
    expect(calls).toHaveLength(0);
  });

  it("refuses a Buffer over the cap, with a message of its own", async () => {
    const { executor, calls } = fakeExecutor();
    const tooBig = Buffer.alloc(LEASE_DOCUMENT_MAX_BYTES + 1);
    tooBig.write("%PDF-1.7", 0, "utf8");
    await expect(
      writeLeaseDocumentBytes(
        { documentId: "doc-1", column: "completed", bytes: tooBig },
        executor,
      ),
    ).rejects.toThrow(/12000000|12,000,000/);
    expect(calls).toHaveLength(0);
  });

  it("gives each refusal its own message", async () => {
    const { executor } = fakeExecutor();
    const messages: string[] = [];
    const tooBig = Buffer.alloc(LEASE_DOCUMENT_MAX_BYTES + 1);
    tooBig.write("%PDF-1.7", 0, "utf8");
    for (const bytes of [
      null as unknown as Buffer,
      Buffer.from("not a pdf", "utf8"),
      tooBig,
    ]) {
      try {
        await writeLeaseDocumentBytes(
          { documentId: "doc-1", column: "completed", bytes },
          executor,
        );
        throw new Error("expected a refusal");
      } catch (error) {
        messages.push((error as Error).message);
      }
    }
    expect(new Set(messages).size).toBe(3);
  });

  it("writes the bytes, the byte length and the digest in one execute call", async () => {
    const { executor, calls } = fakeExecutor();
    const result = await writeLeaseDocumentBytes(
      { documentId: "doc-1", column: "completed", bytes: pdf },
      executor,
    );

    expect(result).toEqual({ bytes: pdf.length, sha256: pdfSha });
    expect(calls).toHaveLength(1);

    const [call] = calls;
    expect(call.sql).toMatch(/UPDATE\s+lease_documents/i);
    expect(call.sql).toMatch(/completed_pdf\s*=\s*\?/);
    expect(call.sql).toMatch(/completed_pdf_bytes\s*=\s*\?/);
    expect(call.sql).toMatch(/completed_pdf_sha256\s*=\s*\?/);
    expect(call.sql).toMatch(/WHERE\s+id\s*=\s*\?/i);

    // The Buffer travels as a bound parameter, never inside the statement.
    expect(call.values).toEqual([pdf, pdf.length, pdfSha, "doc-1"]);
    expect(call.values[0]).toBe(pdf);
    expect(call.sql).not.toContain("%PDF-");
  });

  it("writes the source column and its digest and leaves the completed columns alone", async () => {
    const { executor, calls } = fakeExecutor();
    const result = await writeLeaseDocumentBytes(
      { documentId: "doc-2", column: "source", bytes: pdf },
      executor,
    );

    expect(result).toEqual({ bytes: pdf.length, sha256: pdfSha });
    expect(calls).toHaveLength(1);
    const [call] = calls;
    expect(call.sql).toMatch(/source_pdf\s*=\s*\?/);
    expect(call.sql).toMatch(/source_pdf_sha256\s*=\s*\?/);
    expect(call.sql).not.toMatch(/completed_pdf/);
    expect(call.values).toEqual([pdf, pdfSha, "doc-2"]);
  });

  it("refuses a column the fixed map does not name", async () => {
    const { executor, calls } = fakeExecutor();
    await expect(
      writeLeaseDocumentBytes(
        {
          documentId: "doc-1",
          column: "completed_pdf = x, owner_id" as never,
          bytes: pdf,
        },
        executor,
      ),
    ).rejects.toThrow(/column/i);
    expect(calls).toHaveLength(0);
  });

  it("refuses a write that matched no row", async () => {
    const { executor } = fakeExecutor([{ affectedRows: 0 }, []]);
    await expect(
      writeLeaseDocumentBytes(
        { documentId: "missing", column: "completed", bytes: pdf },
        executor,
      ),
    ).rejects.toThrow(/missing/);
  });
});

describe("readLeaseDocumentBytes", () => {
  it("scopes the read by lease id as well as document id", async () => {
    const { executor, calls } = fakeExecutor([[{ completed_pdf: pdf }], []]);
    const bytes = await readLeaseDocumentBytes(
      { documentId: "doc-1", leaseId: "lease-1", column: "completed" },
      executor,
    );

    expect(bytes).toEqual(pdf);
    expect(calls).toHaveLength(1);
    expect(calls[0].sql).toMatch(/SELECT\s+completed_pdf/i);
    expect(calls[0].sql).toMatch(/WHERE\s+id\s*=\s*\?\s+AND\s+lease_id\s*=\s*\?/i);
    expect(calls[0].values).toEqual(["doc-1", "lease-1"]);
  });

  it("returns null when no row matches the id and lease id pair", async () => {
    const { executor } = fakeExecutor([[], []]);
    await expect(
      readLeaseDocumentBytes(
        { documentId: "doc-1", leaseId: "someone-elses-lease", column: "completed" },
        executor,
      ),
    ).resolves.toBeNull();
  });

  it("returns null when the row exists but the column is empty", async () => {
    const { executor } = fakeExecutor([[{ source_pdf: null }], []]);
    await expect(
      readLeaseDocumentBytes(
        { documentId: "doc-1", leaseId: "lease-1", column: "source" },
        executor,
      ),
    ).resolves.toBeNull();
  });
});
