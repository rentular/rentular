/**
 * Guard for how the signing feature is mounted in apps/api/src/index.ts.
 *
 * The mount is where auth and CSRF coverage are decided, and none of it shows
 * up in a route-level test: a handler that checks the session still answers an
 * unauthenticated caller if its prefix was left out of protectedPrefixes, and a
 * webhook still 403s on every delivery if its path ever falls inside the CSRF
 * check. Neither mistake is visible from inside the router.
 *
 * index.ts is read as text rather than imported, because importing it calls
 * serve() and starts every queue worker in the process.
 *
 * Comment lines are stripped before any check, so the prose in index.ts (which
 * names these very paths) cannot satisfy an assertion on its own.
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { Hono } from "hono";
import { shouldSkipCsrf } from "../lib/csrfPolicy";

const here = dirname(fileURLToPath(import.meta.url));
// apps/api/src/__tests__ -> apps/api/src
const indexPath = resolve(here, "../index.ts");

/** index.ts without its comment lines. */
const source = readFileSync(indexPath, "utf8")
  .split("\n")
  .filter((line) => {
    const t = line.trim();
    return !t.startsWith("//") && !t.startsWith("*") && !t.startsWith("/*");
  })
  .join("\n");

/** The text between `const protectedPrefixes = [` and its closing bracket. */
function protectedPrefixesLiteral(): string {
  const match = /const protectedPrefixes = \[([\s\S]*?)\]/.exec(source);
  if (!match) throw new Error("no protectedPrefixes array literal in index.ts");
  return match[1]!;
}

/**
 * What shouldSkipCsrf answers for a real request to `path`. A genuine Hono
 * Context, not a stub: the policy reads c.req.path and the Authorization
 * header, and a stub would let a change to either go unnoticed.
 */
async function skipsCsrf(path: string): Promise<boolean> {
  let answer: boolean | null = null;
  const app = new Hono();
  app.use("*", async (c, next) => {
    answer = shouldSkipCsrf(c);
    await next();
  });
  app.all("*", (c) => c.json({ ok: true }));
  await app.request(`http://localhost${path}`, { method: "POST" });
  if (answer === null) throw new Error(`middleware never ran for ${path}`);
  return answer;
}

describe("holosign wiring in index.ts", () => {
  it("imports the three routers and the two schedule setups", () => {
    expect(source).toContain('import { holosignRouter } from "./routes/holosign";');
    expect(source).toContain('import { leaseSigningRouter } from "./routes/leaseSigning";');
    expect(source).toContain('import { holosignWebhookRouter } from "./routes/holosignWebhook";');
    expect(source).toContain(
      'import { setupHolosignConnectPollSchedule } from "./jobs/holosignConnectPollWorker";'
    );
    expect(source).toContain(
      'import { setupHolosignReconcileSchedule } from "./jobs/holosignReconcileWorker";'
    );
  });

  it("mounts all three routers", () => {
    expect(source).toContain('app.route("/holosign", holosignRouter);');
    expect(source).toContain('app.route("/leases", leaseSigningRouter);');
    expect(source).toContain('app.route("/webhooks/holosign", holosignWebhookRouter);');
  });

  it("puts /holosign behind the session guard, and not /webhooks (T-14-100)", () => {
    const prefixes = protectedPrefixesLiteral();
    expect(prefixes).toContain('"/holosign"');
    // The lease signing routes ride on the /leases prefix that is already here.
    expect(prefixes).toContain('"/leases"');
    // A session guard on /webhooks would reject every provider delivery.
    expect(prefixes).not.toContain('"/webhooks"');
  });

  it("mounts /webhooks/holosign before the generic /webhooks router (T-14-102)", () => {
    const specific = source.indexOf('app.route("/webhooks/holosign", holosignWebhookRouter);');
    const generic = source.indexOf('app.route("/webhooks", webhooksRouter);');
    expect(specific).toBeGreaterThanOrEqual(0);
    expect(generic).toBeGreaterThanOrEqual(0);
    expect(specific).toBeLessThan(generic);
  });

  it("lets a failed schedule registration log instead of killing boot (T-14-103)", () => {
    expect(source).toMatch(/setupHolosignConnectPollSchedule\(\)\s*\.catch\(/);
    expect(source).toMatch(/setupHolosignReconcileSchedule\(\)\s*\.catch\(/);
  });
});

describe("CSRF coverage of the signing paths (T-14-101)", () => {
  it("skips the webhook, which is signature-authenticated instead", async () => {
    expect(await skipsCsrf("/api/v1/webhooks/holosign/sometoken")).toBe(true);
  });

  it("keeps the full CSRF check on every cookie-session signing route", async () => {
    expect(await skipsCsrf("/api/v1/holosign/connect")).toBe(false);
    expect(await skipsCsrf("/api/v1/holosign/paste-key")).toBe(false);
    expect(await skipsCsrf("/api/v1/leases/x/signing/agreement")).toBe(false);
  });
});
