/**
 * Guard for the hand-written Digital Asset Links statement in
 * apps/web/public/.well-known/assetlinks.json.
 *
 * The file is a public statement Android fetches over https to decide whether
 * the installed app may own the canonical origin's links. Three things are easy
 * to get wrong by hand and silently disable verification for every device:
 *  - a lowercase fingerprint. Android's own troubleshooting guidance says the
 *    signature has to be upper case, and a lowercase one simply never matches.
 *  - a malformed fingerprint. It is 32 hex byte pairs joined by colons, 95
 *    characters, nothing else.
 *  - a host name smuggled into the statement. The statement is about a package;
 *    the domain it applies to comes from where the file is served, so a host
 *    name in here is always a misunderstanding.
 *
 * The fingerprint list is deliberately empty until the operator supplies the
 * real values from the keystores (debug, upload, Play app signing). An empty
 * list is valid JSON and valid Digital Asset Links: it verifies nothing, which
 * is the honest state while no fingerprint is known. These assertions hold for
 * the empty list and keep holding once the real ones land.
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// apps/api/src/__tests__ -> repo root -> apps/web/public/.well-known
const statementPath = resolve(here, "../../../../apps/web/public/.well-known/assetlinks.json");

const raw = readFileSync(statementPath, "utf8");

/** One statement object as Android reads it. */
type Statement = {
  relation: string[];
  target: {
    namespace: string;
    package_name: string;
    sha256_cert_fingerprints: string[];
  };
};

const statements = JSON.parse(raw) as Statement[];

/** 32 uppercase hex byte pairs joined by colons: exactly 95 characters. */
const FINGERPRINT = /^[0-9A-F]{2}(:[0-9A-F]{2}){31}$/;

describe("assetlinks", () => {
  it("is a JSON array holding exactly one statement", () => {
    expect(Array.isArray(statements)).toBe(true);
    expect(statements).toHaveLength(1);
  });

  it("grants only the handle_all_urls relation", () => {
    expect(statements[0].relation).toEqual(["delegate_permission/common.handle_all_urls"]);
  });

  it("targets the android_app namespace and the com.rentular.app package", () => {
    expect(statements[0].target.namespace).toBe("android_app");
    expect(statements[0].target.package_name).toBe("com.rentular.app");
  });

  it("carries at most three fingerprints (debug, upload, Play app signing)", () => {
    const fingerprints = statements[0].target.sha256_cert_fingerprints;
    expect(Array.isArray(fingerprints)).toBe(true);
    expect(fingerprints.length).toBeLessThanOrEqual(3);
  });

  it("writes every fingerprint as 32 uppercase hex byte pairs", () => {
    for (const fingerprint of statements[0].target.sha256_cert_fingerprints) {
      expect(fingerprint).toMatch(FINGERPRINT);
      expect(fingerprint).toHaveLength(95);
      // Spelled out separately from the pattern: Android rejects lower case.
      expect(fingerprint).toBe(fingerprint.toUpperCase());
    }
  });

  it("lists no fingerprint twice", () => {
    const fingerprints = statements[0].target.sha256_cert_fingerprints;
    expect(new Set(fingerprints).size).toBe(fingerprints.length);
  });

  it("names no host, because the domain comes from where the file is served", () => {
    expect(raw).not.toContain("rentular.com");
    expect(raw).not.toContain("http");
  });
});
