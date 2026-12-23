/**
 * Source-level guard for one line in apps/api/src/services/bankConnectionSync.ts.
 *
 * This guards the CALL SITE, not the behaviour. The persistence logic itself is
 * covered by bankConnectionSyncOgm.test.ts, which drives persistOgmMatches
 * directly; nothing here asserts what that function does.
 *
 * Why it exists: the OGM persistence loop was extracted out of runSync so it
 * could be tested without faking the provider, the token decryption, the
 * importer and the three later passes. The cost of that extraction is that
 * deleting `await persistOgmMatches(...)` from runSync would leave every other
 * test green while bank statement rows silently stopped being linked to their
 * payments again, which is the exact bug plan 11.1-05 fixed. A crude text
 * assertion turns that silent regression into a failing suite.
 *
 * Same shape as src/__tests__/formalNoticeDdl.test.ts: read the file as text,
 * drop the comment lines so prose cannot satisfy the checks, then assert.
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// apps/api/src/services/__tests__ -> apps/api/src/services
const syncPath = resolve(here, "../bankConnectionSync.ts");

const raw = readFileSync(syncPath, "utf8");
/** The file without its comment lines, so a comment cannot pass these checks. */
const code = raw
  .split("\n")
  .filter((line) => {
    const t = line.trim();
    return !(t.startsWith("//") || t.startsWith("*") || t.startsWith("/*"));
  })
  .join("\n");

function countOf(re: RegExp): number {
  return code.match(re)?.length ?? 0;
}

describe("bankConnectionSync call site: runSync must persist the OGM outcome", () => {
  it("still declares persistOgmMatches exactly once", () => {
    expect(countOf(/export async function persistOgmMatches\s*\(/g)).toBe(1);
  });

  it("calls it exactly once, awaited, with the connection id and the matcher results", () => {
    const call =
      /await\s+persistOgmMatches\s*\(\s*db\s*,\s*connectionId\s*,\s*matchResult\.results\s*\)/g;
    expect(countOf(call)).toBe(1);
  });

  it("makes that call inside runSync, after the matcher has run", () => {
    const runSyncAt = code.indexOf("async function runSync(");
    const matcherAt = code.indexOf("await processIncomingTransactions(");
    const callAt = code.search(/await\s+persistOgmMatches\s*\(/);

    expect(runSyncAt).toBeGreaterThan(-1);
    expect(matcherAt).toBeGreaterThan(runSyncAt);
    expect(callAt).toBeGreaterThan(matcherAt);
  });

  it("has not grown a second blanket update of bank_statements from the batch aggregate", () => {
    expect(code).not.toMatch(/matchResult\.matched\s*>\s*0\s*\?/);
    expect(code).not.toMatch(/inArray\(\s*bankStatements\.externalTransactionId/);
  });
});

/**
 * Phase 12 Plan 08: the same kind of guard for the billing hook. An expired
 * consent must stop being billed, and the one place that knows a consent just
 * expired is the token refresh catch block. Driving that block from a unit test
 * means faking the provider, the encryption triplet and the database, so this
 * guards the call site instead and says so.
 */
describe("bankConnectionSync call site: an expired consent stops being billed", () => {
  it("calls syncBankTrackingQuantity exactly once, for the connection's owner, with a catch", () => {
    expect(countOf(/syncBankTrackingQuantity\s*\(/g)).toBe(1);
    expect(code).toMatch(
      /await\s+syncBankTrackingQuantity\(conn\.ownerId\)\.catch\(/,
    );
  });

  it("imports it from the one module allowed to write money state", () => {
    expect(code).toMatch(
      /import\s*\{\s*syncBankTrackingQuantity\s*\}\s*from\s*"\.\.\/lib\/billingStripe"/,
    );
  });

  it("makes the call inside the expiry branch, after the expired write and before the throw", () => {
    const expiredWriteAt = code.indexOf('status: "expired"');
    const callAt = code.search(/await\s+syncBankTrackingQuantity\(/);
    const throwAt = code.indexOf("token refresh failed; marked expired");

    expect(expiredWriteAt).toBeGreaterThan(-1);
    expect(callAt).toBeGreaterThan(expiredWriteAt);
    expect(throwAt).toBeGreaterThan(callAt);
  });

  it("does not bill for an id taken from anywhere but the loaded row", () => {
    // The owner has to come off the connection row the caller already proved
    // access to, never off a parameter a request could set.
    expect(code).not.toMatch(/syncBankTrackingQuantity\((?!conn\.ownerId\))/);
  });
});
