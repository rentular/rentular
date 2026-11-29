# Phase 13: Google sign-in inside the Android app - Pattern Map

**Mapped:** 2026-11-29
**Files analyzed:** 27 (19 new, 8 modified)
**Analogs found:** 22 / 27 (13 exact, 9 role-match or partial, 5 with no reasonable analog)

**Design variant mapped:** claim-primary (D-20 to D-25). The code is delivered by a polled
`POST /api/app-handoff/claim` keyed on a device-held verifier. The App Link is an accelerator that
only dismisses the Custom Tab. Patterns below are mapped for that design, not for the
App-Link-primary flow the research recommended.

---

## File Classification

| New/Modified File | New/Mod | Role | Data Flow | Closest Analog | Match |
|-------------------|---------|------|-----------|----------------|-------|
| `packages/db/src/schema/appHandoffCodes.ts` | new | model | CRUD | `packages/db/src/schema/apiTokens.ts` | exact |
| `packages/db/src/schema/index.ts` | mod | barrel | n/a | itself | exact |
| `packages/db/sql/app-handoff-codes.sql` | new | migration | DDL | `packages/db/sql/formal-notice.sql` | exact |
| `packages/shared/src/appHandoff.ts` | new | utility (pure) | transform | `packages/shared/src/constants/appVersion.ts` + `packages/shared/src/validation/index.ts` | role-match |
| `packages/shared/src/index.ts` (and `package.json` exports) | mod | barrel / config | n/a | itself | exact |
| `apps/web/app/api/app-handoff/start/route.ts` | new | route handler | request-response (redirect out) | `apps/api/src/routes/bankConnections.ts:185-200` + `apps/api/src/lib/bankOAuthState.ts` | partial (wrong framework) |
| `apps/web/app/api/app-handoff/return/route.ts` | new | route handler | request-response (HTML + mint) | `apps/api/src/routes/landlordActions.ts` + `apps/api/src/routes/auth.ts:77-125` | partial |
| `apps/web/app/api/app-handoff/claim/route.ts` | new | route handler | polling request-response | `apps/api/src/routes/inbound.ts:20-75` | **partial, weakest** |
| `apps/web/app/api/app-handoff/exchange/route.ts` | new | route handler | form-POST to session | inner half: `apps/web/lib/auth.ts:45-79`; outer half: **none** | partial |
| `apps/web/lib/auth.ts` | mod | config / provider registry | n/a | itself (`:15`, `:25`, `:35`, `:45-79`) | exact |
| `apps/web/app/(auth)/login/page.tsx` | mod | component (client) | event-driven | itself (`:40`, `:246`, `:252`, `:265`) | exact |
| `apps/web/app/app/social-signin/page.tsx` | new | page (sentinel) | request-response | `apps/web/app/download/page.tsx` | role-match |
| `apps/web/public/.well-known/assetlinks.json` | new | static config | file-I/O | **none** | **no analog** |
| `apps/web/messages/en/common.json` | mod | i18n config | n/a | existing `auth.appLoginHint` key | exact |
| `apps/web/messages/nl/common.json` | mod | i18n config | n/a | same | exact |
| `apps/web/messages/fr/common.json` | mod | i18n config | n/a | same | exact |
| `apps/web/messages/de/common.json` | mod | i18n config | n/a | same | exact |
| `apps/web/middleware.ts` | verify (probably no change) | middleware | request-response | itself | exact |
| `android-app/.../Handoff.kt` | new | utility (pure Kotlin) | transform | `android-app/.../ServerUrl.kt` | exact |
| `android-app/app/src/test/.../HandoffTest.kt` | new | test | n/a | `android-app/app/src/test/.../ServerUrlTest.kt` | exact |
| `android-app/.../HandoffClient.kt` (claim poller) | new | network client | polling request-response | `android-app/.../VersionClient.kt` | near-exact (GET only, needs POST) |
| `android-app/.../HandoffActivity.kt` (trampoline) | new | activity | event-driven | `android-app/.../ServerSetupActivity.kt` | role-match only |
| `android-app/.../MainActivity.kt` | mod | activity | event-driven | itself | exact |
| `android-app/.../ServerPrefs.kt` | mod | store | file-I/O | itself (`KEY_CLEAR_WEBVIEW` + `consumeWebViewClear`) | exact |
| `android-app/app/src/main/AndroidManifest.xml` | mod | config | n/a | itself (`ServerSetupActivity` block) | exact |
| `android-app/app/build.gradle.kts` | mod | config | n/a | itself (dependencies block) | exact |
| `apps/api/src/__tests__/appHandoff.test.ts` | new | test | n/a | `apps/api/src/lib/__tests__/apiTokens.test.ts` | exact |
| `apps/api/src/__tests__/appHandoffDdl.test.ts` | new | test | file-I/O | `apps/api/src/__tests__/formalNoticeDdl.test.ts` | exact |
| `apps/api/src/__tests__/assetlinks.test.ts` | new | test | file-I/O | `formalNoticeDdl.test.ts` + `i18n-completeness.test.ts` | exact |
| `e2e/src/suites/appHandoff.ts` + `e2e/src/run.ts` | new + mod | test | request-response | `e2e/src/suites/auth.ts` + `e2e/src/lib/session.ts` | exact structure |

---

## The one classification question the prompt asked: hash at rest or not

Three single-use-credential tables exist. They disagree, and the disagreement is not an accident.

| Table | Stored form | Column | TTL | Source |
|-------|-------------|--------|-----|--------|
| `password_reset_tokens` | **plaintext** | `token varchar(255)` unique | 1 hour | `packages/db/src/schema/users.ts:50-57` |
| `lease_reply_tokens` | **plaintext** | `token varchar(40)` unique | none (revocable) | `packages/db/src/schema/leaseReplyTokens.ts` |
| `api_tokens` | **peppered SHA-256 hex** | `token_hash char(64)` unique index | optional | `packages/db/src/schema/apiTokens.ts` |

**Follow `api_tokens`.** D-23 requires hashing at rest in `char(64)` with a unique index, which is
exactly `apiTokens.tokenHash`. Do **not** copy `passwordResetTokens` or `leaseReplyTokens`: both
keep the credential in the clear, and both predate the phase-11 hashed-credential convention.

The one deliberate divergence from `api_tokens`: **no pepper** (D-23). `api_tokens` peppers because
those tokens are long lived and the pepper machinery (`requireApiTokenPepper`, fail-closed on a
short `API_TOKEN_PEPPER`) lives in `apps/api`. `apps/web` has no pepper machinery and no such env
var, and a 256-bit value with a 60-second TTL has no preimage risk. If the reviewer wants a pepper
anyway, copy `apps/api/src/lib/apiTokens.ts:56-62` verbatim rather than inventing a second scheme.

---

## Pattern Assignments

### `packages/db/src/schema/appHandoffCodes.ts` (model, CRUD)

**Analog:** `packages/db/src/schema/apiTokens.ts` (whole file, 35 lines). Read it once; it is the
complete template.

**Imports and table shape** (`apiTokens.ts:1-10`, then `:11-35`):

```typescript
import {
  mysqlTable,
  varchar,
  char,
  timestamp,
  mysqlEnum,
  uniqueIndex,
  index,
} from "drizzle-orm/mysql-core";
import { users } from "./users";

// Personal Access Tokens for the external API. Only the SHA-256+pepper hash is
// stored here; the plaintext rtl_ token is shown to the user exactly once and
// is never persisted (T-11-01). The unique hash index gives O(1) verification
// on the Bearer path (RESEARCH Pattern 1).
export const apiTokens = mysqlTable(
  "api_tokens",
  {
    id: varchar("id", { length: 36 }).primaryKey().notNull(),
    userId: varchar("user_id", { length: 255 })
      .notNull()
      .references(() => users.id, { onDelete: "cascade" }),
    name: varchar("name", { length: 120 }).notNull(),
    tokenHash: char("token_hash", { length: 64 }).notNull(),
    scope: mysqlEnum("scope", ["read", "write"]).notNull().default("read"),
    expiresAt: timestamp("expires_at"),
    lastUsedAt: timestamp("last_used_at"),
    revokedAt: timestamp("revoked_at"),
    createdAt: timestamp("created_at").defaultNow().notNull(),
  },
  (table) => ({
    tokenHashIdx: uniqueIndex("api_tokens_hash_idx").on(table.tokenHash),
    userIdx: index("api_tokens_user_idx").on(table.userId),
  }),
);
```

Copy exactly: the `varchar(36)` id, the `users.id` FK with `onDelete: "cascade"`, `char(64)` for the
hash, the `uniqueIndex` on the hash, the explanatory header comment that states what is **not**
stored, the `(table) => ({...})` index callback, and the trailing comma on the closing paren.

Do **not** copy `mysqlEnum`. Research is right that `provider` must be `varchar(32)`: MariaDB enum
values can only be appended LAST by restating the whole list (see the DDL analog below), so an enum
would make adding a fourth provider a production ALTER.

**Barrel export** (`packages/db/src/schema/index.ts`, append one line at the end, after
`export * from "./paymentManualMarks";`):

```typescript
export * from "./appHandoffCodes";
```

---

### `packages/db/sql/app-handoff-codes.sql` (migration, hand-written DDL)

**Analog:** `packages/db/sql/formal-notice.sql` (header style) and `packages/db/sql/indexation-alerts.sql`
(shorter header). Note the standing rule: hand-written additive DDL only, applied by the operator on
m1. Never `drizzle-kit push`, `pnpm db:push`, `pnpm db:generate` or `turbo db:generate`.

**Header comment pattern to copy** (`formal-notice.sql:1-13`):

```sql
-- Registered formal notice of default (aangetekende ingebrekestelling):
-- the landlord's postal address for the sender block of the letter, the
-- tenant's optional correspondence address for the addressee block, and the
-- communications enum value used to log a posted notice.
-- Apply to the `rentular` MariaDB after a `mysqldump rentular` backup.
-- Idempotent: safe to run more than once.
--
-- Hand-written on purpose: `drizzle-kit push` throws
-- `TypeError: reading 'checkConstraint'` while introspecting this MariaDB, and
-- `db:generate` replays a stale 0000 baseline (phantom CREATE TABLE and
-- unrelated ALTER TABLE statements against tables that already exist).
--
-- Verify the enum before and after with:
--   SHOW COLUMNS FROM communications LIKE 'type';
```

Four load-bearing elements: (1) a prose paragraph saying what the change is for, (2) the literal
sentence "Apply to the `rentular` MariaDB after a `mysqldump rentular` backup", (3) "Idempotent:
safe to run more than once" plus the reason the file is hand-written, (4) a `-- Verify ... with:`
footer carrying the exact `SHOW`/`SELECT` the operator runs afterwards.

**Idempotency idiom** (`indexation-alerts.sql:7-9`): every statement carries `IF NOT EXISTS`.

```sql
ALTER TABLE users
  ADD COLUMN IF NOT EXISTS whatsapp_number VARCHAR(32) CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci NULL,
  ADD COLUMN IF NOT EXISTS indexation_alerts_enabled TINYINT(1) NOT NULL DEFAULT 1;
```

Both existing files are `ALTER TABLE` only; **neither creates a table**, so `CREATE TABLE IF NOT
EXISTS` is new ground in this repo. Two things to carry over from the `ALTER` files anyway:
explicit `CHARACTER SET utf8mb4 COLLATE utf8mb4_unicode_ci` on every string column (both files do it
on every single column, and the FK to `users.id` will be rejected with errno 150 if the collations
differ), and the research's explicit `DEFAULT CURRENT_TIMESTAMP` on `expires_at` to suppress
MariaDB's implicit `ON UPDATE CURRENT_TIMESTAMP` on the first TIMESTAMP column.

**Guard test:** `apps/api/src/__tests__/formalNoticeDdl.test.ts` exists specifically to stop the
hand-written SQL drifting from the Drizzle schema. Copy its approach (below).

---

### `packages/shared/src/appHandoff.ts` (utility, pure logic)

**Analog:** `packages/shared/src/constants/appVersion.ts` (35 lines) is the closest thing: a small
pure module whose whole reason to exist is that both `apps/api` and the Android app must agree on it,
with a doc comment that explains the cross-tier contract and the deploy ordering.

```typescript
/**
 * Version numbers shared by the API and the Android app.
 *
 * The Android app asks rentular.com for these values (GET /api/v1/app/version)
 * before it shows anything, and refuses to run when its own versionCode is below
 * REQUIRED_APP_VERSION, or when a self-hosted server does not run the same
 * RENTULAR_VERSION as rentular.com.
 */
export const RENTULAR_VERSION = "1.0.0";
```

**Zod + pure-predicate pattern** (`packages/shared/src/validation/index.ts:1-30`): regex-based
schemas as module-level consts, then plain exported functions beside them.

```typescript
import { z } from "zod";

// Belgian structured communication: +++XXX/XXXX/XXXXX+++
export const structuredCommunicationSchema = z
  .string()
  .regex(
    /^\+{3}\d{3}\/\d{4}\/\d{5}\+{3}$/,
    "Invalid structured communication format"
  );

export function generateStructuredCommunication(reference: number): string {
```

That is the shape for `hex64Schema`, `isHex64`, `HANDOFF_CODE_TTL_MS`, `HANDOFF_COOKIE_NAME`,
`HANDOFF_PROVIDERS`, and `verifyChallenge`.

**RISK, flagged for the planner (no analog, and a real bundling hazard):**
`packages/shared/src` imports **zero** node builtins today (verified by grep: no `node:` import
anywhere in the package), and `packages/shared/src/index.ts` is a flat
`export * from "./types/index"; export * from "./validation/index"; export * from "./constants/index";`
that client components pull from (`import { PropertyType } from "@rentular/shared"`). Putting
`createHash` from `node:crypto` behind that barrel puts a node builtin into the browser bundle.

The package already has the mechanism to avoid it. `packages/shared/package.json`:

```json
  "exports": {
    ".": "./src/index.ts",
    "./constants": "./src/constants/index.ts",
    "./types": "./src/types/index.ts",
    "./validation": "./src/validation/index.ts"
  },
```

Add `"./appHandoff": "./src/appHandoff.ts"` and do **not** re-export it from `src/index.ts`, or keep
`sha256hex` out of `packages/shared` entirely and duplicate it in the two server call sites. The
planner must pick one; silently adding it to the root barrel is the failure mode.

---

### `apps/web/app/api/app-handoff/{start,return,claim,exchange}/route.ts` (route handlers)

**The honest finding first.** `apps/web` contains exactly **one** route handler, and it is two lines:

```typescript
// apps/web/app/api/auth/[...nextauth]/route.ts
import { handlers } from "@/lib/auth";

export const { GET, POST } = handlers;
```

There is no `NextResponse`-returning handler, no `cookies()` write, no Zod-at-the-boundary, no rate
limit, and no `signIn` call outside a client component anywhere in `apps/web`. **Four new route
handlers have no same-framework analog.** The planner should expect to invent the house style for
Next route handlers in this phase, and should lift the *behavioural* patterns from `apps/api`
(listed per file below) rather than from the web app.

#### `start/route.ts` (route handler, request-response, redirects out to the provider)

**Behavioural analog:** the Ponto Connect consent start in `apps/api/src/routes/bankConnections.ts`
(around `:185-200`), which is the only existing OAuth round trip in the codebase. It validates
input, signs a short-TTL state, and redirects to the provider:

```typescript
const state = await signOAuthState({ ownerId: userId, institutionId, model });
```

**State-parking analog:** `apps/api/src/lib/bankOAuthState.ts:1-26` for the doc-comment style that
names the threat each parameter closes, plus the 10-minute TTL that matches the challenge cookie
window in D-23.

```typescript
/**
 * JWT helper for OAuth state tokens used by Phase 9 bank-connection flow.
 *
 * The state token is the CSRF + replay defense on the Ponto Connect OAuth
 * callback (T-09-02-01, T-09-02-06). It MUST be signed with AUTH_SECRET and
 * carry a short TTL so that:
 *   - the redirect attacker cannot forge a callback (HS256 signature gate)
 *   - a replay attack is bounded by the 10-minute exp window
 *   - each consent request gets a unique nonce
 */
const ALG = "HS256";
const TTL = "10m";
```

Note the difference the planner must not blur: Ponto carries its state in a **signed JWT in the
`state` query parameter**. D-07 forbids that here (NextAuth owns `state`), so the challenge goes in
an httpOnly cookie instead. Copy the comment discipline and the TTL, not the transport.

**Provider allow-list:** copy the shape from `apps/api/src/lib/landlordActionToken.ts:20-22`, a
module-level array beside the union type, checked before use:

```typescript
export type LandlordAction = "paid" | "wait" | "remind" | "off" | "hold" | "unpaid";

const ACTIONS: LandlordAction[] = ["paid", "wait", "remind", "off", "hold", "unpaid"];
```

#### `return/route.ts` (route handler, mints the code, renders the interstitial)

**Mint-and-store analog:** `apps/api/src/routes/auth.ts:93-106` (the `/forgot-password` body). This
is the house pattern for "generate 32 random bytes as hex, clear any prior row for this subject,
insert with an explicit `expires`":

```typescript
const token = randomBytes(32).toString("hex");
const expires = new Date(Date.now() + 60 * 60 * 1000);

await db.delete(passwordResetTokens).where(eq(passwordResetTokens.userId, user.id));
await db.insert(passwordResetTokens).values({
  id: crypto.randomUUID(),
  userId: user.id,
  token,
  expires,
});
```

Copy: `randomBytes(32).toString("hex")`, `new Date(Date.now() + ttl)`, `crypto.randomUUID()` for the
`id`, and the delete-then-insert ordering. Change: store `sha256hex(code)` in `codeHash`, not the
plaintext (see the hash-at-rest section above), and make the TTL 60 seconds.

**Public HTML endpoint analog:** `apps/api/src/routes/landlordActions.ts`. Its header comment is the
model for documenting a public, token-authenticated endpoint:

```typescript
/**
 * Public one-click endpoints for the late-payment landlord email. Each link in
 * that email carries a signed token (see lib/landlordActionToken). No login is
 * required: the token is the authentication. Actions are idempotent.
 * ...
 * Mounted at /api/v1/landlord-action (public: not behind requireAuth; GET, so
 * the CSRF middleware does not apply).
 */
```

It renders with `return c.html(html);` (`:114`) and builds anchors with an `esc()` helper and inline
styles (`:336`, `:341`). That is the interstitial's nearest relative.

**Gap, no analog:** `landlordActions.ts` sets **no** response headers at all (grep for
`Cache-Control` across `apps/api/src` and `apps/web` returns nothing on these paths). The
`Cache-Control: no-store`, `Pragma: no-cache` and `Referrer-Policy: no-referrer` headers that D-23
and the security model require are new in this codebase. The planner must write them from scratch
and should make them a review checkpoint, because there is no existing file to copy them from and
nothing will fail if they are forgotten.

#### `claim/route.ts` (route handler, polled, THE load-bearing leg under D-20)

**No analog exists.** Nothing in this codebase is polled by the Android app for a pending
server-side result. `VersionClient` does a one-shot GET; BullMQ handles everything else
asynchronously server side. This is the riskiest new file in the phase and it is the one the whole
feature now depends on.

**Closest behavioural analog:** `apps/api/src/routes/inbound.ts:1-75`. It is a public POST whose
only credential is a secret in the request, compared in constant time, with a per-client rate limit
and a cheap refusal. Four things to lift:

```typescript
/**
 * Public on purpose (not behind requireAuth): the secret is the
 * authentication, compared in constant time. Without INBOUND_WEBHOOK_SECRET
 * the endpoint answers 404. Bodies above 12 MB are refused, and each client
 * address gets a fixed number of calls per minute.
 */

/** Constant-time comparison of the presented secret against the configured one. */
export function secretMatches(presented: string | undefined, expected: string | undefined): boolean {
  if (!presented || !expected) return false;
  const a = crypto.createHash("sha256").update(presented).digest();
  const b = crypto.createHash("sha256").update(expected).digest();
  return crypto.timingSafeEqual(a, b);
}
```

Note the idiom: hash both sides first so `timingSafeEqual` always gets equal-length buffers. That is
exactly what the challenge comparison in the consume algorithm needs, and it is the house form of
`timingSafeEqual` (the other instance, `apps/api/src/lib/apiTokens.ts:160-168`, guards the length
explicitly instead).

#### `exchange/route.ts` (route handler, form POST to a session cookie)

**Inner half (the `authorize` body) analog:** `apps/web/lib/auth.ts:46-78`, the existing Credentials
provider. Copy its refusal discipline: every failure is a bare `return null` with no distinguishing
information and no logging.

```typescript
providers.push(
  Credentials({
    name: "Email",
    credentials: {
      email: { label: "Email", type: "email" },
      password: { label: "Password", type: "password" },
    },
    async authorize(credentials) {
      if (!credentials?.email || !credentials?.password) return null;

      const email = String(credentials.email).trim().toLowerCase();
      const password = String(credentials.password);
      if (password.length < 10) return null;

      const result = await db
        .select()
        .from(users)
        .where(eq(users.email, email))
        .limit(1);

      const user = result[0];
      if (!user?.passwordHash) return null;

      const valid = await bcrypt.compare(password, user.passwordHash);
      if (!valid) return null;

      return {
        id: user.id,
        name: user.name,
        email: user.email,
        image: user.image,
      };
    },
  })
);
```

The return shape `{ id, name, email, image }` is exactly what the consume algorithm's step 8 must
return, so MOB-03 falls out of the email-canonical `jwt` callback at `:107-130` with no new code.

**Outer half (server-side `signIn` in a route handler, try/catch on `AuthError`): no analog.** The
only `signIn` call sites in `apps/web` are client-side (`apps/web/app/(auth)/login/page.tsx:3`
imports it from `next-auth/react`). `signIn` is exported from `apps/web/lib/auth.ts:81` but never
imported anywhere server side. The planner writes this from the research's version-exact beta.30
shapes, not from an in-repo example.

**Single-use gate, no analog:** every existing consume path is read-then-delete in two statements
(`apps/api/src/routes/auth.ts:139-151`), which has a race window. D-23 requires delete-first with an
`affectedRows === 1` check. The nearest existing `affectedRows` read is
`apps/api/src/lib/apiTokens.ts:187-199`:

```typescript
  const result = (await getDb()
    .update(apiTokens)
    .set({ revokedAt: new Date() })
    .where(
      and(
        eq(apiTokens.id, tokenId),
        eq(apiTokens.userId, userId),
        isNull(apiTokens.revokedAt),
      ),
    )) as Array<{ affectedRows?: number }>;

  return (result?.[0]?.affectedRows ?? 0) > 0;
```

Copy the cast and the `result?.[0]?.affectedRows ?? 0` access exactly: that is how this Drizzle and
mysql2 combination surfaces the row count, and getting it wrong silently disables the single-use
gate.

---

### Rate limiting (D-23: 5/user/min on mint, 10/IP/min on exchange)

**There is no reusable helper.** Two independent implementations exist, neither shared, and neither
reachable from `apps/web`.

**Per-IP in-memory window** (`apps/api/src/routes/inbound.ts:21, 31-58`). This is the one to copy,
because `apps/web` has no `ioredis` dependency (verified: `apps/web/package.json` dependencies are
`@auth/drizzle-adapter`, radix, `@rentular/db`, `@rentular/shared`, bcrypt, drizzle-orm, next,
next-auth, next-intl, next-themes, react, sonner, tailwind helpers, zod. No redis, no ioredis).

```typescript
const RATE_LIMIT_PER_MINUTE = Number(process.env.INBOUND_RATE_LIMIT) || 120;

const hits = new Map<string, { windowStart: number; count: number }>();

function clientKey(c: Context): string {
  return (
    c.req.header("cf-connecting-ip") ||
    c.req.header("x-real-ip") ||
    c.req.header("x-forwarded-for")?.split(",")[0]?.trim() ||
    "unknown"
  );
}

function rateLimited(key: string, now = Date.now()): boolean {
  const entry = hits.get(key);
  if (!entry || now - entry.windowStart >= 60_000) {
    hits.set(key, { windowStart: now, count: 1 });
    if (hits.size > 10_000) {
      for (const [k, v] of hits) if (now - v.windowStart >= 60_000) hits.delete(k);
    }
    return false;
  }
  entry.count++;
  return entry.count > RATE_LIMIT_PER_MINUTE;
}

/** Test hook: start every test with an empty rate-limit table. */
export function resetInboundRateLimit(): void {
  hits.clear();
}
```

Copy all four parts: the env-var-with-default limit, the header precedence in `clientKey` (Caddy is
in front of PM2, so `x-forwarded-for` is the one that matters here, and `cf-connecting-ip` is
present because of the Cloudflare email worker), the `hits.size > 10_000` opportunistic sweep, and
the exported `reset...` test hook. In Next, `clientKey` reads from
`request.headers.get("x-forwarded-for")` instead of a Hono context. In-memory is sound here because
web runs as a single PM2 process on m1; say so in a comment, because it stops being true the day
anyone adds a second instance.

**Per-subject Redis window** (`apps/api/src/lib/apiTokenGuards.ts:36-66`) is the better pattern on
paper and the one to copy if the planner decides to add `ioredis` to `apps/web`. Note its
fail-open decision and the `Retry-After` header:

```typescript
// INCR + EXPIRE per token per minute. Fails open on any Redis error: availability
// is preferred over strict limiting for a per-user token (accepted in the threat
// register, T-11-07b); the audit log still records the call.
export const bearerRateLimit = createMiddleware(async (c, next) => {
  const limit = Number(process.env.API_TOKEN_RATE_LIMIT_PER_MINUTE) || 120;
  const windowStart = Math.floor(Date.now() / 60000);
  const key = `api_token_rl:${tokenId}:${windowStart}`;
  try {
    const redis = getRedis();
    const count = await redis.incr(key);
    if (count === 1) await redis.expire(key, 60);
    if (count > limit) {
      const secondsLeft = Math.ceil(60 - ((Date.now() / 1000) % 60));
      c.header("Retry-After", String(secondsLeft));
      return c.json({ error: "Rate limit exceeded" }, 429);
    }
  } catch (err) {
    console.error("[ApiTokens] rate limit check failed (fail open):", err);
  }
  await next();
});
```

For the mint limit, fail-open is the wrong default (it is a credential-minting endpoint, not a read
path), so if this pattern is used the planner must invert that comment and say why.

---

### `apps/web/lib/auth.ts` (config, provider registry) MODIFY

**Analog:** itself. Append the new provider after the existing `providers.push(Credentials({...}))`
block that ends at `:79`, before the `NextAuth({...})` call at `:81`. The env-gated pushes at `:15`,
`:25` and `:35` are the pattern for conditional registration; the new provider is unconditional
(MOB-07's hiding comes from provider registration, not from the handoff).

The three facts in this file the plan depends on, all already true, none needing a change:

```typescript
  pages: {
    signIn: "/login",      // :100 - the built-in sign-in page is never rendered
    error: "/login",
  },
  session: { strategy: "jwt" },   // :103-105
  callbacks: {
    async jwt({ token, user, account }) {   // :107 - email-canonical, reached identically
      if (user) {                           //        from any provider, so MOB-03 is free
        token.id = user.id!;
        token.email = user.email!;
        token.provider = account?.provider;
```

and the origin guard that contains provider injection at `/start`:

```typescript
    async redirect({ url, baseUrl }) {   // :158-162
      if (url.startsWith("/")) return `${baseUrl}${url}`;
      if (new URL(url).origin === baseUrl) return url;
      return baseUrl;
    },
```

---

### `apps/web/app/(auth)/login/page.tsx` (component, client) MODIFY

**Analog:** itself. Three exact edit sites.

**UA detection** (`:20-22` and `:38-42`). Note the existing comment is about to become wrong for the
canonical origin and must be updated, not left:

```tsx
  // Inside the Android app (a WebView), social logins (Google/Facebook/Twitter)
  // are blocked by the providers, so we hide them and show only email/password.
  const [isApp, setIsApp] = useState(false);

  useEffect(() => {
    if (typeof navigator !== "undefined") {
      setIsApp(/RentularApp/i.test(navigator.userAgent));
    }
  }, []);
```

**Hint gate** (`:246`) and **social block gate** (`:252`):

```tsx
        {isApp && (mode === "login" || mode === "register") && (
          <p className="mt-4 text-center text-xs text-[hsl(var(--muted-foreground))]">
            {t("appLoginHint")}
          </p>
        )}

        {mode !== "reset" && !isApp && (
```

**Button handlers** (`:265`, `:272`, `:279`). Hand-written, one per provider, not a loop over
`getProviders()`, which is why the new `app-handoff` provider cannot leak into the UI:

```tsx
              <button
                onClick={() => signIn("google", { callbackUrl: redirectTo })}
                className="flex w-full items-center justify-center gap-3 rounded-lg border border-[hsl(var(--border))] px-4 py-3 text-sm font-medium transition-colors hover:bg-[hsl(var(--muted))]"
              >
                <GoogleIcon />
                {t("continueWithGoogle")}
              </button>
```

All three must route through the sentinel path when the second UA token is present. Note the
same-origin-only guard already in this file (`:26-35`), which is the local precedent for refusing a
hostile redirect target and the style to match when validating anything URL-shaped:

```tsx
  const redirectTo =
    callbackUrl &&
    callbackUrl.startsWith("/") &&
    !callbackUrl.startsWith("//") &&
    !callbackUrl.startsWith("/\\")
      ? callbackUrl
      : "/properties";
```

---

### `apps/web/middleware.ts` (middleware) VERIFY, probably no change

**Research claim checked against the actual matcher. Both halves confirmed.**

```typescript
export const config = {
  matcher: ["/((?!api|_next|_vercel|.*\\..*).*)"],
};
```

1. Everything under `/api/` is skipped by the `(?!api…)` negative lookahead. The four handoff
   endpoints are therefore not gated. **Confirmed.**
2. `/.well-known/assetlinks.json` is also skipped, by the `.*\\..*` clause (the path contains a dot).
   **Confirmed**, and it matters: an App Link verification fetch redirected to `/login` fails
   verification outright.

**Two things the planner must decide, which the research did not raise:**

- `/app/social-signin` **is** matched and is **not** in `publicPatterns`
  (`/^\/$/, /^\/login$/, /^\/register$/, /^\/privacy$/, /^\/terms$/, /^\/accept-invitation$/, /^\/download$/, /^\/help(\/.*)?$/`).
  A signed-out user who reaches it is redirected to `/login?callbackUrl=/app/social-signin`. That is
  benign and arguably correct, but it is a behaviour, not an accident, and should be written down.
- `/app/auth/handoff`, the App Link path, has the same property. When the App Link does not fire
  (which under D-21 and D-22 is a supported state, not an error) a browser loads that URL and gets
  bounced to `/login`. Decide deliberately: either add it to `publicPatterns` with a real page that
  says "return to the Rentular app", or accept the `/login` bounce. Under the claim-primary design
  the sign-in still completes either way, which is the point of D-20.

---

### `apps/web/public/.well-known/assetlinks.json` (static config) NO ANALOG

`apps/web/public/` contains `brand/`, `rentular.apk` and `rentular.png`. No `.well-known` directory,
no JSON, and no dot-directory of any kind has ever been served from `public/` in this repo. The
nearest in-repo precedent for a generated static route is `apps/web/app/robots.ts` and
`apps/web/app/sitemap.ts`, which are a different mechanism entirely (Next metadata routes) and would
put the file at the wrong path.

Treat "Next serves `public/.well-known/` at the root" as unverified in this deployment and make the
`curl` check from research RQ6 a task, not an afterthought.

---

### Locale files (i18n config) MODIFY, all four

**Analog:** the existing `auth` block. Current `auth.*` keys in `apps/web/messages/en/common.json`:
`loginSubtitle, continueWithGoogle, continueWithFacebook, continueWithTwitter, termsNotice,
emailPlaceholder, passwordPlaceholder, confirmPasswordPlaceholder, passwordsDoNotMatch,
passwordRequirement, passwordTooShort, signIn, createAccount, sendResetLink, noAccount,
forgotPassword, backToLogin, orContinueWith, invalidCredentials, registrationFailed, resetEmailSent,
setNewPassword, resetPasswordSuccess, resetTokenMissing, appLoginHint`.

`auth.appLoginHint` is the closest sibling to the new strings (F5 expired, F9 failed, the "returning
to the app" interstitial copy, the F1 no-browser notice). Parity across `en`, `nl`, `fr`, `de` is
enforced by `apps/api/src/__tests__/i18n-completeness.test.ts`, which flattens all four files and
compares key sets, so every new key goes into all four in the same commit.

Reminder for the interstitial: it is server-rendered HTML outside `next-intl`, so its copy needs a
deliberate decision about where the strings live. There is no existing server-rendered,
multi-language HTML page in `apps/web`. `apps/api/src/routes/landlordActions.ts` solves the same
problem with hand-rolled per-language string maps keyed by a `lang` parameter, which is the only
in-repo precedent.

---

### `android-app/.../Handoff.kt` (utility, pure Kotlin) EXACT ANALOG

**Analog:** `android-app/app/src/main/java/com/rentular/app/ServerUrl.kt`. D-28 requires the same
property it already has (plain Kotlin, JVM unit testable, no `android.*`), and it states that
requirement in its own doc comment.

```kotlin
package com.rentular.app

import java.net.URI
import java.net.URISyntaxException
import java.util.Locale

enum class NormalizeError { HTTPS_REQUIRED, INVALID }

sealed class NormalizeResult {
    data class Ok(val origin: String) : NormalizeResult()
    data class Err(val reason: NormalizeError) : NormalizeResult()
}

/**
 * Server address handling. Plain Kotlin on java.net.URI so it runs in JVM unit
 * tests. An origin here is always "https://host" or "https://host:port", without
 * a trailing slash.
 */
object ServerUrl {
    const val CANONICAL_ORIGIN = "https://www.rentular.com"
    private const val CANONICAL_DOMAIN = "rentular.com"
    private const val VERSION_PATH = "/api/v1/app/version"
    private const val HTTPS_PORT = 443
    private val IPV4 = Regex("""^\d{1,3}(\.\d{1,3}){3}$""")

    /** True for rentular.com itself, with or without www. */
    fun isCanonical(origin: String): Boolean {
        val uri = parse(origin) ?: return false
        if (uri.scheme?.lowercase(Locale.ROOT) != "https") return false
        val host = uri.host?.lowercase(Locale.ROOT) ?: return false
        return effectivePort(uri.port) == HTTPS_PORT &&
            (host == CANONICAL_DOMAIN || host == "www.$CANONICAL_DOMAIN")
    }

    fun versionUrl(origin: String): String = origin + VERSION_PATH

    private fun parse(value: String): URI? = try {
        URI(value)
    } catch (e: URISyntaxException) {
        null
    }
}
```

Copy: the `object` singleton, private `const val` paths, `private val` triple-quoted `Regex` for
validators, a `sealed class` result with `data class Ok`/`Err` where a reason matters, one-line KDoc
per public function, `?: return false` early exits, `lowercase(Locale.ROOT)` on every comparison, and
a private `parse` that swallows the exception and returns null. `Handoff.kt` gets
`challengeFor(verifier)` on `java.security.MessageDigest`, a `SecureRandom` verifier generator,
`handoffProvider(origin, url)`, `codeFromAppLink(url)`, and the `exchangeUrl`/`exchangeBody`/`startUrl`
builders, all in that style.

`Handoff.kt` must use `java.security.MessageDigest` and hand-rolled hex, never `android.util.Base64`
(not on the JVM test classpath) and never `java.util.Base64` (API 26+ against `minSdk = 21`).
`ServerUrl.kt` imports nothing outside `java.*`; keep that property.

### `android-app/app/src/test/.../HandoffTest.kt` (test) EXACT ANALOG

**Analog:** `android-app/app/src/test/java/com/rentular/app/ServerUrlTest.kt`.

```kotlin
package com.rentular.app

import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

class ServerUrlTest {

    private fun ok(origin: String) = NormalizeResult.Ok(origin)
    private val invalid = NormalizeResult.Err(NormalizeError.INVALID)

    @Test
    fun normalizeAddsHttpsWhenNoSchemeIsGiven() {
        assertEquals(ok("https://example.be"), ServerUrl.normalize("example.be"))
    }

    @Test
    fun normalizeDropsPathQueryAndFragmentButKeepsAnUnusualPort() {
        assertEquals(ok("https://x.be:8443"), ServerUrl.normalize("https://x.be:8443/some/path?q=1#f"))
    }
}
```

JUnit 4 (`junit:junit:4.13.2`, already in `testImplementation`), one `@Test` per behaviour, sentence
shaped camelCase method names, private helper constructors for expected values at the top of the
class. No new test dependency is needed. The cross-language SHA-256 vector test goes here and in
`apps/api/src/__tests__/appHandoff.test.ts` with the same literal verifier and expected hex.

### `android-app/.../HandoffClient.kt` (network client, claim polling) NEAR-EXACT ANALOG

**Analog:** `android-app/app/src/main/java/com/rentular/app/VersionClient.kt`. This is the claim
poller's template, and under D-20 the claim poller is the load-bearing leg, so follow it closely.

```kotlin
/** Fetches /api/v1/app/version off the main thread and answers on the main thread. */
object VersionClient {
    private const val TIMEOUT_MS = 8_000
    private const val MAX_BODY_CHARS = 16_384

    private val executor = Executors.newCachedThreadPool()
    private val mainThread = Handler(Looper.getMainLooper())

    fun fetch(url: String, onResult: (FetchResult) -> Unit) {
        executor.execute {
            val result = fetchBlocking(url)
            mainThread.post { onResult(result) }
        }
    }

    private fun fetchBlocking(url: String): FetchResult {
        var connection: HttpURLConnection? = null
        return try {
            connection = (URL(url).openConnection() as HttpURLConnection).apply {
                requestMethod = "GET"
                connectTimeout = TIMEOUT_MS
                readTimeout = TIMEOUT_MS
                useCaches = false
                setRequestProperty("Accept", "application/json")
            }
            when (val status = connection.responseCode) {
                in 200..299 -> parse(readBody(connection))
                404 -> FetchResult.NotFound
                else -> {
                    android.util.Log.i(TAG, "Version check $url answered HTTP $status")
                    FetchResult.Unreachable
                }
            }
        } catch (e: IOException) {
            FetchResult.Unreachable
        } catch (e: RuntimeException) {
            FetchResult.Unreachable
        } finally {
            connection?.disconnect()
        }
    }

    private const val TAG = "RentularVersion"
}
```

Copy: the `object` with a `newCachedThreadPool` plus a main-`Looper` `Handler` so callbacks land on
the UI thread, `TIMEOUT_MS` on both `connectTimeout` and `readTimeout`, `useCaches = false`, the
bounded `readBody` with `MAX_BODY_CHARS`, a `when` on `responseCode` with an explicit arm per status
the caller cares about (the claim endpoint needs a `204` arm, which is where this analog's `404`
branch goes), separate `IOException` and `RuntimeException` catches both collapsing to one result
type, `finally { connection?.disconnect() }`, and `org.json.JSONObject` parsing inside a
`JSONException` catch.

**Three deltas the planner must write (not in the analog):** `requestMethod = "POST"` with
`doOutput = true` and a JSON body written to `outputStream` (VersionClient is GET only, so there is
no POST idiom in the Android code at all); a backoff schedule for the poll; and the absolute rule
that the verifier never reaches `android.util.Log`. Note `VersionClient` does log the URL on an
unexpected status (`android.util.Log.i(TAG, "Version check $url answered HTTP $status")`). Copying
that line verbatim into the claim client would put the verifier in logcat if the verifier is ever in
the URL. It must not be, per D-23, but the log line is the trap, so say so.

### `android-app/.../HandoffActivity.kt` (trampoline activity) ROLE-MATCH ONLY

`ServerSetupActivity.kt` is the only non-launcher activity and it is a full-UI screen. There is no
no-UI, `noHistory`, `Theme.NoDisplay` trampoline anywhere in the app, and no `autoVerify` intent
filter. Manifest-wise the `ServerSetupActivity` block is the shape to extend:

```xml
        <activity
            android:name=".ServerSetupActivity"
            android:windowSoftInputMode="adjustResize"
            android:exported="false" />
```

Note the new activity is `android:exported="true"` (it receives an external intent), which is the
opposite of every existing non-launcher activity in this manifest. That inversion is correct here and
deserves a comment, because `exported="true"` on a new activity is exactly what a reviewer should
stop on.

The manifest already has what the plan needs on the transport side: `android:usesCleartextTraffic="false"`
on `<application>`, and `MainActivity` is `android:launchMode="singleTop"`.

### `android-app/.../MainActivity.kt` (activity) MODIFY

**Analog:** itself. Five exact edit sites, all verified against the current file.

**UA token** (inside the `webView.settings.apply` block):

```kotlin
            userAgentString = "$userAgentString RentularApp/${BuildConfig.VERSION_NAME}"
```

**URL interception** (`shouldOverrideUrlLoading`). The sentinel branch goes **before** the
`isInApp` branch, and must be gated on `ServerUrl.isCanonical(origin)` per F6:

```kotlin
            override fun shouldOverrideUrlLoading(
                view: WebView,
                request: WebResourceRequest
            ): Boolean {
                val url = request.url
                val scheme = url.scheme ?: ""
                if (scheme == "mailto" || scheme == "tel" || scheme == "intent" || scheme == "sms") {
                    runCatching { startActivity(Intent(Intent.ACTION_VIEW, url)) }
                    return true
                }
                // Keep the chosen server inside the app; send everything else to
                // the phone's browser.
                return if (ServerUrl.isInApp(origin, url.toString())) {
                    false
                } else {
                    runCatching { startActivity(Intent(Intent.ACTION_VIEW, url)) }
                    true
                }
            }
```

Note the house idiom `runCatching { startActivity(...) }`, which is also the F1 handling for
`CustomTabsIntent.launchUrl` throwing `ActivityNotFoundException`.

**History clearing** (`onPageFinished`), reused so the exchange POST leaves the back stack:

```kotlin
            override fun onPageFinished(view: WebView?, url: String?) {
                swipe.isRefreshing = false
                if (clearHistoryOnNextPage && url != null && url != "about:blank") {
                    clearHistoryOnNextPage = false
                    webView.clearHistory()
                }
                lastLoadedAt = System.currentTimeMillis()
                CookieManager.getInstance().flush()
            }
```

**`onNewIntent`.** The handoff branch goes before `reloadIfServerChanged()` and returns early,
following the existing `ACTION_CHANGE_SERVER` precedent:

```kotlin
    override fun onNewIntent(intent: Intent) {
        super.onNewIntent(intent)
        setIntent(intent)
        if (intent.action == ACTION_CHANGE_SERVER) {
            openServerSetup()
            return
        }
        reloadIfServerChanged()
    }
```

**`onResume`.** This is where the claim poll hooks in under D-20. The existing method is already a
`when` over mutually exclusive resume states with early returns, so the claim check slots in as
another arm and must not disturb the gate ordering:

```kotlin
    override fun onResume() {
        super.onResume()
        if (!::webView.isInitialized) return
        if (reloadIfServerChanged()) return
        if (gateRunning) return

        val now = System.currentTimeMillis()
        when {
            // A blocking screen: check again, the user may have fixed it.
            !gateAllowed -> runGate(keepWebVisible = false)
            now - lastGateOkAt > GATE_RECHECK_MS -> runGate(keepWebVisible = true)
            else -> reloadIfStale()
        }
    }
```

**The stale-UA bug the research flagged** is real, confirmed in the current file.
`reloadIfServerChanged()` reassigns `origin` and reloads but never touches `webView.settings.userAgentString`:

```kotlin
    /** Switches to a newly chosen server. Returns true when the server changed. */
    private fun reloadIfServerChanged(): Boolean {
        if (!::webView.isInitialized) return false
        val stored = ServerPrefs.origin(this) ?: return false
        if (stored == origin) return false
        origin = stored
        webLoaded = false
        pendingWebState = null
        gateAllowed = false
        webView.stopLoading()
        webView.loadUrl("about:blank")
        runGate(keepWebVisible = false)
        return true
    }
```

Extract the UA assignment into a helper and call it here as well.

### `android-app/.../ServerPrefs.kt` (store) MODIFY

**Analog:** itself. The pending-verifier storage (F10: survive process death) copies the existing
one-shot-flag pattern exactly. `KEY_CLEAR_WEBVIEW` plus `consumeWebViewClear` is the template for
`consumePendingHandoff`:

```kotlin
object ServerPrefs {
    private const val FILE = "rentular"
    private const val KEY_ORIGIN = "server_origin"
    private const val KEY_CLEAR_WEBVIEW = "clear_webview_pending"

    private fun prefs(context: Context): SharedPreferences =
        context.applicationContext.getSharedPreferences(FILE, Context.MODE_PRIVATE)

    /** True once after [clearWebData]; the caller then clears cache and history. */
    fun consumeWebViewClear(context: Context): Boolean {
        val p = prefs(context)
        if (!p.getBoolean(KEY_CLEAR_WEBVIEW, false)) return false
        p.edit().remove(KEY_CLEAR_WEBVIEW, false).apply()
        return true
    }
}
```

(The real line is `p.edit().remove(KEY_CLEAR_WEBVIEW).apply()`; read it at the source before
copying.) Copy the single `FILE` constant, the `KEY_` prefix naming, the private `prefs()` accessor
on `applicationContext`, and read-then-remove-then-return consume semantics. Add the verifier plus a
`started_at` millis under the same file. Note `switchTo` already wipes web data on a server change;
the pending handoff should be cleared there too, since a verifier minted against one origin is
meaningless on another.

### `android-app/app/build.gradle.kts` (config) MODIFY

**Analog:** itself, the dependencies block at the end.

```kotlin
dependencies {
    implementation("androidx.core:core-ktx:1.13.1")
    implementation("androidx.appcompat:appcompat:1.7.0")
    implementation("androidx.swiperefreshlayout:swiperefreshlayout:1.1.0")
    implementation("androidx.webkit:webkit:1.11.0")

    testImplementation("junit:junit:4.13.2")
}
```

Add `implementation("androidx.browser:browser:1.10.0")` in the alphabetical androidx run, before
`webkit`. Also in this file: `versionCode = 3` with the comment "Keep versionCode equal to
REQUIRED_APP_VERSION in packages/shared/src/constants/appVersion.ts (a test checks this)". D-19
requires a bump, which means `packages/shared/src/constants/appVersion.ts` changes in the same
commit or the existing test fails.

---

### `apps/api/src/__tests__/appHandoff.test.ts` (test, consume algorithm against a mocked db)

**Analog:** `apps/api/src/lib/__tests__/apiTokens.test.ts:1-75`. This is the house style for testing
a hashed-credential service with a faked Drizzle chain, and it is the right template for the
`affectedRows === 1` single-use contract.

```typescript
/**
 * Wave 0 RED test (API-01, T-11-01) for the personal-access-token service.
 *
 * Pins the secure contract for apps/api/src/lib/apiTokens.ts (implemented in
 * Plan 02): a minted token is stored only as a peppered SHA-256 hash, the
 * plaintext is returned once and never persisted or echoed in the public
 * record, lookups are scoped to non-revoked rows, and revoke/touch are scoped
 * to the owner and fail safe.
 */
import { describe, it, expect, vi, beforeEach } from "vitest";

const eqMock = vi.fn((col: string, val: unknown) => ({ op: "eq", col, val }));
const andMock = vi.fn((...conds: unknown[]) => ({ op: "and", conds }));

const inserted: Array<Record<string, unknown>> = [];
let resultQueue: unknown[][] = [];

function chainable(): any {
  const target: any = function () {};
  return new Proxy(target, {
    get(_t, prop: string) {
      if (prop === "then") {
        const r = Promise.resolve(nextResult());
        return r.then.bind(r);
      }
      if (prop === "values") {
        return (v: Record<string, unknown>) => {
          inserted.push(v);
          return chainable();
        };
      }
      return () => chainable();
    },
  });
}

vi.mock("@rentular/db", () => { /* fake table objects + fakeDb */ });
```

Copy: the Proxy-based `chainable()` that makes any Drizzle builder chain thenable, the
`resultQueue` the test pushes rows onto, the `inserted` array that lets the test assert the
plaintext was never written, the `vi.fn` operator mocks, and the doc comment that states the secure
contract being pinned. The `inserted` array is exactly how to prove the handoff code's plaintext is
never persisted.

Test to the five numbered refusals of the consume algorithm. The test names already decided in
research (`"handoff single use"`, `"handoff expiry"`) map one to one onto consume steps 4, 5 and 6.

Config to be aware of: `apps/api/vitest.config.ts` has `include: ["src/**/__tests__/**/*.test.ts"]`,
so the file must sit in a `__tests__` directory.

### `apps/api/src/__tests__/{appHandoffDdl,assetlinks}.test.ts` (test, static file)

**Analog:** `apps/api/src/__tests__/formalNoticeDdl.test.ts:1-40`. Exact template for "read a
hand-written artifact from another package and assert its shape against the TypeScript source of
truth".

```typescript
/**
 * Guard for the hand-written production DDL in packages/db/sql/formal-notice.sql.
 *
 * Two things are easy to get wrong by hand and expensive to get wrong in
 * production: ... the file is applied by hand on a shared production box, so it
 * must stay additive and idempotent.
 */
import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { communications } from "@rentular/db";

const here = dirname(fileURLToPath(import.meta.url));
// apps/api/src/__tests__ -> repo root
const ddlPath = resolve(here, "../../../../packages/db/sql/formal-notice.sql");

const raw = readFileSync(ddlPath, "utf8");
/** The file without its comment lines, so prose cannot satisfy these checks. */
const sql = raw
  .split("\n")
  .filter((line) => !line.trim().startsWith("--"))
  .join("\n");
```

Copy: `fileURLToPath(import.meta.url)` plus a `resolve` with a comment spelling out the relative
hop, and **the comment-stripping step**, whose stated reason ("so prose cannot satisfy these
checks") applies just as much to a DDL file whose header mentions the column names it creates.

`assetlinks.test.ts` can use the simpler `process.cwd()` form from
`apps/api/src/__tests__/i18n-completeness.test.ts:5-6`, which is the precedent for reaching into
`apps/web` from `apps/api`:

```typescript
// process.cwd() is apps/api when run via pnpm --filter=api
const MESSAGES_DIR = join(process.cwd(), "../web/messages");
const LOCALES = ["en", "nl", "fr", "de"] as const;
```

### `e2e/src/suites/appHandoff.ts` plus `e2e/src/run.ts` (test, browser round trip)

**Analog:** `e2e/src/suites/auth.ts` for the suite shape, `e2e/src/lib/session.ts` for the session
fixture, `e2e/src/run.ts` for registration.

```typescript
import type { TestCase } from "../lib/testing";
import { sweep } from "../lib/testing";
import { login, open } from "../lib/session";
import { assert } from "../lib/report";

/** Pages around signing in. */
export const authTests: TestCase[] = [
  {
    name: "focus: invitation accept page",
    async run(ctx) {
      const { page, cfg } = ctx;
      // Signed out, the page sends you to the login form first.
      await open(page, "/invite/accept?token=00000000-0000-0000-0000-000000000000");
      assert(new URL(page.url()).pathname === "/login", `expected a redirect to /login, got ${page.url()}`);
      await login(page, cfg.landlord.email, cfg.landlord.password);
    },
  },
];
```

Copy: the exported `TestCase[]` const, `name` strings prefixed `focus:`, `async run(ctx)` destructuring
`{ page, cfg }`, `open(page, path)` rather than a raw `page.goto`, `assert(cond, message)` from
`../lib/report`, and the inline comment explaining the expected redirect.

Register it in `e2e/src/run.ts` alongside the four existing suites:

```typescript
import { authTests } from "./suites/auth";
import { onboardingTests } from "./suites/onboarding";
import { dashboardSweepTests } from "./suites/dashboardSweep";
import { smokeTests } from "./suites/smoke";

const ALL_TESTS: TestCase[] = [...authTests, ...onboardingTests, ...dashboardSweepTests, ...smokeTests];
```

**One gap:** `run.ts` sets per-context options for viewport, `locale` and `timezoneId`, but never
`userAgent`. The spoofed `RentularApp ... RentularAppLinks/1` UA that MOB-06 and the gating tests
need is a new capability in this harness. The `chromium-mobile` project is already a Pixel 7 device
profile, which is the right base to override.

```typescript
  const context = await browser.newContext({
    ...PROJECTS[project].options,
    locale: test.locale ?? "en-US",
    timezoneId: "Europe/Brussels",
```

Also note `loginLandlord` caches cookies per browser project in a module-level `Map`, so a handoff
test that establishes a second session in the same context must not poison that cache.

---

## Shared Patterns

### Hashed credential at rest
**Source:** `packages/db/src/schema/apiTokens.ts` (schema) and `apps/api/src/lib/apiTokens.ts`
(service).
**Apply to:** `appHandoffCodes` schema, the mint path in `return/route.ts`, the consume path in
`exchange/route.ts`, the lookup in `claim/route.ts`.
```typescript
export function hashToken(raw: string): string {
  return createHash("sha256")
    .update(requireApiTokenPepper())
    .update(raw)
    .digest("hex");
}
```
Drop the pepper `.update()` per D-23. Keep `createHash("sha256")...digest("hex")` and `char(64)`.

### Constant-time comparison
**Source:** `apps/api/src/routes/inbound.ts:24-29` (hash both sides, then compare) and
`apps/api/src/lib/apiTokens.ts:160-168` (explicit length guard).
**Apply to:** the challenge comparison in the consume algorithm (step 6).
```typescript
  const stored = Buffer.from(row.tokenHash);
  const candidate = Buffer.from(hash);
  if (
    stored.length !== candidate.length ||
    !timingSafeEqual(stored, candidate)
  ) {
    return null;
  }
```

### Random credential generation
**Source:** `apps/api/src/routes/auth.ts:93` and `apps/api/src/lib/apiTokens.ts:64-66`.
**Apply to:** the handoff code.
```typescript
const token = randomBytes(32).toString("hex");
```
32 bytes as hex, which is also why `char(64)` is the right column width. The PAT path uses
`base64url`; use hex here so the Kotlin and TypeScript sides can agree without `java.util.Base64`.

### Log prefix and fail-fast on DB errors
**Source:** every route in `apps/api/src/routes/`, for example
`console.error("[BankConnections] /callback state verify failed:", verifyErr);`
(`bankConnections.ts:253`) and `console.error("[ApiTokens] lastUsedAt update failed:", err);`
(`apiTokens.ts:216`).
**Apply to:** all four handoff route handlers. Prefix `[AppHandoff]`.
**Critical inversion for this phase:** the house pattern logs the failing value alongside the
context. MOB-04 and D-23 forbid that here. The code and the verifier may never appear in a
`console.*` call or in a thrown error's message, because `@auth/core` calls `logger.error(error)` on
the throw path. The static grep from research is the enforcement:
```
grep -nE 'console\.(log|error|warn).*(code|verifier)' apps/web/app/api/app-handoff packages/shared/src/appHandoff.ts
```

### Public, token-authenticated endpoint documentation
**Source:** `apps/api/src/routes/landlordActions.ts:1-25` and `apps/api/src/routes/inbound.ts:1-14`.
**Apply to:** `start`, `return`, `claim`, `exchange`. Every one of them is reachable without a
session, and the house convention is a file-top block comment that lists the routes, states the
credential, and says in so many words why no login is required. Both analogs do exactly that.

### Zod at the boundary
**Source:** `apps/api/src/routes/auth.ts:78-85` (`zValidator("json", z.object({...}))`).
**Apply to:** all four handlers. The Hono `zValidator` middleware does not exist in Next route
handlers, so the pattern transfers as "parse with a Zod schema as the first statement of the
handler, before any db access". The schemas themselves belong in `packages/shared/src/appHandoff.ts`
so they are unit testable from `apps/api` (D-28).

### Authorization before data access
**Source:** `apps/api/src/routes/payments.ts:34-38` plus `apps/api/src/lib/propertyAccess.ts`
(`getAccessiblePropertyIds`, `getUserPropertyRole`, `hasMinimumRole`), and
`apps/api/src/routes/auth.ts:19-20`:
```typescript
authRouter.use("/email", requireAuth);
authRouter.use("/password", requireAuth);
```
**Apply to:** `return/route.ts`, the only handoff endpoint with a session. It must `await auth()`
and refuse before it mints anything. The other three are unauthenticated by necessity, and the
credential (challenge cookie, verifier, code plus verifier) is the authorization check. Say that
explicitly in each file header, because "no auth check here" in an `apps/api` route would otherwise
read as the `bankAccounts.ts` IDOR repeating itself.

---

## Conventions

Derived with `gsd-tools verify conventions --derive`. Repo-wide and for the three directories that
receive new TypeScript files.

| Axis | Dominant | Share | Entropy | Status |
|------|----------|-------|---------|--------|
| file-name casing (repo) | `camel` | 77% | 0.519 | named contract |
| identifier casing (repo) | `camel` | 91% | 0.422 | named contract |
| export style (repo) | `esm` | 99.6% | 0.038 | named contract |
| import style (repo) | `esm` | 99.6% | 0.039 | named contract |

Per-directory, which is what actually binds the new files:

| Scope | file-name casing | identifier casing | export | import |
|-------|-----------------|-------------------|--------|--------|
| `apps/api/src/routes` | `camel` 100% | `camel` 100% | `esm` 100% | `esm` 100% |
| `packages/db/src/schema` | `camel` 100% | n/a | `esm` 100% | `esm` 100% |
| `apps/web` | **contested** (`Pascal` 43, `camel` 35, other 5, `kebab` 4; share 49%, entropy 0.736) | **contested** (`camel` 86, `Pascal` 67; share 56%, entropy 0.989) | `esm` 99% | `esm` 100% |

Consequences for this phase:

- `packages/db/src/schema/appHandoffCodes.ts`, `packages/shared/src/appHandoff.ts` and the test
  files are `camelCase` file names. That is a named contract at 100% in those directories, not a
  preference.
- Named exports only, no default export, everywhere except a Next page or layout component. Both
  `apps/web/app/download/page.tsx` and `apps/web/app/(auth)/login/page.tsx` use
  `export default function`, which is a framework requirement, so the new
  `apps/web/app/app/social-signin/page.tsx` does too. Route handlers use named `GET`/`POST` exports.
- Android files are `PascalCase.kt` matching the `object` or `class` inside, with `camelCase`
  members. 100% consistent across the seven existing files.
- SQL files in `packages/db/sql/` are `kebab-case.sql` (`formal-notice.sql`,
  `indexation-alerts.sql`), so `app-handoff-codes.sql`.

### Contested hotspots (author's choice)

`apps/web` is contested on both casing axes, and the contest is intentional rather than drift. It is
the same shape as the prototype intentional-contested split, the **CJS/SDK dual resolver**, where
`bin/lib/**` is CJS (`module.exports`/`require`) and `sdk/src/**` is ESM (`export`/`import`): each
half is internally consistent per directory and contested only when measured across the whole tree.
Reviewers and planners match the local directory's style, they do not normalise toward the
repo-wide dominant.

In `apps/web` the split is: `components/**` and `app/**/page.tsx` are PascalCase React components
(`LanguageSwitcher.tsx`, `IbanInput.tsx`), `lib/**` is camelCase modules (`auth.ts`), `app/**` route
segments are kebab-case directories (`bank-accounts`, `social-signin`), and the files Next.js names
are lowercase by framework fiat (`page.tsx`, `route.ts`, `layout.tsx`, `middleware.ts`). Every new
file in this phase lands squarely inside one of those four buckets, so the contest never has to be
resolved: `app/api/app-handoff/*/route.ts` is framework-named, `app/app/social-signin/page.tsx` is
framework-named inside a kebab-case segment, and `lib/auth.ts` is an existing camelCase module.

---

## No Analog Found

Five items have no reasonable analog. These are where the phase is most likely to go wrong, and the
planner should budget design time rather than copy time.

| File / concern | Role | Data Flow | Why there is nothing to copy |
|----------------|------|-----------|------------------------------|
| `apps/web/app/api/app-handoff/claim/route.ts` | route handler | polling request-response | **Highest risk.** Under D-20 this is the load-bearing leg of the whole feature, and nothing in the codebase is a polled claim endpoint. There is no precedent for a credential being handed out in response to a presented secret rather than consumed. `apps/api/src/routes/inbound.ts` supplies only the public-POST plus constant-time-secret plus per-IP-limit scaffolding, not the semantics. |
| The server-side `signIn` call in `exchange/route.ts` | route handler | form-POST to session cookie | `signIn` is exported from `apps/web/lib/auth.ts:81` and never imported server side anywhere. Every existing call site is `next-auth/react` in a client component. The `cookies().set` from a route handler, the `raw`/`skipCSRFCheck` path and the `AuthError` rethrow are all first occurrences. Rated MEDIUM confidence by the research, and the only automated coverage available for it is the Playwright scenario. |
| `apps/web/public/.well-known/assetlinks.json` | static config | file-I/O | `apps/web/public/` has never held a JSON file or a dot-directory. That Next serves `public/.well-known/` at the root with `content-type: application/json`, through a containerized Caddy in front of PM2, is unverified in this deployment. Under D-22 this is polish, not a gate, which is the correct call. |
| Any Next.js route handler at all | route handler | all four flows | `apps/web/app/api/auth/[...nextauth]/route.ts` is two lines of re-export. There is no in-repo example of `NextResponse`, `request.formData()`, `cookies().set`, a Zod parse at a Next boundary, a rate limit in `apps/web`, or a response header being set. Four new handlers establish the house style for this app. |
| `Cache-Control: no-store` / `Referrer-Policy: no-referrer` on a response | cross-cutting | request-response | Grep finds no response-header hardening anywhere in `apps/api/src/routes` or `apps/web`. `landlordActions.ts` renders HTML with a bare `c.html(html)`. Nothing will break if these headers are forgotten, which is precisely why they need a task of their own. |

Two further items with partial coverage worth naming:

- **No-UI trampoline activity.** `ServerSetupActivity` is the only non-launcher activity and it is a
  full-UI screen. `noHistory`, `excludeFromRecents`, `Theme.NoDisplay`, `autoVerify` and
  `exported="true"` on a non-launcher activity are all new to this manifest.
- **POST from Kotlin.** `VersionClient` is the only HTTP client and it is GET only. The claim poll
  needs `doOutput` plus an `outputStream` write, which has no in-repo example.

---

## Metadata

**Analog search scope:** `apps/web/{app,lib,messages,public}`, `apps/api/src/{routes,lib,jobs,services,__tests__}`,
`packages/db/src/schema`, `packages/db/sql`, `packages/shared/src`, `android-app/app/src/{main,test}`, `e2e/src`.
**Files read in full or in targeted ranges:** 30.
**Convention derivation:** `gsd-tools.cjs verify conventions --derive` at four scopes, all returning
`skipped: false`.
**Pattern extraction date:** 2026-11-29.
