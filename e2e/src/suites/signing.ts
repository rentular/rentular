/**
 * Digital signing, driven end to end against the local Holosign stand-in.
 *
 * What these scenarios exist for: `apps/web` has no test runner, and Holosign
 * has no sandbox, so three properties of this feature were only ever checked at
 * the source or the type level. A pending account request surviving a brand new
 * session with no click (SIG-16), the thirty day decline lock being named
 * before any control that can decline it (SIG-17), and a lease agreement and a
 * key receipt each reaching `completed` and being served out of Rentular's own
 * storage (SIG-01, SIG-02). Here each one is an observed page and an observed
 * request instead.
 *
 * What they cannot prove is that Holosign behaves like `lib/holosignStub.ts`.
 * The stub encodes the pinned spec, which is the provider's own claim and not
 * verified behaviour; plan 22 does the one real run and records what stays
 * unverified.
 *
 * ## Why one browser project only
 *
 * A Holosign connection is one row per landlord, and all four browser projects
 * share the one seeded landlord. Running the flow four times would make the
 * projects race each other over that single row: one project's disconnect
 * would land in the middle of another's wait for an approval. So every case
 * below runs in `chromium-desktop` and is skipped elsewhere, which is also why
 * `TestCase.skip` takes the project.
 *
 * ## Nothing secret reaches the report
 *
 * Keys and webhook secrets are held in local variables for the length of one
 * case and never printed, never put in an assertion message and never written
 * to an artifact. Every API response body the cases read is kept for the leak
 * scan at the end of cases 2 and 4, and the scan asserts on the shape of a key
 * rather than on a key.
 *
 * One scan is narrower than it looks and the reason is worth keeping straight.
 * The page HTML is checked for `hsk_live_e2e_`, the prefix of every key the
 * stub issues, and not for the bare `hsk_live_`: `next-intl` serialises the
 * whole message catalogue into every page, and `signing.paste.fieldHint` tells
 * a landlord that a Holosign key "Starts with hsk_live_". That literal is
 * catalogue copy on every page of the app and says nothing about a stored key.
 * API response bodies carry no catalogue, so those are checked for the bare
 * prefix.
 */

import { randomBytes } from "node:crypto";
import type { BrowserContext, Locator, Page } from "playwright";
import type { E2eConfig, ProjectName } from "../lib/config";
import { requiresIdempotencyKey } from "../lib/holosignStub";
import { assert, TestFailure } from "../lib/report";
import { login, loginLandlord, open } from "../lib/session";
import type { TestCase, TestContext } from "../lib/testing";
import { withDb } from "./appHandoff";
import { dialog, firstLeaseId } from "./dashboardSweep";

/** The one project these cases run in. See the header. */
const ONLY_PROJECT: ProjectName = "chromium-desktop";

/**
 * How long to wait on the account-request poll worker. It is a once-a-minute
 * cron and the service additionally refuses to poll one request twice inside
 * fifty five seconds, so two minutes is the real worst case for a state that
 * only moves when the worker notices it.
 */
const POLL_WAIT_MS = 150_000;

/** How long a send, a webhook and a reconcile take to show up on the card. */
const SEND_WAIT_MS = 45_000;

/** The prefix of every key the stub issues. Never a real Holosign key. */
const STUB_KEY_PREFIX = "hsk_live_e2e_";

/** The hosts the browser may talk to: the web app, the API and nothing else. */
const ALLOWED_HOSTS = ["localhost", "127.0.0.1"];

/** English catalogue text the cases select by. */
const TEXT = {
  connectButton: "Connect signing account",
  connectConfirmAction: "Send the request",
  pending: "Waiting for your approval",
  connected: "Connected",
  declinedTitle: "You declined this connection",
  useOtherEmail: "Use a different email address",
  sendButton: "Send for signature",
  sendAgainButton: "Send again",
  agreementName: "Rental agreement",
  keyReceiptName: "Key receipt",
  statusDraft: "Not sent yet",
  statusSent: "Waiting for signatures",
  statusCompleted: "Signed by everyone",
  waitingToSend: "This document is ready and has not gone out yet",
  reconnectTitle: "Connect your signing account again",
  downloadButton: "Download the signed PDF",
  recipientsHeading: "Who will be asked to sign",
  directionIn: "Keys handed to the tenant",
} as const;

/**
 * The lock sentence in the confirmation, as the catalogue spells it.
 *
 * The plan asked for "30 days"; `signing.connect.connectConfirmBody` writes it
 * out as "thirty days", which is the string a landlord actually reads, so that
 * is what is asserted. Both halves are checked, because the sentence has to
 * name the Decline button as well as the length of the lock: a landlord who is
 * only told "thirty days" has not been told what triggers it.
 */
const LOCK_WORDS = ["thirty days", "Decline"];

interface StubLogEntry {
  method: string;
  path: string;
  status: number;
  idempotencyKey: string | null;
  idempotencyKeyType: string;
}

interface StubAccountRequest {
  id: string;
  email: string;
  status: string;
  expires_at: string;
  key_collected: boolean;
}

interface StubDocument {
  id: string;
  name: string;
  status: string;
}

interface SigningDocumentView {
  id: string;
  status: string;
}

interface SigningState {
  connectionState: string;
  clauses: Array<{ clauseId: string; verdict: string }>;
  particulars: Array<{
    key: string;
    kind: "text" | "date" | "choice" | "text_or_none";
    required: boolean;
    options: string[] | null;
    suggestion: string | null;
  }>;
  documents: {
    agreement: SigningDocumentView | null;
    keyReceipt: SigningDocumentView | null;
  };
}

interface ApiAnswer {
  status: number;
  text: string;
}

// ---------------------------------------------------------------------------
// The stand-in's control surface. Called from the test process, never from the
// browser: none of this is Holosign and the page must not know it exists.
// ---------------------------------------------------------------------------

async function control<T>(
  cfg: E2eConfig,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
): Promise<T> {
  const res = await fetch(`${cfg.holosignStubUrl}${path}`, {
    method,
    ...(body === undefined
      ? {}
      : { headers: { "Content-Type": "application/json" }, body: JSON.stringify(body) }),
  });
  if (!res.ok) {
    throw new TestFailure(`stub control ${method} ${path} answered ${res.status}`);
  }
  return (await res.json()) as T;
}

async function stubLog(cfg: E2eConfig): Promise<StubLogEntry[]> {
  const body = await control<{ log: StubLogEntry[] }>(cfg, "GET", "/__control/log");
  return body.log;
}

async function stubState(
  cfg: E2eConfig,
): Promise<{ accountRequests: StubAccountRequest[]; documents: StubDocument[] }> {
  return control(cfg, "GET", "/__control/state");
}

/**
 * A key the stub will accept, for the paste path.
 *
 * The provider's own collect call hands a key to Rentular and never to us, and
 * Holosign cannot provision a webhook secret at all, so the hidden paste API is
 * the only way a case can reach a connection that can verify a delivery. The
 * key is a test value and is never printed.
 */
async function mintKey(cfg: E2eConfig): Promise<string> {
  const body = await control<{ api_key: string }>(cfg, "POST", "/__control/keys");
  assert(body.api_key.startsWith(STUB_KEY_PREFIX), "the stub issued a key of an unexpected shape");
  return body.api_key;
}

function entriesFor(log: StubLogEntry[], method: string, pattern: RegExp): StubLogEntry[] {
  return log.filter((entry) => entry.method === method && pattern.test(entry.path));
}

/**
 * Every mutating call the spec requires an `Idempotency-Key` on carried one,
 * and it was a string. This runs at the end of every case that sends, because
 * the failure it guards against is a key that serialised to `[object Object]`
 * and silently collapsed every create onto one key.
 */
function assertIdempotencyKeys(log: StubLogEntry[]): void {
  for (const entry of log) {
    if (!requiresIdempotencyKey(entry.method, entry.path)) continue;
    assert(
      entry.idempotencyKeyType === "string",
      `${entry.method} ${entry.path} carried an Idempotency-Key of type ${entry.idempotencyKeyType}`,
    );
    const key = entry.idempotencyKey ?? "";
    assert(key.trim() !== "", `${entry.method} ${entry.path} carried an empty Idempotency-Key`);
    assert(
      key !== "[object Object]",
      `${entry.method} ${entry.path} carried a stringified object as its Idempotency-Key`,
    );
  }
}

// ---------------------------------------------------------------------------
// Rentular's own API, through the browser's session.
// ---------------------------------------------------------------------------

/**
 * Call the API as the page would: with the session cookie, and with the Origin
 * header the browser writes itself, which is the whole of the CSRF check (there
 * is no token header anywhere in this project).
 *
 * Every answer is pushed onto `bodies` so a case can scan afterwards for
 * anything key shaped that should never have left the server.
 */
async function api(
  ctx: TestContext,
  page: Page,
  method: "GET" | "POST",
  path: string,
  body?: unknown,
  bodies?: string[],
): Promise<ApiAnswer> {
  const answer = await page.evaluate(
    async (p: { base: string; method: string; path: string; body: string | null }) => {
      const res = await fetch(`${p.base}${p.path}`, {
        method: p.method,
        credentials: "include",
        ...(p.body === null
          ? {}
          : { headers: { "Content-Type": "application/json" }, body: p.body }),
      });
      return { status: res.status, text: await res.text() };
    },
    {
      base: ctx.cfg.apiUrl,
      method,
      path,
      body: body === undefined ? null : JSON.stringify(body),
    },
  );
  bodies?.push(answer.text);
  return answer;
}

function jsonOf<T>(answer: ApiAnswer, what: string): T {
  try {
    return JSON.parse(answer.text) as T;
  } catch {
    throw new TestFailure(`${what}: answer ${answer.status} was not JSON`);
  }
}

async function signingState(
  ctx: TestContext,
  page: Page,
  leaseId: string,
  bodies?: string[],
): Promise<SigningState> {
  const answer = await api(ctx, page, "GET", `/leases/${leaseId}/signing`, undefined, bodies);
  assert(answer.status === 200, `GET /leases/:id/signing answered ${answer.status}`);
  return jsonOf<{ data: SigningState }>(answer, "the signing state").data;
}

// ---------------------------------------------------------------------------
// Fixtures and a clean slate.
// ---------------------------------------------------------------------------

async function landlordUserId(cfg: E2eConfig): Promise<string> {
  return withDb(cfg, async (db) => {
    const [rows] = await db.query("SELECT id FROM users WHERE email = ?", [cfg.landlord.email]);
    const id = (rows as Array<{ id: string }>)[0]?.id;
    if (!id) throw new TestFailure(`no seeded landlord ${cfg.landlord.email} in the database`);
    return String(id);
  });
}

/**
 * Put the landlord back to "has never connected and has sent nothing".
 *
 * Three things, and each is needed by a different part of the flow:
 *
 * - the stub forgets its account requests, documents, issued keys and log
 * - the lease forgets its documents, so an open one left by an earlier case
 *   cannot turn this case's send into `DOCUMENT_IN_FLIGHT`
 * - the landlord forgets its account requests, because `disconnect` revokes
 *   the connection row and deliberately leaves the request rows alone: a
 *   pending or declined request from an earlier case would otherwise still be
 *   what the panel shows, and its thirty day lock would refuse the next ask
 *
 * The connection row itself is left where `disconnect` puts it, revoked with
 * its stored credentials deleted, which reads as `not_connected` and keeps the
 * webhook token stable.
 */
async function freshStart(ctx: TestContext, page: Page, leaseId: string): Promise<void> {
  await control(ctx.cfg, "POST", "/__control/reset");
  const ownerId = await landlordUserId(ctx.cfg);
  await withDb(ctx.cfg, async (db) => {
    await db.query("DELETE FROM lease_documents WHERE lease_id = ?", [leaseId]);
    await db.query("DELETE FROM holosign_account_requests WHERE owner_id = ?", [ownerId]);
  });
  const answer = await api(ctx, page, "POST", "/holosign/disconnect");
  assert(answer.status === 200, `POST /holosign/disconnect answered ${answer.status}`);
}

/**
 * A working connection whose deliveries the stand-in can sign.
 *
 * The account-request flow hands Rentular a key and no secret, and Holosign
 * cannot provision a receiver URL for a landlord at all, so the hidden paste
 * API is the only way to reach a connection that can verify a delivery. The
 * secret is generated here, lives in this one variable, and is handed to the
 * stand-in the way a landlord hands a receiver URL to a provider: once, on the
 * account, and never as part of a request.
 */
async function connectByPaste(
  ctx: TestContext,
  page: Page,
  bodies?: string[],
): Promise<{ webhookSecret: string; webhookUrl: string }> {
  const apiKey = await mintKey(ctx.cfg);
  const webhookSecret = randomBytes(24).toString("hex");
  const answer = await api(ctx, page, "POST", "/holosign/paste-key", { apiKey, webhookSecret });
  assert(answer.status === 200, `POST /holosign/paste-key answered ${answer.status}`);

  const endpoint = jsonOf<{ data: { url: string; configured: boolean } | null }>(
    await api(ctx, page, "GET", "/holosign/webhook-endpoint", undefined, bodies),
    "the webhook endpoint",
  ).data;
  assert(endpoint !== null, "a connected landlord has no webhook endpoint");
  assert(endpoint.configured, "the stored connection cannot verify a delivery");
  await control(ctx.cfg, "POST", "/__control/webhook", {
    webhookUrl: endpoint.url,
    webhookSecret,
  });
  return { webhookSecret, webhookUrl: endpoint.url };
}

// ---------------------------------------------------------------------------
// Waiting. Every wait reloads rather than trusting a refetch interval, so a
// case fails on the state and not on how often the card polls.
// ---------------------------------------------------------------------------

async function waitForText(
  page: Page,
  scope: Locator,
  needle: string,
  timeoutMs: number,
  what: string,
): Promise<void> {
  const deadline = Date.now() + timeoutMs;
  for (;;) {
    const text = (await scope.innerText().catch(() => "")) || "";
    if (text.includes(needle)) return;
    if (Date.now() >= deadline) {
      throw new TestFailure(`${what}: "${needle}" did not appear within ${timeoutMs / 1000}s`);
    }
    await page.waitForTimeout(3_000);
    await page.reload();
    await page.waitForLoadState("networkidle", { timeout: 5_000 }).catch(() => undefined);
  }
}

/**
 * The card a title belongs to.
 *
 * `Card` is the nearest ancestor with `rounded-2xl` (`components/ui/card.tsx`),
 * and `CardHeader`, `CardTitle` and `CardDescription` carry no such class, so
 * this reaches the whole card and not just its heading. Scoping matters: the
 * settings page is one `main` full of cards and a row of tab buttons, so a
 * question like "which buttons does this panel offer" is only answerable inside
 * the card itself.
 */
function cardWithTitle(page: Page, title: string): Locator {
  return page
    .getByText(title, { exact: true })
    .first()
    .locator('xpath=ancestor::div[contains(@class,"rounded-2xl")][1]');
}

/** The signing connection card on the settings page. */
function connectionCard(page: Page): Locator {
  return cardWithTitle(page, "Signing account");
}

/** One document row on the lease page, by the document's own name. */
function documentRow(page: Page, name: string): Locator {
  return page.getByRole("listitem").filter({ hasText: name }).first();
}

/** The whole signing block on the lease page, reconnect banner included. */
function signingCard(page: Page): Locator {
  return cardWithTitle(page, "Documents for signature");
}

async function openLease(page: Page, leaseId: string): Promise<void> {
  await open(page, `/leases/${leaseId}`);
  await documentRow(page, TEXT.agreementName).waitFor({ timeout: 20_000 });
}

async function openSigningSettings(page: Page): Promise<void> {
  await open(page, "/settings?tab=signing");
  await page.getByText("Signing account", { exact: true }).first().waitFor({ timeout: 20_000 });
}

// ---------------------------------------------------------------------------
// Filling the two dialogs.
// ---------------------------------------------------------------------------

/**
 * Answer every particular the state route lists, required or not.
 *
 * Driven by the state response rather than by a hardcoded list of Brussels
 * descriptors, so the case does not have to know which statute asks for what.
 * A plausible answer is given for each kind; the point of the case is the send,
 * not the wording.
 */
async function fillParticulars(
  panel: Locator,
  state: SigningState,
  ctx: TestContext,
): Promise<void> {
  for (const particular of state.particulars) {
    const id = `particular-${particular.key}`;

    if (particular.kind === "choice") {
      // A choice has no element carrying the bare id: the label points at it
      // and each option owns `<id>-<option>`. Looking for the bare id here
      // would quietly answer nothing and leave the send button disabled.
      const option = (particular.options ?? [])[0];
      if (!option) continue;
      const radio = panel.locator(`[id="${id}-${option}"]`);
      await radio.waitFor({ timeout: 10_000 });
      await radio.click();
      ctx.fields.push(`agreement particular: ${particular.key}=${option}`);
      continue;
    }

    const field = panel.locator(`[id="${id}"]`);
    if ((await field.count()) === 0) continue;

    if (particular.kind === "date") {
      // The id sits on the hidden native date input; the visible box is its
      // preceding sibling and takes the localized order (dd/mm/yyyy here).
      const visible = field.locator('xpath=preceding-sibling::input[@type="text"][1]');
      await visible.fill("15/01/2026");
      ctx.fields.push(`agreement particular: ${particular.key}`);
      continue;
    }

    await field.fill(particular.suggestion ?? "Teststraat 1, first floor, two bedrooms");
    ctx.fields.push(`agreement particular: ${particular.key}`);
  }
}

/**
 * Tick the first clause the dialog offers a control for.
 *
 * The dialog sorts void last and gives a void clause no control at all, so the
 * first switch always belongs to a clause this lease may carry. Which one it is
 * does not matter here; what matters is that a chosen clause rides along with
 * the send. `inventory_fixed_expert` opens a required name field when it is the
 * one picked, so that field is filled if it appears.
 */
async function tickOnePermittedClause(panel: Locator): Promise<void> {
  const toggles = panel.locator('[role="switch"]');
  assert((await toggles.count()) > 0, "the agreement dialog offers no clause toggle at all");
  await toggles.first().click();
  const expert = panel.locator("#clause-expert-name");
  if ((await expert.count()) > 0) await expert.fill("Bureau Van Dijck, expert");
}

/** Open the agreement dialog from its own row, fill it, and send. */
async function sendAgreementThroughDialog(
  ctx: TestContext,
  page: Page,
  state: SigningState,
  label: string,
): Promise<void> {
  await documentRow(page, TEXT.agreementName)
    .getByRole("button", { name: label })
    .click();
  const panel = dialog(page);
  await panel.getByText(TEXT.recipientsHeading).waitFor({ timeout: 15_000 });
  await fillParticulars(panel, state, ctx);
  await tickOnePermittedClause(panel);

  // Asserted rather than clicked into a timeout. A disabled send means an
  // answer the dialog still wants, and naming the dialog's own required marks
  // is the difference between a readable failure and fifteen silent seconds.
  const submit = panel.getByRole("button", { name: TEXT.sendButton });
  assert(
    await submit.isEnabled(),
    `the agreement dialog will not send: ${await unansweredRequired(panel)}`,
  );
  await submit.click();
  await panel.waitFor({ state: "hidden", timeout: 30_000 });
}

/** Which required fields of an open dialog are still empty, for a failure message. */
async function unansweredRequired(panel: Locator): Promise<string> {
  const empty = await panel.evaluate((root: Element) => {
    const out: string[] = [];
    for (const label of Array.from(root.querySelectorAll("label"))) {
      if (!label.textContent?.includes("*")) continue;
      const target = label.getAttribute("for");
      if (!target) continue;
      const field = root.querySelector(`[id="${target}"]`);
      if (field instanceof HTMLInputElement && field.value.trim() === "") {
        out.push(label.textContent.replace("*", "").trim());
      }
    }
    return out;
  });
  return empty.length > 0 ? `still empty: ${empty.join("; ")}` : "every marked field is answered";
}

// ---------------------------------------------------------------------------
// Leak scans.
// ---------------------------------------------------------------------------

/** No key the stub issued reached the page, and no key shape reached an API body. */
async function assertNoKeyLeak(pages: Page[], bodies: string[]): Promise<void> {
  for (const page of pages) {
    const html = await page.content();
    assert(
      !html.includes(STUB_KEY_PREFIX),
      `a key issued by the stand-in reached the page at ${page.url()}`,
    );
  }
  for (const body of bodies) {
    assert(!body.includes("hsk_live_"), "an API response body carried something key shaped");
  }
}

/** Nothing in this case talked to a host that is not the stack. */
function assertNoForeignHosts(hosts: Set<string>): void {
  const foreign = [...hosts].filter((host) => !ALLOWED_HOSTS.includes(host));
  assert(foreign.length === 0, `the browser reached ${foreign.join(", ")}, which is not the stack`);
}

function watchHosts(page: Page): Set<string> {
  const hosts = new Set<string>();
  page.on("request", (request) => {
    try {
      // A blob: or data: URL resolves to an empty hostname. Those never leave
      // the browser, so they are not a host this case reached.
      const host = new URL(request.url()).hostname;
      if (host !== "") hosts.add(host);
    } catch {
      // Not a URL with a host at all, so not a request off the box either.
    }
  });
  return hosts;
}

// ---------------------------------------------------------------------------
// The cases.
// ---------------------------------------------------------------------------

/**
 * Connect through the UI and confirm, leaving the panel in `pending`.
 *
 * Shared by the three connect cases, so each of them starts from the same
 * observed state rather than from whatever the case before it happened to
 * leave behind.
 */
async function connectThroughUi(page: Page): Promise<void> {
  await page.getByRole("button", { name: TEXT.connectButton }).click();
  const confirm = dialog(page);
  await confirm.waitFor({ timeout: 15_000 });
  await confirm.getByRole("button", { name: TEXT.connectConfirmAction }).click();
  await confirm.waitFor({ state: "hidden", timeout: 20_000 });
}

function signingCase(name: string, run: (ctx: TestContext) => Promise<void>): TestCase {
  return {
    name: `signing: ${name}`,
    // The connection is one row per landlord and the four projects share one
    // seeded landlord, so the flow runs once. See the header comment.
    skip: (cfg, project) => cfg.remote || !cfg.holosignStubUrl || project !== ONLY_PROJECT,
    run,
  };
}

export const signingTests: TestCase[] = [
  signingCase("the lock is named before anything is sent", async (ctx) => {
    const { page } = ctx;
    await loginLandlord(page, ctx.project);
    // The settings page first: a cached session only adds cookies, so the page
    // is still about:blank and an API call from it would have no Origin.
    await openSigningSettings(page);
    const leaseId = await firstLeaseId(ctx);
    await freshStart(ctx, page, leaseId);
    await page.reload();

    await page.getByRole("button", { name: TEXT.connectButton }).waitFor({ timeout: 20_000 });
    await page.getByRole("button", { name: TEXT.connectButton }).click();

    const confirm = dialog(page);
    await confirm.waitFor({ timeout: 15_000 });
    const copy = await confirm.innerText();
    for (const word of LOCK_WORDS) {
      assert(
        copy.includes(word),
        `the confirmation does not name "${word}" before the landlord can send the request`,
      );
    }

    // The decisive half: the landlord has been told about the lock and the
    // provider has not been asked for anything yet.
    const before = entriesFor(await stubLog(ctx.cfg), "POST", /^\/api\/v1\/account-requests$/);
    assert(
      before.length === 0,
      `${before.length} account requests had already reached the provider when the lock was named`,
    );

    await confirm.getByRole("button", { name: TEXT.connectConfirmAction }).click();
    await confirm.waitFor({ state: "hidden", timeout: 20_000 });
    await waitForText(page, connectionCard(page), TEXT.pending, 20_000, "the connect panel");

    const after = entriesFor(await stubLog(ctx.cfg), "POST", /^\/api\/v1\/account-requests$/);
    assert(after.length === 1, `confirming sent ${after.length} account requests, expected 1`);
  }),

  signingCase("a pending request survives a fresh session", async (ctx) => {
    const { page, cfg } = ctx;
    const bodies: string[] = [];
    await loginLandlord(page, ctx.project);
    // The settings page first: a cached session only adds cookies, so the page
    // is still about:blank and an API call from it would have no Origin.
    await openSigningSettings(page);
    const leaseId = await firstLeaseId(ctx);
    await freshStart(ctx, page, leaseId);
    await page.reload();
    await page.getByRole("button", { name: TEXT.connectButton }).waitFor({ timeout: 20_000 });
    await connectThroughUi(page);

    await waitForText(page, connectionCard(page), TEXT.pending, 20_000, "the connect panel");
    const shown = await connectionCard(page).innerText();
    assert(
      shown.includes(cfg.landlord.email),
      "the pending panel does not say which address was asked",
    );

    // A brand new context with its own cookie jar, signed in through the login
    // page again: nothing of the first session's state can reach it, so what it
    // renders came from the stored row.
    const browser = page.context().browser();
    assert(browser !== null, "the test context has no browser to open a second context on");
    const second: BrowserContext = await browser.newContext({ locale: "en-US", timezoneId: "Europe/Brussels" });
    second.setDefaultTimeout(15_000);
    await second.addInitScript("globalThis.__name = (f) => f");
    const freshPage = await second.newPage();
    try {
      await login(freshPage, cfg.landlord.email, cfg.landlord.password);
      await openSigningSettings(freshPage);
      const freshText = await connectionCard(freshPage).innerText();
      assert(
        freshText.includes(TEXT.pending),
        "a brand new session does not show the pending request",
      );
      assert(
        freshText.includes(cfg.landlord.email),
        "a brand new session does not say which address was asked",
      );

      const requests = (await stubState(cfg)).accountRequests;
      assert(requests.length === 1, `the provider holds ${requests.length} requests, expected 1`);
      await control(cfg, "POST", `/__control/account-requests/${requests[0].id}/approve`);

      // Only the once-a-minute poll worker can notice an approval: there is no
      // webhook for one, which is the whole of SIG-16.
      await waitForText(
        freshPage,
        connectionCard(freshPage),
        TEXT.connected,
        POLL_WAIT_MS,
        "the connect panel after an approval",
      );

      const collections = entriesFor(
        await stubLog(cfg),
        "POST",
        /^\/api\/v1\/account-requests\/[^/]+\/key$/,
      );
      assert(
        collections.length === 1,
        `the key was collected ${collections.length} times, expected exactly 1`,
      );

      await api(ctx, freshPage, "GET", "/holosign/connection", undefined, bodies);
      await assertNoKeyLeak([page, freshPage], bodies);
    } finally {
      await second.close().catch(() => undefined);
    }
  }),

  signingCase("a decline is shown with its lock", async (ctx) => {
    const { page, cfg } = ctx;
    const bodies: string[] = [];
    await loginLandlord(page, ctx.project);
    // The settings page first: a cached session only adds cookies, so the page
    // is still about:blank and an API call from it would have no Origin.
    await openSigningSettings(page);
    const leaseId = await firstLeaseId(ctx);
    await freshStart(ctx, page, leaseId);
    await page.reload();
    await page.getByRole("button", { name: TEXT.connectButton }).waitFor({ timeout: 20_000 });
    await connectThroughUi(page);
    await waitForText(page, connectionCard(page), TEXT.pending, 20_000, "the connect panel");

    const requests = (await stubState(cfg)).accountRequests;
    assert(requests.length === 1, `the provider holds ${requests.length} requests, expected 1`);
    await control(cfg, "POST", `/__control/account-requests/${requests[0].id}/decline`);

    await waitForText(
      page,
      connectionCard(page),
      TEXT.declinedTitle,
      POLL_WAIT_MS,
      "the connect panel after a decline",
    );

    // The date the panel prints has to be the stored one, so the landlord is
    // never told an address is free while Holosign still holds it.
    const status = jsonOf<{ data: { lockedUntil: string | null } }>(
      await api(ctx, page, "GET", "/holosign/connection", undefined, bodies),
      "the connection status",
    ).data;
    assert(status.lockedUntil !== null, "a declined request stored no locked-until date");
    const locked = new Date(status.lockedUntil);
    const printed = [
      String(locked.getUTCDate()).padStart(2, "0"),
      String(locked.getUTCMonth() + 1).padStart(2, "0"),
      locked.getUTCFullYear(),
    ].join("/");
    const card = await connectionCard(page).innerText();
    assert(card.includes(printed), `the declined panel does not print the lock's end (${printed})`);

    // The one thing a locked address leaves a landlord: another address.
    const buttons = connectionCard(page).getByRole("button");
    const labels = (await buttons.allInnerTexts()).map((label) => label.trim()).filter(Boolean);
    assert(
      labels.length === 1 && labels[0] === TEXT.useOtherEmail,
      `the declined panel offers ${JSON.stringify(labels)}, expected only "${TEXT.useOtherEmail}"`,
    );
  }),

  signingCase("an agreement reaches completed and is served by Rentular", async (ctx) => {
    const { page, cfg } = ctx;
    const bodies: string[] = [];
    const hosts = watchHosts(page);
    await loginLandlord(page, ctx.project);
    // The settings page first: a cached session only adds cookies, so the page
    // is still about:blank and an API call from it would have no Origin.
    await openSigningSettings(page);
    const leaseId = await firstLeaseId(ctx);
    await freshStart(ctx, page, leaseId);
    const { webhookSecret, webhookUrl } = await connectByPaste(ctx, page, bodies);

    await openLease(page, leaseId);
    const state = await signingState(ctx, page, leaseId, bodies);
    assert(state.connectionState === "connected", `the lease reads ${state.connectionState}`);
    await sendAgreementThroughDialog(ctx, page, state, TEXT.sendButton);

    const row = documentRow(page, TEXT.agreementName);
    await waitForText(page, row, TEXT.statusSent, SEND_WAIT_MS, "the agreement row");

    const afterSend = await stubLog(cfg);
    const creates = entriesFor(afterSend, "POST", /^\/api\/v1\/documents$/).filter(
      (entry) => entry.status === 201,
    );
    const sends = entriesFor(afterSend, "POST", /^\/api\/v1\/documents\/[^/]+\/send$/);
    assert(creates.length === 1, `the provider received ${creates.length} creates, expected 1`);
    assert(sends.length === 1, `the provider received ${sends.length} sends, expected 1`);
    assertIdempotencyKeys(afterSend);

    const documents = (await stubState(cfg)).documents;
    assert(documents.length === 1, `the provider holds ${documents.length} documents, expected 1`);
    const delivery = await control<{ delivered: boolean; status: number | null }>(
      cfg,
      "POST",
      `/__control/documents/${documents[0].id}/complete`,
      { webhookUrl, webhookSecret },
    );
    assert(
      delivery.delivered,
      `the signed completion was refused by the receiver (status ${delivery.status})`,
    );

    await waitForText(page, row, TEXT.statusCompleted, SEND_WAIT_MS, "the agreement row");

    // The signed PDF comes out of Rentular's own storage, never a provider URL.
    const download = page.waitForResponse(
      (res) => res.url().includes(`/signing/`) && res.url().endsWith("/pdf"),
      { timeout: 20_000 },
    );
    await row.getByRole("button", { name: TEXT.downloadButton }).click();
    const res = await download;
    assert(res.status() === 200, `the signed PDF answered ${res.status()}`);
    assert(
      new URL(res.url()).origin === new URL(cfg.apiUrl).origin,
      `the signed PDF came from ${new URL(res.url()).origin}, not from Rentular's API`,
    );
    const type = res.headers()["content-type"] ?? "";
    assert(type.includes("application/pdf"), `the signed PDF was served as ${type}`);
    const bytes = await res.body();
    assert(
      bytes.subarray(0, 5).toString("latin1") === "%PDF-",
      "the downloaded body does not start with %PDF-",
    );

    await assertNoKeyLeak([page], bodies);
    assertNoForeignHosts(hosts);
  }),

  signingCase("a key receipt is sent on its own", async (ctx) => {
    const { page, cfg } = ctx;
    const bodies: string[] = [];
    await loginLandlord(page, ctx.project);
    // The settings page first: a cached session only adds cookies, so the page
    // is still about:blank and an API call from it would have no Origin.
    await openSigningSettings(page);
    const leaseId = await firstLeaseId(ctx);
    await freshStart(ctx, page, leaseId);
    const { webhookSecret, webhookUrl } = await connectByPaste(ctx, page, bodies);

    await openLease(page, leaseId);
    await documentRow(page, TEXT.keyReceiptName)
      .getByRole("button", { name: TEXT.sendButton })
      .click();

    const panel = dialog(page);
    await panel.getByText(TEXT.recipientsHeading).waitFor({ timeout: 15_000 });
    await panel.getByLabel(TEXT.directionIn).click();
    await panel.getByLabel("What it opens").first().fill("Front door, three point lock");
    await panel.getByRole("button", { name: "Add a key" }).click();
    await panel.getByLabel("What it opens").nth(1).fill("Letterbox");
    await panel.getByLabel("How many").nth(1).fill("2");
    await panel.getByRole("button", { name: "Add a meter reading" }).click();
    await panel.getByLabel("Meter", { exact: true }).fill("Electricity, meter 541448");
    await panel.getByLabel("Reading", { exact: true }).fill("014527");
    ctx.fields.push("key receipt: two keys, one meter");
    await panel.getByRole("button", { name: TEXT.sendButton }).click();
    await panel.waitFor({ state: "hidden", timeout: 30_000 });

    const row = documentRow(page, TEXT.keyReceiptName);
    await waitForText(page, row, TEXT.statusSent, SEND_WAIT_MS, "the key receipt row");

    const documents = (await stubState(cfg)).documents;
    assert(documents.length === 1, `the provider holds ${documents.length} documents, expected 1`);
    const delivery = await control<{ delivered: boolean; status: number | null }>(
      cfg,
      "POST",
      `/__control/documents/${documents[0].id}/complete`,
      { webhookUrl, webhookSecret },
    );
    assert(delivery.delivered, `the completion was refused (status ${delivery.status})`);
    await waitForText(page, row, TEXT.statusCompleted, SEND_WAIT_MS, "the key receipt row");

    // The two documents are independent: a signed receipt says nothing about an
    // agreement that was never drawn up.
    const agreement = await documentRow(page, TEXT.agreementName).innerText();
    assert(
      agreement.includes(TEXT.statusDraft),
      `the agreement row reads "${agreement.replace(/\s+/g, " ").trim()}" after a key receipt was signed`,
    );
    const state = await signingState(ctx, page, leaseId, bodies);
    assert(
      state.documents.agreement === null,
      "the lease grew an agreement document while only a key receipt was sent",
    );
    assertIdempotencyKeys(await stubLog(cfg));
  }),

  signingCase("a void clause has no control", async (ctx) => {
    const { page } = ctx;
    await loginLandlord(page, ctx.project);
    // The settings page first: a cached session only adds cookies, so the page
    // is still about:blank and an API call from it would have no Origin.
    await openSigningSettings(page);
    const leaseId = await firstLeaseId(ctx);
    await freshStart(ctx, page, leaseId);
    await connectByPaste(ctx, page);

    await openLease(page, leaseId);
    const state = await signingState(ctx, page, leaseId);
    const voided = state.clauses.filter((clause) => clause.verdict === "void");
    assert(voided.length > 0, "this lease reports no void clause, so the case proves nothing");

    await documentRow(page, TEXT.agreementName)
      .getByRole("button", { name: TEXT.sendButton })
      .click();
    const panel = dialog(page);
    await panel.getByText("Optional clauses").waitFor({ timeout: 15_000 });

    // Two counts, together, are the whole claim. Every void clause is named and
    // judged, so the landlord can see it exists and why, and the number of
    // controls equals the number of clauses this lease may carry: no checkbox,
    // no disabled stand-in and nothing to click through for the rest.
    const allowed = state.clauses.filter((clause) => clause.verdict !== "void");
    const switches = await panel.locator('[role="switch"]').count();
    assert(
      switches === allowed.length,
      `the dialog offers ${switches} clause toggles for ${allowed.length} clauses this lease may carry`,
    );
    const verdicts = await panel.getByText("Not allowed on this lease").count();
    assert(
      verdicts === voided.length,
      `the dialog marks ${verdicts} clauses as not allowed, but the state route reports ${voided.length}`,
    );
    const unavailable = await panel.getByText("Not available on this lease").count();
    assert(unavailable === 1, "the void clauses are not set apart under their own heading");
    ctx.fields.push(
      `clauses: ${allowed.length} offered, ${voided.length} void (${voided
        .map((clause) => clause.clauseId)
        .join(", ")})`,
    );
  }),

  signingCase("a dead key asks to reconnect and the document then goes out unchanged", async (ctx) => {
    const { page, cfg } = ctx;
    const bodies: string[] = [];
    await loginLandlord(page, ctx.project);
    // The settings page first: a cached session only adds cookies, so the page
    // is still about:blank and an API call from it would have no Origin.
    await openSigningSettings(page);
    const leaseId = await firstLeaseId(ctx);
    await freshStart(ctx, page, leaseId);
    const { webhookSecret, webhookUrl } = await connectByPaste(ctx, page, bodies);

    await openLease(page, leaseId);
    const state = await signingState(ctx, page, leaseId, bodies);

    // The key stops working between the connect and the send, which is exactly
    // what a landlord revoking the platform at Holosign looks like from here.
    // The reset also forgets where deliveries go, so that is set again below;
    // the secret Rentular stored survives, because a paste with no secret
    // leaves the stored verification material alone.
    await control(cfg, "POST", "/__control/reset");
    await sendAgreementThroughDialog(ctx, page, state, TEXT.sendButton);

    const card = signingCard(page);
    await waitForText(page, card, TEXT.reconnectTitle, SEND_WAIT_MS, "the signing card");
    const copy = (await card.innerText()).replace(/\s+/g, " ");
    for (const word of ["failed", "error", "try again"]) {
      assert(
        !new RegExp(word, "i").test(copy),
        `a dead key reads as a send failure: the card says "${word}"`,
      );
    }

    const row = documentRow(page, TEXT.agreementName);
    const rowText = await row.innerText();
    assert(
      rowText.includes(TEXT.waitingToSend),
      `the agreement row reads "${rowText.replace(/\s+/g, " ").trim()}" instead of the waiting copy`,
    );
    assert(
      (await row.getByRole("button", { name: TEXT.sendAgainButton }).count()) === 1,
      "the stored document offers no send again control",
    );

    const before = await signingState(ctx, page, leaseId, bodies);
    assert(before.documents.agreement !== null, "the dead key threw the stored document away");
    const storedId = before.documents.agreement.id;

    // A fresh key, and then the row's own control: not the dialog, because the
    // document is already written and must go out byte for byte unchanged.
    const apiKey = await mintKey(cfg);
    const pasted = await api(ctx, page, "POST", "/holosign/paste-key", { apiKey }, bodies);
    assert(pasted.status === 200, `POST /holosign/paste-key answered ${pasted.status}`);
    await control(cfg, "POST", "/__control/webhook", { webhookUrl, webhookSecret });
    await openLease(page, leaseId);
    await documentRow(page, TEXT.agreementName)
      .getByRole("button", { name: TEXT.sendAgainButton })
      .click();
    await waitForText(
      page,
      documentRow(page, TEXT.agreementName),
      TEXT.statusSent,
      SEND_WAIT_MS,
      "the agreement row after a reconnect",
    );

    // The send before the reconnect and the send after it are one document and
    // one idempotency key: the refused create and the accepted one carry the
    // same `-1-create`, so the provider's own dedupe still protects the resend.
    const log = await stubLog(cfg);
    const createCalls = entriesFor(log, "POST", /^\/api\/v1\/documents$/);
    assert(createCalls.length >= 1, "no create reached the provider after the reconnect");
    const keys = new Set(createCalls.map((entry) => entry.idempotencyKey));
    assert(
      keys.size === 1,
      `the creates carried ${keys.size} different idempotency keys, expected one`,
    );
    const createKey = createCalls[0].idempotencyKey ?? "";
    assert(
      createKey.endsWith("-1-create"),
      `the create key is "${createKey}", which is not the first attempt's create key`,
    );
    const accepted = createCalls.filter((entry) => entry.status === 201);
    assert(accepted.length === 1, `${accepted.length} creates were accepted, expected exactly 1`);
    assertIdempotencyKeys(log);

    const after = await signingState(ctx, page, leaseId, bodies);
    assert(after.documents.agreement !== null, "the lease lost its agreement document");
    assert(
      after.documents.agreement.id === storedId,
      "the resend wrote a second agreement document instead of sending the stored one",
    );
    assert(
      (await dialog(page).count()) === 0,
      "the resend opened the send dialog instead of using the stored bytes",
    );
  }),

  signingCase("two simultaneous sends make one document", async (ctx) => {
    const { page, cfg } = ctx;
    const bodies: string[] = [];
    await loginLandlord(page, ctx.project);
    // The settings page first: a cached session only adds cookies, so the page
    // is still about:blank and an API call from it would have no Origin.
    await openSigningSettings(page);
    const leaseId = await firstLeaseId(ctx);
    await freshStart(ctx, page, leaseId);
    await connectByPaste(ctx, page);

    await openLease(page, leaseId);
    const state = await signingState(ctx, page, leaseId, bodies);

    // One body, answered twice. The guard is the unique index on the lease's
    // open slot, so the race has to be run rather than reasoned about.
    const particulars: Record<string, string> = {};
    for (const particular of state.particulars) {
      if (particular.kind === "choice") {
        particulars[particular.key] = (particular.options ?? ["individual"])[0];
      } else if (particular.kind === "date") {
        particulars[particular.key] = "2026-01-15";
      } else {
        particulars[particular.key] =
          particular.suggestion ?? "Teststraat 1, first floor, two bedrooms";
      }
    }

    const answers = await page.evaluate(
      async (p: { base: string; leaseId: string; body: string }) => {
        const call = async () => {
          const res = await fetch(`${p.base}/leases/${p.leaseId}/signing/agreement`, {
            method: "POST",
            credentials: "include",
            headers: { "Content-Type": "application/json" },
            body: p.body,
          });
          return { status: res.status, text: await res.text() };
        };
        return Promise.all([call(), call()]);
      },
      {
        base: cfg.apiUrl,
        leaseId,
        body: JSON.stringify({ clauseIds: [], particulars }),
      },
    );
    bodies.push(...answers.map((answer) => answer.text));

    const statuses = answers.map((answer) => answer.status).sort((a, b) => a - b);
    assert(
      statuses[0] === 200 && statuses[1] === 409,
      `two simultaneous sends answered ${statuses.join(" and ")}, expected 200 and 409`,
    );
    const refused = answers.find((answer) => answer.status === 409);
    assert(refused !== undefined, "neither simultaneous send was refused");
    const code = jsonOf<{ code?: string }>(refused, "the refused send").code;
    assert(
      code === "DOCUMENT_IN_FLIGHT",
      `the refused send answered code ${String(code)}, expected DOCUMENT_IN_FLIGHT`,
    );

    const log = await stubLog(cfg);
    const creates = entriesFor(log, "POST", /^\/api\/v1\/documents$/);
    const sends = entriesFor(log, "POST", /^\/api\/v1\/documents\/[^/]+\/send$/);
    assert(creates.length === 1, `the provider received ${creates.length} creates, expected 1`);
    assert(sends.length === 1, `the provider received ${sends.length} sends, expected 1`);
    assertIdempotencyKeys(log);
    await assertNoKeyLeak([page], bodies);
  }),
];
