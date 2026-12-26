/**
 * The app handoff, driven end to end against the throwaway stack.
 *
 * What these scenarios exist for: apps/web has no test runner, so three
 * properties of the handoff were only ever checked at the source or type level.
 * The single-use gate on the real mysql2 driver (research A14), NextAuth
 * setting a session cookie on a response a route handler built itself
 * (research A8), and every refusal of the five endpoints. Here each one is an
 * observed request and response instead.
 *
 * No Google is involved and no Android is involved. Google refuses automated
 * sign-in, and the provider leg is NextAuth's own unchanged code. The browser
 * starts already signed in by email and password and the parked cookie is set
 * directly, which is the exact state Chrome is in when the provider redirects
 * to /api/app-handoff/return. The App Link is never intercepted either, so the
 * normal path is exercised by doing what the app does: taking the code out of
 * the /return body and posting it to the exchange with the verifier. A browser
 * that follows /return lands on the confirm page, which is the fallback.
 *
 * Nothing here may leak a credential into the report. Codes and verifiers are
 * collected in memory for the final log scan and are never printed, never put
 * in an assertion message and never written to an artifact.
 */
import { existsSync, readFileSync } from "node:fs";
import path from "node:path";
import { createHash, randomBytes } from "node:crypto";
import mysql from "mysql2/promise";
import {
  request as apiRequest,
  type APIRequestContext,
  type APIResponse,
  type BrowserContext,
} from "playwright";
import type { E2eConfig } from "../lib/config";
import { assert } from "../lib/report";
import { login, loginLandlord, open } from "../lib/session";
import type { TestCase, TestContext } from "../lib/testing";

/** A plausible Android Chrome user agent, the base both app tokens hang off. */
const ANDROID_UA =
  "Mozilla/5.0 (Linux; Android 14; Pixel 7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Mobile Safari/537.36";

/** The app on the canonical origin: both tokens, so the handoff is offered. */
export const CANONICAL_APP_UA = `${ANDROID_UA} RentularApp/2.0 RentularAppLinks/1`;

/** The app on a self hosted origin: the app token only, so it is not (D-13). */
export const SELF_HOSTED_APP_UA = `${ANDROID_UA} RentularApp/2.0`;

/** Mirrors APP_HANDOFF_COOKIE and APP_HANDOFF_COOKIE_PATH. */
const PARKED_COOKIE = "rentular_app_handoff";
const PARKED_COOKIE_PATH = "/api/app-handoff";

/** Mirrors PARKED_STAGE_STARTED and PARKED_STAGE_MINTED in appHandoffHttp.ts. */
const PARKED_STARTED = "s";
const PARKED_MINTED = "m";

/** The only provider this stack configures. */
const PROVIDER = "google";

const RETURN_URL_PATH = "/api/app-handoff/return";
const CONFIRM_URL_PATH = "/api/app-handoff/confirm";
const CLAIM_URL_PATH = "/api/app-handoff/claim";
const EXCHANGE_URL_PATH = "/api/app-handoff/exchange";
const START_URL_PATH = "/api/app-handoff/start";

/** Where a refused exchange always lands, whichever check refused it. */
const FAILED_PATH = "/login";
const FAILED_SEARCH = "?handoff=failed";

const HEX64 = /^[0-9a-f]{64}$/;

/**
 * Mirrors PAIRING_DOMAIN and pairingCodeFor in packages/shared/src/appHandoff.ts,
 * spelled out here on purpose like PARKED_COOKIE above: these scenarios check the
 * wire, so a change to the derivation on one side has to break them.
 */
const PAIRING_DOMAIN = "rentular-app-handoff-pairing:v1:";

function pairingCodeFor(challenge: string): string {
  return createHash("sha256")
    .update(PAIRING_DOMAIN + challenge, "utf8")
    .digest("hex")
    .slice(0, 4)
    .toUpperCase();
}

/**
 * The limits the web process enforces in memory, per fixed one minute window
 * (apps/web/lib/appHandoffHttp.ts). The scenarios below mint far more handoffs
 * for one account than a real user ever would, so they count their own calls
 * and wait out a window rather than trip a limiter and fail on a refusal that
 * is not what the test is about.
 */
const WINDOW_MS = 60_000;
const MINT_LIMIT = 5;
const CONFIRM_LIMIT = 5;
const EXCHANGE_LIMIT = 10;
const START_LIMIT = 20;

const budgets = new Map<string, { windowStart: number; count: number }>();

/**
 * Reserve one call against a limiter, waiting for the current window to pass
 * when the next call would be refused.
 *
 * Our window always opens a few milliseconds before the server's, because we
 * record it just before the request, so waiting a whole window plus a second of
 * slack always clears the server's window too.
 */
async function budget(
  ctx: TestContext,
  key: string,
  limit: number,
): Promise<void> {
  const now = Date.now();
  let entry = budgets.get(key);
  if (!entry || now - entry.windowStart >= WINDOW_MS) {
    entry = { windowStart: now, count: 0 };
    budgets.set(key, entry);
  }
  if (entry.count >= limit) {
    const waitMs = WINDOW_MS - (now - entry.windowStart) + 1_000;
    ctx.warnings.push(`waited ${Math.round(waitMs / 1000)}s for the ${key} limiter window`);
    await ctx.page.waitForTimeout(waitMs);
    entry = { windowStart: Date.now(), count: 0 };
    budgets.set(key, entry);
  }
  entry.count += 1;
}

/**
 * Every code and verifier this suite ever held, for the log scan that runs
 * last. Module level on purpose: the gating suite imports from this file, so
 * one list covers both.
 */
const secretsUsed: string[] = [];

/** Confirmations this suite posted itself, so a scenario can prove it made none. */
let confirmCalls = 0;

function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

interface Pair {
  verifier: string;
  challenge: string;
}

/** A fresh device secret and the public value derived from it. */
function newPair(): Pair {
  const verifier = randomBytes(32).toString("hex");
  secretsUsed.push(verifier);
  return { verifier, challenge: sha256Hex(verifier) };
}

function remember(code: string): string {
  secretsUsed.push(code);
  return code;
}

export async function withDb<T>(
  cfg: E2eConfig,
  fn: (db: mysql.Connection) => Promise<T>,
): Promise<T> {
  const db = await mysql.createConnection({
    host: cfg.db.host,
    port: cfg.db.port,
    user: cfg.db.user,
    password: cfg.db.password,
    database: cfg.db.name,
    timezone: "Z",
  });
  try {
    return await fn(db);
  } finally {
    await db.end();
  }
}

interface HandoffRow {
  code_hash: string | null;
  user_id: string;
  provider: string;
  claim_expires_at: Date | null;
  code_expires_at: Date | null;
  created_at: Date;
}

async function rowFor(cfg: E2eConfig, challenge: string): Promise<HandoffRow | null> {
  return withDb(cfg, async (db) => {
    const [rows] = await db.query<mysql.RowDataPacket[]>(
      `SELECT code_hash, user_id, provider, claim_expires_at, code_expires_at, created_at
         FROM app_handoff_codes WHERE challenge = ?`,
      [challenge],
    );
    const row = rows[0] as HandoffRow | undefined;
    return row ?? null;
  });
}

async function countRows(cfg: E2eConfig): Promise<number> {
  return withDb(cfg, async (db) => {
    const [rows] = await db.query<mysql.RowDataPacket[]>(
      "SELECT COUNT(*) AS n FROM app_handoff_codes",
    );
    return Number(rows[0]?.n ?? 0);
  });
}

/** Push one timestamp column of one row into the past. */
async function backdate(
  cfg: E2eConfig,
  challenge: string,
  column: "code_expires_at" | "claim_expires_at",
): Promise<void> {
  await withDb(cfg, async (db) => {
    const [res] = await db.query<mysql.ResultSetHeader>(
      `UPDATE app_handoff_codes SET ${column} = '2000-01-01 00:00:00' WHERE challenge = ?`,
      [challenge],
    );
    assert(res.affectedRows === 1, `expected to backdate one row, updated ${res.affectedRows}`);
  });
}

/**
 * Sign in as the landlord by email and password and park a challenge, which is
 * exactly the state /api/app-handoff/start leaves the browser in. The cookie is
 * not Secure because the harness serves plain http on localhost and the route
 * sets the flag from the request protocol.
 */
async function park(ctx: TestContext, pair: Pair): Promise<void> {
  await loginLandlord(ctx.page, ctx.project);
  await ctx.context.addCookies([
    {
      name: PARKED_COOKIE,
      value: `${pair.challenge}.${PROVIDER}.${PARKED_STARTED}`,
      domain: new URL(ctx.cfg.baseUrl).hostname,
      path: PARKED_COOKIE_PATH,
      httpOnly: true,
      sameSite: "Lax",
      secure: false,
    },
  ]);
}

/**
 * Do what the browser leg does without running its script: ask for the return
 * interstitial and read the minted value out of the body. The value reaches the
 * device through a URL fragment, so it is in the body and in no header.
 */
async function mintLink(
  ctx: TestContext,
): Promise<{ code: string; headers: Record<string, string> }> {
  await budget(ctx, "mint", MINT_LIMIT);
  const res = await ctx.context.request.get(`${ctx.cfg.baseUrl}${RETURN_URL_PATH}`, {
    maxRedirects: 0,
  });
  assert(res.status() === 200, `${RETURN_URL_PATH}: expected 200, got ${res.status()}`);
  const headers = res.headers();
  const type = headers["content-type"] ?? "";
  assert(type.startsWith("text/html"), `${RETURN_URL_PATH}: expected text/html, got ${type}`);
  const found = /#c=([0-9a-f]{64})/.exec(await res.text());
  assert(found !== null, `${RETURN_URL_PATH}: no 64 hex value behind "#c=" in the body`);
  return { code: remember(found[1]), headers };
}

/**
 * The fallback leg as a user performs it: follow the interstitial into the
 * confirm page and press the one button. Returns the hash the row held just
 * before the press, which is the hash of the value the App Link was sent, so a
 * caller can prove the claimed code is a different one without ever seeing it.
 */
async function confirmInBrowser(ctx: TestContext, pair: Pair): Promise<string> {
  const { page, cfg } = ctx;
  await budget(ctx, "mint", MINT_LIMIT);
  await budget(ctx, "confirm:landlord", CONFIRM_LIMIT);

  // commit rather than load: the interstitial replaces its own location, so
  // waiting for the load event races the navigation it starts.
  await page.goto(`${cfg.baseUrl}${RETURN_URL_PATH}`, { waitUntil: "commit" });
  await page.waitForURL((url) => url.pathname === "/app/auth/handoff", { timeout: 20_000 });
  await page.getByText(cfg.landlord.email).first().waitFor();

  const before = await rowFor(cfg, pair.challenge);
  assert(before !== null, "the confirm page is up but no row was minted");
  assert(before.code_hash !== null, "a minted row must hold a code hash until a confirmation");
  const linkHash = before.code_hash;

  // The confirm form drops the fragment on mount, so the link value does not
  // sit in a shared phone's address bar or come back on a Back navigation.
  await page.waitForFunction(() => window.location.hash === "");
  assert(new URL(page.url()).hash === "", `the confirm page still carries a fragment`);

  // The tap alone no longer releases anything: the code the app shows has to
  // be typed too (CR-01). Here the test plays the app, deriving it from the
  // challenge it parked.
  await page.locator("#pairing").fill(pairingCodeFor(pair.challenge));

  confirmCalls += 1;
  await page.getByRole("button", { name: "Continue to the app" }).click();
  await page.waitForURL((url) => url.pathname === "/app/handoff-done", { timeout: 20_000 });
  return linkHash;
}

/** A browser context that looks like the app's WebView on the canonical origin. */
async function newAppContext(ctx: TestContext): Promise<BrowserContext> {
  const browser = ctx.context.browser();
  assert(browser !== null, "the test context has no browser to open a second context on");
  return browser.newContext({ userAgent: CANONICAL_APP_UA });
}

/** A request context with no cookies at all, which is what the Android app is. */
async function newBareContext(): Promise<APIRequestContext> {
  return apiRequest.newContext();
}

async function postExchange(
  ctx: TestContext,
  api: APIRequestContext,
  code: string,
  verifier: string,
): Promise<APIResponse> {
  await budget(ctx, "exchange", EXCHANGE_LIMIT);
  return api.post(`${ctx.cfg.baseUrl}${EXCHANGE_URL_PATH}`, {
    form: { code, verifier },
    maxRedirects: 0,
  });
}

async function postClaim(
  ctx: TestContext,
  api: APIRequestContext,
  verifier: unknown,
): Promise<APIResponse> {
  return api.post(`${ctx.cfg.baseUrl}${CLAIM_URL_PATH}`, {
    data: { verifier },
    maxRedirects: 0,
  });
}

/**
 * Post the fallback confirmation directly, asking for JSON so the answer is
 * readable. counted is false for the refusals that happen before the limiter
 * runs, so the budget above stays in step with the server's own counter.
 */
async function postConfirm(
  ctx: TestContext,
  api: APIRequestContext,
  opts: {
    headers?: Record<string, string>;
    budgetKey?: string;
    /** The typed pairing code. Omitted where the refusal comes first. */
    pairing?: string;
  } = {},
): Promise<APIResponse> {
  confirmCalls += 1;
  if (opts.budgetKey) await budget(ctx, opts.budgetKey, CONFIRM_LIMIT);
  return api.post(`${ctx.cfg.baseUrl}${CONFIRM_URL_PATH}`, {
    headers: { Accept: "application/json", ...opts.headers },
    ...(opts.pairing === undefined ? {} : { form: { pairing: opts.pairing } }),
    maxRedirects: 0,
  });
}

/** The path and query of a Location header, resolved against the base URL. */
function locationOf(ctx: TestContext, res: APIResponse): URL {
  const location = res.headers()["location"];
  assert(location !== undefined, `expected a Location header, got none (status ${res.status()})`);
  return new URL(location, ctx.cfg.baseUrl);
}

function assertRefusedExchange(ctx: TestContext, res: APIResponse, what: string): void {
  assert(res.status() === 303, `${what}: expected 303, got ${res.status()}`);
  const target = locationOf(ctx, res);
  assert(
    target.pathname === FAILED_PATH && target.search === FAILED_SEARCH,
    `${what}: expected ${FAILED_PATH}${FAILED_SEARCH}, got ${target.pathname}${target.search}`,
  );
}

function assertSignedInExchange(ctx: TestContext, res: APIResponse, what: string): void {
  assert(res.status() === 303, `${what}: expected 303, got ${res.status()}`);
  const target = locationOf(ctx, res);
  assert(target.pathname === "/properties", `${what}: expected /properties, got ${target.pathname}`);
}

async function sessionUser(
  ctx: TestContext,
  api: APIRequestContext,
): Promise<{ id?: string; email?: string } | null> {
  const res = await api.get(`${ctx.cfg.baseUrl}/api/auth/session`);
  assert(res.status() === 200, `/api/auth/session: expected 200, got ${res.status()}`);
  const body = (await res.json()) as { user?: { id?: string; email?: string } } | null;
  return body?.user ?? null;
}

async function hasSessionCookie(context: BrowserContext): Promise<boolean> {
  const cookies = await context.cookies();
  return cookies.some((c) => c.name.includes("session-token"));
}

/**
 * These scenarios are HTTP contracts rather than rendering, and every limiter
 * they lean on is per account or per address, so running them four times over
 * would only burn the same budget again. One browser project settles them.
 */
function offChromiumDesktop(ctx: TestContext): boolean {
  if (ctx.project === "chromium-desktop") return false;
  ctx.warnings.push("HTTP contract scenario, settled once on chromium-desktop");
  return true;
}

export const appHandoffTests: TestCase[] = [
  {
    name: "handoff: normal path, the link code signs the app context in with no confirmation",
    skip: (cfg) => cfg.remote,
    async run(ctx) {
      if (offChromiumDesktop(ctx)) return;
      const { cfg } = ctx;

      // One sanity check of the cross language vector the Kotlin side pins, so
      // an encoding change on either side is caught here as well.
      assert(
        sha256Hex("0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef") ===
          "a8ae6e6ee929abea3afcfc5258c8ccd6f85273e0d4626d26c7279f3250f77c8e",
        "the shared challenge vector does not hash as the Kotlin side expects",
      );

      const confirmsBefore = confirmCalls;
      const browserConfirms: string[] = [];
      ctx.context.on("request", (req) => {
        if (req.url().includes(CONFIRM_URL_PATH)) browserConfirms.push(req.url());
      });

      const pair = newPair();
      await park(ctx, pair);
      const { code, headers } = await mintLink(ctx);

      assert(
        (headers["cache-control"] ?? "").includes("no-store"),
        `/return: cache-control is "${headers["cache-control"]}"`,
      );
      assert(
        headers["referrer-policy"] === "no-referrer",
        `/return: referrer-policy is "${headers["referrer-policy"]}"`,
      );
      assert(
        headers["x-frame-options"] === "DENY",
        `/return: x-frame-options is "${headers["x-frame-options"]}"`,
      );
      assert(
        headers["location"] === undefined,
        "/return answered with a Location header, so the value would reach an access log",
      );

      const minted = await rowFor(cfg, pair.challenge);
      assert(minted !== null, "no row was minted for the parked challenge");
      assert(
        minted.code_hash === sha256Hex(code),
        "the stored code hash is not the sha256 of the value that was handed out",
      );
      assert(minted.code_hash !== code, "the code itself is stored, not its hash");
      assert(minted.provider === PROVIDER, `row provider is ${minted.provider}`);

      // MOB-04's expiry clause, read off the real driver: the row's own
      // columns say the code is good for exactly 60 seconds.
      assert(minted.code_expires_at !== null, "a minted row must carry a code expiry");
      const ttlMs = minted.code_expires_at.getTime() - minted.created_at.getTime();
      assert(ttlMs === 60_000, `the stored code TTL is ${ttlMs}ms, expected 60000ms`);

      const appContext = await newAppContext(ctx);
      try {
        appContext.on("request", (req) => {
          if (req.url().includes(CONFIRM_URL_PATH)) browserConfirms.push(req.url());
        });

        const res = await postExchange(ctx, appContext.request, code, pair.verifier);
        assertSignedInExchange(ctx, res, "the exchange of a link code");
        assert(
          await hasSessionCookie(appContext),
          "the exchange set no cookie whose name contains session-token",
        );

        const appUser = await sessionUser(ctx, appContext.request);
        const webUser = await sessionUser(ctx, ctx.context.request);
        assert(appUser !== null, "the app context has no session after the exchange");
        assert(webUser !== null, "the landlord context has no session");
        assert(
          appUser.id === webUser.id && appUser.id !== undefined,
          `user id differs: app ${appUser.id}, browser ${webUser.id}`,
        );
        assert(
          appUser.email === webUser.email && appUser.email === cfg.landlord.email,
          `user email differs: app ${appUser.email}, browser ${webUser.email}`,
        );

        assert(
          (await rowFor(cfg, pair.challenge)) === null,
          "the row survived the exchange, so the code was not consumed",
        );

        assert(
          browserConfirms.length === 0 && confirmCalls === confirmsBefore,
          `the normal path touched the confirm endpoint ${browserConfirms.length} times`,
        );

        const appPage = await appContext.newPage();
        await open(appPage, "/properties");
        await appPage.getByText(cfg.fixtures.propertyName).first().waitFor();
      } finally {
        await appContext.close().catch(() => undefined);
      }
    },
  },

  {
    name: "handoff: no claim before a confirmation",
    skip: (cfg) => cfg.remote,
    async run(ctx) {
      if (offChromiumDesktop(ctx)) return;
      const pair = newPair();
      await park(ctx, pair);
      await mintLink(ctx);

      // The lure of D-31 observed: holding the verifier is not enough while the
      // signed-in user has not agreed, and polling teaches the holder nothing.
      const bare = await newBareContext();
      try {
        const first = await postClaim(ctx, bare, pair.verifier);
        assert(first.status() === 204, `first claim: expected 204, got ${first.status()}`);
        const second = await postClaim(ctx, bare, pair.verifier);
        assert(second.status() === 204, `second claim: expected 204, got ${second.status()}`);
      } finally {
        await bare.dispose();
      }
    },
  },

  {
    name: "handoff: fallback path, one confirmation then claim and exchange",
    skip: (cfg) => cfg.remote,
    async run(ctx) {
      if (offChromiumDesktop(ctx)) return;
      const { cfg } = ctx;
      const pair = newPair();
      await park(ctx, pair);

      // Exactly one press, on a page that names the account.
      const linkHash = await confirmInBrowser(ctx, pair);

      const bare = await newBareContext();
      const appContext = await newAppContext(ctx);
      try {
        const claimed = await postClaim(ctx, bare, pair.verifier);
        assert(claimed.status() === 200, `claim: expected 200, got ${claimed.status()}`);
        const body = (await claimed.json()) as { code?: string };
        assert(
          typeof body.code === "string" && HEX64.test(body.code),
          "the claim did not answer with a 64 lowercase hex code",
        );
        const fallbackCode = remember(body.code);
        assert(
          sha256Hex(fallbackCode) !== linkHash,
          "the claimed code is the same value the App Link was sent",
        );

        const again = await postClaim(ctx, bare, pair.verifier);
        assert(again.status() === 204, `second claim: expected 204, got ${again.status()}`);

        const res = await postExchange(ctx, appContext.request, fallbackCode, pair.verifier);
        assertSignedInExchange(ctx, res, "the exchange of a claimed code");
        assert(
          await hasSessionCookie(appContext),
          "the fallback exchange set no session cookie",
        );
        const appUser = await sessionUser(ctx, appContext.request);
        assert(appUser !== null, "the app context has no session after the fallback exchange");
        assert(
          appUser.email === cfg.landlord.email,
          `the fallback session belongs to ${appUser.email}`,
        );
      } finally {
        await bare.dispose();
        await appContext.close().catch(() => undefined);
      }
    },
  },

  {
    name: "handoff: a confirmation kills the link code",
    skip: (cfg) => cfg.remote,
    async run(ctx) {
      if (offChromiumDesktop(ctx)) return;
      const pair = newPair();
      await park(ctx, pair);
      const { code } = await mintLink(ctx);

      const confirmed = await postConfirm(ctx, ctx.context.request, {
        budgetKey: "confirm:landlord",
        pairing: pairingCodeFor(pair.challenge),
      });
      assert(confirmed.status() === 200, `confirm: expected 200, got ${confirmed.status()}`);
      const body = (await confirmed.json()) as { ok?: boolean };
      assert(body.ok === true, `confirm: expected ok true, got ${JSON.stringify(body)}`);

      const appContext = await newAppContext(ctx);
      try {
        const res = await postExchange(ctx, appContext.request, code, pair.verifier);
        assertRefusedExchange(ctx, res, "a link code exchanged after its confirmation");
        assert(
          !(await hasSessionCookie(appContext)),
          "a refused exchange still set a session cookie",
        );
      } finally {
        await appContext.close().catch(() => undefined);
      }
    },
  },

  {
    name: "handoff: a code works exactly once",
    skip: (cfg) => cfg.remote,
    async run(ctx) {
      if (offChromiumDesktop(ctx)) return;
      const pair = newPair();
      await park(ctx, pair);
      const { code } = await mintLink(ctx);

      const first = await newAppContext(ctx);
      const second = await newAppContext(ctx);
      try {
        assertSignedInExchange(
          ctx,
          await postExchange(ctx, first.request, code, pair.verifier),
          "the first exchange",
        );
        assertRefusedExchange(
          ctx,
          await postExchange(ctx, second.request, code, pair.verifier),
          "the replay of a consumed code",
        );
        assert(
          !(await hasSessionCookie(second)),
          "the replay context holds a session cookie",
        );
        assert(
          (await sessionUser(ctx, second.request)) === null,
          "the replay context has a session",
        );
      } finally {
        await first.close().catch(() => undefined);
        await second.close().catch(() => undefined);
      }
    },
  },

  {
    name: "handoff: two simultaneous exchanges, one winner",
    skip: (cfg) => cfg.remote,
    async run(ctx) {
      if (offChromiumDesktop(ctx)) return;
      const pair = newPair();
      await park(ctx, pair);
      const { code } = await mintLink(ctx);

      const left = await newAppContext(ctx);
      const right = await newAppContext(ctx);
      try {
        // The single-use gate on the real mysql2 driver (research A14): one
        // DELETE reports one affected row, the other reports none, and only the
        // count decides. A read followed by a write could not.
        await budget(ctx, "exchange", EXCHANGE_LIMIT);
        await budget(ctx, "exchange", EXCHANGE_LIMIT);
        const [a, b] = await Promise.all([
          left.request.post(`${ctx.cfg.baseUrl}${EXCHANGE_URL_PATH}`, {
            form: { code, verifier: pair.verifier },
            maxRedirects: 0,
          }),
          right.request.post(`${ctx.cfg.baseUrl}${EXCHANGE_URL_PATH}`, {
            form: { code, verifier: pair.verifier },
            maxRedirects: 0,
          }),
        ]);

        const targets = [a, b].map((res) => {
          assert(res.status() === 303, `simultaneous exchange: expected 303, got ${res.status()}`);
          const target = locationOf(ctx, res);
          return `${target.pathname}${target.search}`;
        });
        const winners = targets.filter((t) => t === "/properties").length;
        const losers = targets.filter((t) => t === `${FAILED_PATH}${FAILED_SEARCH}`).length;
        assert(
          winners === 1 && losers === 1,
          `expected one winner and one refusal, got ${targets.join(" and ")}`,
        );
      } finally {
        await left.close().catch(() => undefined);
        await right.close().catch(() => undefined);
      }
    },
  },

  {
    name: "handoff: wrong verifier is refused and burns the code",
    skip: (cfg) => cfg.remote,
    async run(ctx) {
      if (offChromiumDesktop(ctx)) return;
      const pair = newPair();
      const other = newPair();
      await park(ctx, pair);
      const { code } = await mintLink(ctx);

      const appContext = await newAppContext(ctx);
      try {
        assertRefusedExchange(
          ctx,
          await postExchange(ctx, appContext.request, code, other.verifier),
          "an exchange with a verifier that does not match the challenge",
        );
        // The row is deleted before the expiry and the challenge are looked at,
        // so any touch of a code kills it. The right verifier is now too late.
        assertRefusedExchange(
          ctx,
          await postExchange(ctx, appContext.request, code, pair.verifier),
          "the right pair after a wrong guess burned the row",
        );
        assert(
          (await rowFor(ctx.cfg, pair.challenge)) === null,
          "the row survived a wrong verifier, so the code was not burned",
        );
        assert(
          !(await hasSessionCookie(appContext)),
          "a refused exchange still set a session cookie",
        );
      } finally {
        await appContext.close().catch(() => undefined);
      }
    },
  },

  {
    name: "handoff: an expired code is refused",
    skip: (cfg) => cfg.remote,
    async run(ctx) {
      if (offChromiumDesktop(ctx)) return;
      const { cfg } = ctx;

      // Half one: the stored instant pushed into the past, which is
      // deterministic and says nothing about the clock.
      const forced = newPair();
      await park(ctx, forced);
      const minted = await mintLink(ctx);
      await backdate(cfg, forced.challenge, "code_expires_at");

      const appContext = await newAppContext(ctx);
      try {
        assertRefusedExchange(
          ctx,
          await postExchange(ctx, appContext.request, minted.code, forced.verifier),
          "an exchange of a code whose stored expiry is in the past",
        );
        assert(
          (await rowFor(cfg, forced.challenge)) === null,
          "an expired row survived the exchange",
        );

        // Half two: the same thing against a real clock, which is the clause of
        // MOB-04 the forced version cannot speak to. 61 seconds of real waiting.
        const aged = newPair();
        await park(ctx, aged);
        const second = await mintLink(ctx);
        await ctx.page.waitForTimeout(61_000);
        assertRefusedExchange(
          ctx,
          await postExchange(ctx, appContext.request, second.code, aged.verifier),
          "an exchange 61 seconds after the code was minted",
        );
        assert(
          !(await hasSessionCookie(appContext)),
          "an expired code still produced a session cookie",
        );
      } finally {
        await appContext.close().catch(() => undefined);
      }
    },
  },

  {
    name: "handoff: a second return for one start mints nothing",
    skip: (cfg) => cfg.remote,
    async run(ctx) {
      if (offChromiumDesktop(ctx)) return;
      const { cfg } = ctx;
      const pair = newPair();
      await park(ctx, pair);
      const { code } = await mintLink(ctx);

      const before = await rowFor(cfg, pair.challenge);
      assert(before !== null, "nothing was minted for the parked challenge");
      const firstHash = before.code_hash;

      // What a cross-site page can actually do: navigate this browser to
      // /return with both Lax cookies riding along. It used to delete and
      // re-insert the row, killing the code the device already holds, and spend
      // one of five mint slots a minute (WR-02). No budget call here on
      // purpose: the stage check sits in front of the limiter, so a replay must
      // cost nothing.
      const replay = await ctx.context.request.get(`${cfg.baseUrl}${RETURN_URL_PATH}`, {
        maxRedirects: 0,
      });
      assert(replay.status() === 303, `a second return: expected 303, got ${replay.status()}`);
      const target = locationOf(ctx, replay);
      assert(
        `${target.pathname}${target.search}` === "/app/handoff-done?error=1",
        `a second return went to ${target.pathname}${target.search}`,
      );

      // The row is exactly as it was, so the device still holds a live code.
      const after = await rowFor(cfg, pair.challenge);
      assert(after !== null, "a second return deleted the row");
      assert(
        after.code_hash === firstHash,
        "a second return replaced the code the device already holds",
      );

      const appContext = await newAppContext(ctx);
      try {
        const res = await postExchange(ctx, appContext.request, code, pair.verifier);
        assertSignedInExchange(ctx, res, "the first code after a replayed return");
        assert(
          await hasSessionCookie(appContext),
          "the first code stopped working after a replayed return",
        );
      } finally {
        await appContext.close().catch(() => undefined);
      }
    },
  },

  {
    name: "handoff: the fallback needs the code the app shows",
    skip: (cfg) => cfg.remote,
    async run(ctx) {
      if (offChromiumDesktop(ctx)) return;
      const pair = newPair();
      await park(ctx, pair);
      await mintLink(ctx);

      const right = pairingCodeFor(pair.challenge);
      // Same length and same alphabet, one character apart, so the refusal
      // cannot be put down to a shape check in front of the comparison.
      const wrong = (right[0] === "A" ? "B" : "A") + right.slice(1);
      assert(wrong !== right && wrong.length === right.length, "the wrong code is not a wrong code");

      const refused = await postConfirm(ctx, ctx.context.request, {
        budgetKey: "confirm:landlord",
        pairing: wrong,
      });
      assert(refused.status() === 400, `wrong pairing code: expected 400, got ${refused.status()}`);
      const body = (await refused.json()) as { ok?: boolean; pairing?: string };
      assert(
        body.ok === false && body.pairing === "mismatch",
        `wrong pairing code answered ${JSON.stringify(body)}`,
      );

      const bare = await newBareContext();
      try {
        // Nothing was released, so the app still gets nothing.
        const shut = await postClaim(ctx, bare, pair.verifier);
        assert(shut.status() === 204, `claim after a wrong pairing code: ${shut.status()}`);

        // And the start was not spent by the wrong attempt, so a user who
        // mistyped can simply type it again. This is the whole reason the
        // cookie is cleared after the pairing check and not before it.
        const accepted = await postConfirm(ctx, ctx.context.request, {
          budgetKey: "confirm:landlord",
          pairing: right,
        });
        assert(accepted.status() === 200, `retyped code: expected 200, got ${accepted.status()}`);
        assert(
          ((await accepted.json()) as { ok?: boolean }).ok === true,
          "the retyped code did not answer ok true",
        );

        const claimed = await postClaim(ctx, bare, pair.verifier);
        assert(claimed.status() === 200, `claim after the right code: ${claimed.status()}`);
      } finally {
        await bare.dispose();
      }
    },
  },

  {
    name: "handoff: a claim after the claim window gets nothing",
    skip: (cfg) => cfg.remote,
    async run(ctx) {
      if (offChromiumDesktop(ctx)) return;
      const pair = newPair();
      await park(ctx, pair);
      await mintLink(ctx);

      const confirmed = await postConfirm(ctx, ctx.context.request, {
        budgetKey: "confirm:landlord",
        pairing: pairingCodeFor(pair.challenge),
      });
      assert(confirmed.status() === 200, `confirm: expected 200, got ${confirmed.status()}`);
      assert(
        ((await confirmed.json()) as { ok?: boolean }).ok === true,
        "confirm did not answer ok true",
      );

      await backdate(ctx.cfg, pair.challenge, "claim_expires_at");

      const bare = await newBareContext();
      try {
        const claimed = await postClaim(ctx, bare, pair.verifier);
        assert(claimed.status() === 204, `claim: expected 204, got ${claimed.status()}`);
      } finally {
        await bare.dispose();
      }
    },
  },

  {
    name: "handoff: claim rejects a wrong or malformed verifier",
    skip: (cfg) => cfg.remote,
    async run(ctx) {
      if (offChromiumDesktop(ctx)) return;
      const pair = newPair();
      const other = newPair();
      await park(ctx, pair);
      await mintLink(ctx);

      const confirmed = await postConfirm(ctx, ctx.context.request, {
        budgetKey: "confirm:landlord",
        pairing: pairingCodeFor(pair.challenge),
      });
      assert(confirmed.status() === 200, `confirm: expected 200, got ${confirmed.status()}`);

      const bare = await newBareContext();
      try {
        const wrong = await postClaim(ctx, bare, other.verifier);
        assert(wrong.status() === 204, `claim with another verifier: got ${wrong.status()}`);

        const malformed = await postClaim(ctx, bare, "abc");
        assert(malformed.status() === 400, `claim with "abc": got ${malformed.status()}`);

        // Neither attempt disturbed the confirmed row.
        const claimed = await postClaim(ctx, bare, pair.verifier);
        assert(claimed.status() === 200, `claim with the right verifier: got ${claimed.status()}`);
        const body = (await claimed.json()) as { code?: string };
        assert(
          typeof body.code === "string" && HEX64.test(body.code),
          "the claim answered without a 64 hex code",
        );
        remember(body.code);
      } finally {
        await bare.dispose();
      }
    },
  },

  {
    name: "handoff: exchange needs the app user agent",
    skip: (cfg) => cfg.remote,
    async run(ctx) {
      if (offChromiumDesktop(ctx)) return;
      const pair = newPair();
      await park(ctx, pair);
      const { code } = await mintLink(ctx);

      const browser = ctx.context.browser();
      assert(browser !== null, "no browser to open a plain context on");
      const plain = await browser.newContext({ userAgent: ANDROID_UA });
      try {
        assertRefusedExchange(
          ctx,
          await postExchange(ctx, plain.request, code, pair.verifier),
          "an exchange from a plain browser user agent",
        );
        assert(!(await hasSessionCookie(plain)), "a page without the app token got a session");
        assert(
          (await sessionUser(ctx, plain.request)) === null,
          "a page without the app token has a session",
        );
      } finally {
        await plain.close().catch(() => undefined);
      }
    },
  },

  {
    name: "handoff: return and confirm need the session, the parked cookie and the same origin",
    skip: (cfg) => cfg.remote,
    async run(ctx) {
      if (offChromiumDesktop(ctx)) return;
      const { cfg } = ctx;

      // Signed in, nothing parked: no mint, and no row either.
      await loginLandlord(ctx.page, ctx.project);
      const before = await countRows(cfg);
      const bareReturn = await ctx.context.request.get(`${cfg.baseUrl}${RETURN_URL_PATH}`, {
        maxRedirects: 0,
      });
      assert(bareReturn.status() === 303, `/return with no parked cookie: ${bareReturn.status()}`);
      assert(
        locationOf(ctx, bareReturn).pathname === "/app/handoff-done",
        "/return with no parked cookie did not land on the done page",
      );
      assert(
        locationOf(ctx, bareReturn).search === "?error=1",
        "/return with no parked cookie did not carry ?error=1",
      );
      assert(
        (await countRows(cfg)) === before,
        "a refused return still wrote a row",
      );

      // Signed in, nothing parked: the confirmation is refused as well. This
      // one is refused before the limiter, so it takes no budget.
      const refusedConfirm = await postConfirm(ctx, ctx.context.request);
      assert(refusedConfirm.status() === 400, `confirm with no cookie: ${refusedConfirm.status()}`);
      assert(
        ((await refusedConfirm.json()) as { ok?: boolean }).ok === false,
        "confirm with no cookie did not answer ok false",
      );

      const pair = newPair();

      // Signed out but carrying the cookie: also refused.
      const browser = ctx.context.browser();
      assert(browser !== null, "no browser to open a signed out context on");
      const signedOut = await browser.newContext();
      try {
        await signedOut.addCookies([
          {
            name: PARKED_COOKIE,
            value: `${pair.challenge}.${PROVIDER}`,
            domain: new URL(cfg.baseUrl).hostname,
            path: PARKED_COOKIE_PATH,
            httpOnly: true,
            sameSite: "Lax",
            secure: false,
          },
        ]);
        const res = await signedOut.request.get(`${cfg.baseUrl}${RETURN_URL_PATH}`, {
          maxRedirects: 0,
        });
        assert(res.status() === 303, `/return signed out: expected 303, got ${res.status()}`);
        assert(
          locationOf(ctx, res).search === "?error=1",
          "/return signed out did not carry ?error=1",
        );
      } finally {
        await signedOut.close().catch(() => undefined);
      }

      // Parked and minted, then a cross site confirmation.
      await park(ctx, pair);
      await mintLink(ctx);
      const foreign = await postConfirm(ctx, ctx.context.request, {
        headers: { Origin: "https://evil.example" },
      });
      assert(foreign.status() === 400, `confirm from a foreign origin: ${foreign.status()}`);
      assert(
        ((await foreign.json()) as { ok?: boolean }).ok === false,
        "a cross site confirmation did not answer ok false",
      );

      // An opaque origin, which is what a sandboxed frame or a data: document
      // sends. Accepted only when the browser also says the request came from
      // this very origin, and Sec-Fetch-Site cannot be set by page script.
      for (const [what, headers] of [
        ["an opaque origin from a cross site document", { Origin: "null", "Sec-Fetch-Site": "cross-site" }],
        ["an opaque origin with no Sec-Fetch-Site at all", { Origin: "null" }],
      ] as Array<[string, Record<string, string>]>) {
        const opaque = await postConfirm(ctx, ctx.context.request, { headers });
        assert(opaque.status() === 400, `confirm with ${what}: ${opaque.status()}`);
        assert(
          ((await opaque.json()) as { ok?: boolean }).ok === false,
          `confirm with ${what} did not answer ok false`,
        );
      }

      const bare = await newBareContext();
      try {
        const afterForeign = await postClaim(ctx, bare, pair.verifier);
        assert(
          afterForeign.status() === 204,
          `claim after a refused cross site confirm: ${afterForeign.status()}`,
        );

        // A different signed in user cannot confirm someone else's handoff,
        // even holding a cookie that names its challenge.
        const otherUser = await browser.newContext();
        try {
          const otherPage = await otherUser.newPage();
          await login(otherPage, cfg.onboarding.email, cfg.onboarding.password);
          await otherUser.addCookies([
            {
              name: PARKED_COOKIE,
              // Minted, not started: a confirmation needs a start that already
              // minted (WR-02), and this case is about the user id check behind
              // that, not about the stage.
              value: `${pair.challenge}.${PROVIDER}.${PARKED_MINTED}`,
              domain: new URL(cfg.baseUrl).hostname,
              path: PARKED_COOKIE_PATH,
              httpOnly: true,
              sameSite: "Lax",
              secure: false,
            },
          ]);
          // With the right pairing code, so the refusal still has to come from
          // the user id match in releaseForClaim and not from the pairing check
          // standing in front of it. Anyone holding the challenge can derive
          // this code, which is exactly why it is not the whole defence.
          const stolen = await postConfirm(ctx, otherUser.request, {
            budgetKey: "confirm:other",
            pairing: pairingCodeFor(pair.challenge),
          });
          assert(stolen.status() === 400, `confirm by another user: ${stolen.status()}`);
          assert(
            ((await stolen.json()) as { ok?: boolean }).ok === false,
            "a confirmation by another user did not answer ok false",
          );
        } finally {
          await otherUser.close().catch(() => undefined);
        }

        const stillShut = await postClaim(ctx, bare, pair.verifier);
        assert(
          stillShut.status() === 204,
          `claim after another user tried to confirm: ${stillShut.status()}`,
        );
      } finally {
        await bare.dispose();
      }
    },
  },

  {
    name: "handoff: start validates the provider and the challenge",
    skip: (cfg) => cfg.remote,
    async run(ctx) {
      if (offChromiumDesktop(ctx)) return;
      const { cfg } = ctx;
      const pair = newPair();

      const bare = await newBareContext();
      try {
        const refusals: Array<[string, string]> = [
          ["an unknown provider", `provider=github&challenge=${pair.challenge}`],
          ["a provider this stack did not configure", `provider=facebook&challenge=${pair.challenge}`],
          ["a malformed challenge", "provider=google&challenge=abc"],
        ];
        for (const [what, query] of refusals) {
          await budget(ctx, "start", START_LIMIT);
          const res = await bare.get(`${cfg.baseUrl}${START_URL_PATH}?${query}`, {
            maxRedirects: 0,
          });
          assert(res.status() === 303, `start with ${what}: expected 303, got ${res.status()}`);
          const target = locationOf(ctx, res);
          assert(
            `${target.pathname}${target.search}` === "/app/handoff-done?error=1",
            `start with ${what} went to ${target.pathname}${target.search}`,
          );
          const setCookies = res
            .headersArray()
            .filter((h) => h.name.toLowerCase() === "set-cookie")
            .map((h) => h.value);
          assert(
            !setCookies.some((v) => v.startsWith(`${PARKED_COOKIE}=`) && !v.includes("Max-Age=0")),
            `start with ${what} parked a challenge anyway`,
          );
        }

        await budget(ctx, "start", START_LIMIT);
        const accepted = await bare.get(
          `${cfg.baseUrl}${START_URL_PATH}?provider=google&challenge=${pair.challenge}`,
          { maxRedirects: 0 },
        );
        const target = locationOf(ctx, accepted);
        if (target.host === "accounts.google.com") {
          const parked = accepted
            .headersArray()
            .filter((h) => h.name.toLowerCase() === "set-cookie")
            .map((h) => h.value)
            .find((v) => v.startsWith(`${PARKED_COOKIE}=`));
          assert(parked !== undefined, "an accepted start parked nothing");
          assert(/HttpOnly/i.test(parked), `the parked cookie is not HttpOnly: ${parked}`);
          assert(/SameSite=Lax/i.test(parked), `the parked cookie is not SameSite=Lax`);
          assert(
            new RegExp(`Path=${PARKED_COOKIE_PATH}(;|$)`).test(parked),
            "the parked cookie is not scoped to the handoff routes",
          );
          // The handoff challenge must not travel to the provider at all. The
          // word itself does occur there, because NextAuth runs its own PKCE on
          // the Google leg and sends code_challenge, which is unrelated and is
          // its own secret, not ours. So the check is on a parameter literally
          // named challenge and on the value.
          const location = accepted.headers()["location"] ?? "";
          assert(
            target.searchParams.get("challenge") === null,
            "the provider URL carries a challenge parameter",
          );
          assert(
            !location.includes(pair.challenge),
            "the provider URL carries the handoff challenge value",
          );
          ctx.fields.push(
            `start: provider redirect reached accounts.google.com with ${[...target.searchParams.keys()].join(", ")}`,
          );
        } else {
          assert(
            `${target.pathname}${target.search}` === "/app/handoff-done?error=1",
            `an accepted start went to ${target.pathname}${target.search}`,
          );
          ctx.warnings.push(
            "the provider discovery document could not be fetched, so the redirect half of this scenario was not observed",
          );
        }
      } finally {
        await bare.dispose();
      }
    },
  },

  {
    name: "handoff: no code or verifier reached a log file",
    skip: (cfg) => cfg.remote,
    async run(ctx) {
      if (offChromiumDesktop(ctx)) return;
      assert(secretsUsed.length > 0, "the log scan ran before any handoff was made");

      let scanned = 0;
      for (const name of ["web.log", "api.log"]) {
        const file = path.join(ctx.cfg.artifactsDir, name);
        if (!existsSync(file)) {
          ctx.warnings.push(`${name} does not exist in this runner, so it was not scanned`);
          continue;
        }
        const contents = readFileSync(file, "utf8");
        scanned += 1;
        // The values themselves never enter the message: the index is enough to
        // find the culprit from the suite's own order.
        for (let i = 0; i < secretsUsed.length; i += 1) {
          assert(
            !contents.includes(secretsUsed[i]),
            `${name} contains handoff value number ${i + 1} of ${secretsUsed.length}`,
          );
        }
      }
      ctx.fields.push(`log scan: ${secretsUsed.length} values against ${scanned} log files`);
      assert(scanned > 0, "neither log file was available, so nothing was proven");
    },
  },
];
