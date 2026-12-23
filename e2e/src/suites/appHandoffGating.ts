/**
 * What the login page shows, which /app pages a signed out visitor may have,
 * that the Digital Asset Links statement is really served by the production
 * build, and that email and password is untouched by any of it.
 *
 * The gating in the first three scenarios is the one part of this phase that
 * only a browser can settle: it is decided from navigator.userAgent, so it
 * takes a spoofed user agent to see what a phone would see. The three rows of
 * the gating table (plain browser, app on a self hosted origin, app on the
 * canonical origin) are each asserted once.
 *
 * The middleware exemption is the other thing locked down here. It names three
 * exact paths, and a prefix would have exposed everything beneath them, so the
 * control cases matter as much as the three positives.
 */
import { randomBytes, randomUUID } from "node:crypto";
import type mysql from "mysql2/promise";
import {
  request as apiRequest,
  type APIRequestContext,
  type BrowserContext,
  type Page,
} from "playwright";
import { assert } from "../lib/report";
import { login, loginLandlord, open } from "../lib/session";
import type { TestCase, TestContext } from "../lib/testing";
import { CANONICAL_APP_UA, SELF_HOSTED_APP_UA, withDb } from "./appHandoff";

/** The English copy under test, as it stands in apps/web/messages/en/common.json. */
const HINT_TEXT =
  "In the app, sign in with your email and password. The Google button only works in a web browser, on the same account.";
const FAILED_TEXT = "Signing in through the app did not work. Please try again.";
const NO_SESSION_TEXT =
  "The sign-in did not complete. Close this tab and try again in the app.";

const GOOGLE_BUTTON = "Continue with Google";
const FACEBOOK_BUTTON = "Continue with Facebook";
/** auth.continueWithTwitter reads "Continue with X", not "Continue with Twitter". */
const TWITTER_BUTTON = "Continue with X";

/** The account that has only ever used Google, created and removed by scenario 8. */
const GOOGLE_ONLY_EMAIL = "googleonly@e2e.local";

async function withUaContext(
  ctx: TestContext,
  userAgent: string,
  fn: (context: BrowserContext, page: Page) => Promise<void>,
): Promise<void> {
  const browser = ctx.context.browser();
  assert(browser !== null, "the test context has no browser to open a second context on");
  const context = await browser.newContext({ userAgent, locale: "en-US" });
  try {
    const page = await context.newPage();
    page.setDefaultTimeout(15_000);
    await fn(context, page);
  } finally {
    await context.close().catch(() => undefined);
  }
}

/** A request context with no cookies, for everything a signed out visitor sees. */
async function newBareContext(): Promise<APIRequestContext> {
  return apiRequest.newContext();
}

async function countButton(page: Page, name: string): Promise<number> {
  return page.getByRole("button", { name }).count();
}

async function removeGoogleOnlyAccount(ctx: TestContext): Promise<void> {
  await withDb(ctx.cfg, async (db: mysql.Connection) => {
    await db.query(
      "DELETE FROM password_reset_tokens WHERE user_id IN (SELECT id FROM users WHERE email = ?)",
      [GOOGLE_ONLY_EMAIL],
    );
    await db.query("DELETE FROM users WHERE email = ?", [GOOGLE_ONLY_EMAIL]);
  });
}

export const appHandoffGatingTests: TestCase[] = [
  {
    name: "handoff: self-hosted app user agent sees the hint and no social buttons",
    async run(ctx) {
      // RentularApp/ without RentularAppLinks/1 is the app on an origin it
      // cannot verify an App Link against, so the handoff is off there (D-13).
      await withUaContext(ctx, SELF_HOSTED_APP_UA, async (_context, page) => {
        await open(page, "/login");
        await page.getByText(HINT_TEXT).first().waitFor();
        for (const name of [GOOGLE_BUTTON, FACEBOOK_BUTTON, TWITTER_BUTTON]) {
          assert(
            (await countButton(page, name)) === 0,
            `the self hosted app shows "${name}", which cannot work there`,
          );
        }
      });
    },
  },

  {
    name: "handoff: canonical app user agent sees only configured providers and no hint",
    skip: (cfg) => cfg.remote,
    async run(ctx) {
      const { cfg } = ctx;
      await withUaContext(ctx, CANONICAL_APP_UA, async (_context, page) => {
        const requested: string[] = [];
        page.on("request", (req) => requested.push(req.url()));

        await open(page, "/login");
        await page.getByRole("button", { name: GOOGLE_BUTTON }).waitFor();
        assert(
          (await countButton(page, FACEBOOK_BUTTON)) === 0,
          "a Facebook button is shown although this stack has no Facebook credentials",
        );
        assert(
          (await countButton(page, TWITTER_BUTTON)) === 0,
          "an X button is shown although this stack has no X credentials",
        );
        assert(
          (await page.getByText(HINT_TEXT).count()) === 0,
          "the email and password hint is shown next to a working social button",
        );

        // A tap must navigate to the sentinel the app intercepts. The client
        // signIn would instead navigate the WebView to the provider, which is
        // the 403 this whole flow exists to remove.
        const [res] = await Promise.all([
          page.waitForResponse(
            (r) => new URL(r.url()).pathname === "/app/social-signin",
            { timeout: 15_000 },
          ),
          page.getByRole("button", { name: GOOGLE_BUTTON }).click(),
        ]);
        const sentinel = new URL(res.url());
        assert(
          sentinel.searchParams.get("provider") === "google",
          `the sentinel carried provider=${sentinel.searchParams.get("provider")}`,
        );
        const location = res.headers()["location"];
        assert(location !== undefined, "the sentinel did not redirect");
        assert(
          new URL(location, cfg.baseUrl).pathname === "/login",
          `the sentinel redirected to ${location}`,
        );
        await page.waitForLoadState("domcontentloaded").catch(() => undefined);
        assert(
          new URL(page.url()).pathname === "/login",
          `the tap left the browser on ${page.url()}`,
        );

        const offsite = requested.filter((u) => new URL(u).host.includes("google.com"));
        assert(
          offsite.length === 0,
          `the page requested ${offsite.length} google.com URLs, so a client signIn ran`,
        );
      });
    },
  },

  {
    name: "handoff: plain browser sees configured providers only",
    skip: (cfg) => cfg.remote,
    async run(ctx) {
      const { page } = ctx;
      await open(page, "/login");
      await page.getByRole("button", { name: GOOGLE_BUTTON }).waitFor();
      assert(
        (await countButton(page, FACEBOOK_BUTTON)) === 0,
        "the web shows a Facebook button with no Facebook credentials set",
      );
      assert(
        (await countButton(page, TWITTER_BUTTON)) === 0,
        "the web shows an X button with no X credentials set",
      );
      assert(
        (await page.locator('input[type="email"]').count()) > 0,
        "the login page has no email field",
      );
      assert(
        (await page.locator('input[type="password"]').count()) > 0,
        "the login page has no password field",
      );
    },
  },

  {
    name: "handoff: failure message is shown and retry stays possible",
    skip: (cfg) => cfg.remote,
    async run(ctx) {
      await withUaContext(ctx, CANONICAL_APP_UA, async (_context, page) => {
        await open(page, "/login?handoff=failed");
        await page.getByText(FAILED_TEXT).first().waitFor();
        await page.getByRole("button", { name: GOOGLE_BUTTON }).waitFor();
      });
    },
  },

  {
    name: "handoff: the three app pages are public",
    async run(ctx) {
      const { cfg } = ctx;
      const bare = await newBareContext();
      try {
        for (const target of ["/app/auth/handoff", "/app/handoff-done", "/app/handoff-done?error=1"]) {
          const res = await bare.get(`${cfg.baseUrl}${target}`, { maxRedirects: 0 });
          assert(res.status() === 200, `${target} signed out: expected 200, got ${res.status()}`);
          const headers = res.headers();
          assert(
            headers["x-frame-options"] === "DENY",
            `${target}: x-frame-options is "${headers["x-frame-options"]}"`,
          );
          assert(
            (headers["cache-control"] ?? "").includes("no-store"),
            `${target}: cache-control is "${headers["cache-control"]}"`,
          );
          const body = await res.text();
          if (target !== "/app/handoff-done") {
            assert(
              body.includes(NO_SESSION_TEXT),
              `${target} does not carry the no session copy`,
            );
          }
          if (target === "/app/auth/handoff") {
            assert(
              !body.includes("<form"),
              "the confirm page offers a form to a visitor with no session",
            );
          }
        }

        // The sentinel is public too, but it is a redirect of its own rather
        // than a page, and it carries no callbackUrl because middleware never
        // saw it.
        const sentinel = await bare.get(`${cfg.baseUrl}/app/social-signin`, { maxRedirects: 0 });
        assert(
          sentinel.status() >= 300 && sentinel.status() < 400,
          `/app/social-signin: expected a redirect, got ${sentinel.status()}`,
        );
        const sentinelTarget = new URL(sentinel.headers()["location"] ?? "", cfg.baseUrl);
        assert(
          sentinelTarget.pathname === "/login",
          `/app/social-signin went to ${sentinelTarget.pathname}`,
        );
        assert(
          sentinelTarget.searchParams.get("callbackUrl") === null,
          "/app/social-signin carried a callbackUrl, so middleware gated it",
        );

        // The control: the exemption names three exact paths, so everything
        // else under /app and every protected page still goes to the login form.
        for (const guarded of ["/properties", "/app/auth/handoff/extra", "/app/other"]) {
          const res = await bare.get(`${cfg.baseUrl}${guarded}`, { maxRedirects: 0 });
          assert(
            res.status() >= 300 && res.status() < 400,
            `${guarded} signed out: expected a redirect, got ${res.status()}`,
          );
          const target = new URL(res.headers()["location"] ?? "", cfg.baseUrl);
          assert(target.pathname === "/login", `${guarded} went to ${target.pathname}`);
          assert(
            target.searchParams.get("callbackUrl") !== null,
            `${guarded} redirected without a callbackUrl`,
          );
        }
      } finally {
        await bare.dispose();
      }
    },
  },

  {
    name: "handoff: assetlinks.json is served as JSON",
    async run(ctx) {
      const bare = await newBareContext();
      try {
        const res = await bare.get(`${ctx.cfg.baseUrl}/.well-known/assetlinks.json`, {
          maxRedirects: 0,
        });
        assert(res.status() === 200, `assetlinks.json: expected 200, got ${res.status()}`);
        const type = res.headers()["content-type"] ?? "";
        assert(
          type.startsWith("application/json"),
          `assetlinks.json: content-type is "${type}"`,
        );
        const body = (await res.json()) as Array<{ target?: { package_name?: string } }>;
        assert(Array.isArray(body) && body.length === 1, "assetlinks.json is not a one entry array");
        assert(
          body[0].target?.package_name === "com.rentular.app",
          `assetlinks.json names ${body[0].target?.package_name}`,
        );
      } finally {
        await bare.dispose();
      }
    },
  },

  {
    name: "handoff: provider list has google and app-handoff, not facebook",
    skip: (cfg) => cfg.remote,
    async run(ctx) {
      const bare = await newBareContext();
      try {
        const res = await bare.get(`${ctx.cfg.baseUrl}/api/auth/providers`);
        assert(res.status() === 200, `/api/auth/providers: got ${res.status()}`);
        const body = (await res.json()) as Record<string, unknown>;
        const ids = Object.keys(body);
        for (const wanted of ["google", "credentials", "app-handoff"]) {
          assert(ids.includes(wanted), `the provider list has no ${wanted}: ${ids.join(", ")}`);
        }
        for (const unwanted of ["facebook", "twitter"]) {
          assert(
            !ids.includes(unwanted),
            `the provider list has ${unwanted} although no credentials are set`,
          );
        }
        ctx.fields.push(`providers: ${ids.join(", ")}`);
      } finally {
        await bare.dispose();
      }
    },
  },

  {
    name: "handoff: a Google-only account can set a password and sign in with it",
    skip: (cfg) => cfg.remote,
    async run(ctx) {
      const { cfg, page } = ctx;
      // D-17: Forgot password has no passwordHash guard, so an account that has
      // only ever used Google can give itself one. Nothing in this phase may
      // get in the way of that.
      await removeGoogleOnlyAccount(ctx);
      const newPassword = `E2e${randomBytes(9).toString("hex")}`;

      const bare = await newBareContext();
      try {
        const userId = randomUUID();
        await withDb(cfg, async (db: mysql.Connection) => {
          await db.query(
            `INSERT INTO users (id, name, email, password_hash, locale, onboarding_step, onboarding_complete, landlord_type)
             VALUES (?, 'Google Only', ?, NULL, 'en', 5, 1, 'individual')`,
            [userId, GOOGLE_ONLY_EMAIL],
          );
          const [rows] = await db.query<mysql.RowDataPacket[]>(
            "SELECT password_hash FROM users WHERE id = ?",
            [userId],
          );
          assert(
            rows[0]?.password_hash === null,
            "the fixture account was created with a password after all",
          );
        });

        const asked = await bare.post(`${cfg.apiUrl}/auth/forgot-password`, {
          headers: { Origin: cfg.baseUrl, "Content-Type": "application/json" },
          data: { email: GOOGLE_ONLY_EMAIL },
        });
        assert(asked.status() === 200, `forgot-password: got ${asked.status()}`);

        const token = await withDb(cfg, async (db: mysql.Connection) => {
          const [rows] = await db.query<mysql.RowDataPacket[]>(
            "SELECT token FROM password_reset_tokens WHERE user_id = ? ORDER BY created_at DESC LIMIT 1",
            [userId],
          );
          return rows[0]?.token as string | undefined;
        });
        assert(
          typeof token === "string" && token.length > 0,
          "forgot-password wrote no reset token for a Google only account",
        );

        const reset = await bare.post(`${cfg.apiUrl}/auth/reset-password`, {
          headers: { Origin: cfg.baseUrl, "Content-Type": "application/json" },
          data: { token, password: newPassword },
        });
        assert(reset.status() === 200, `reset-password: got ${reset.status()}`);

        await login(page, GOOGLE_ONLY_EMAIL, newPassword);
        assert(
          !new URL(page.url()).pathname.startsWith("/login"),
          `the account could not sign in with its new password, still on ${page.url()}`,
        );
      } finally {
        await bare.dispose();
        await removeGoogleOnlyAccount(ctx);
      }
    },
  },

  {
    name: "handoff: email and password login still works",
    async run(ctx) {
      const { cfg, page, project } = ctx;
      await loginLandlord(page, project);
      const res = await ctx.context.request.get(`${cfg.baseUrl}/api/auth/session`);
      assert(res.status() === 200, `/api/auth/session: got ${res.status()}`);
      const body = (await res.json()) as { user?: { email?: string } } | null;
      assert(
        body?.user?.email === cfg.landlord.email,
        `the session belongs to ${body?.user?.email}, not to the seeded landlord`,
      );
    },
  },
];
