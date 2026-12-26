/**
 * The app handoff: how a session established in a Chrome Custom Tab is carried
 * into the Android app's WebView.
 *
 * A Custom Tab shares Chrome's cookie jar, not the WebView's, so signing in
 * through the tab does not sign the app in. The app therefore holds a random
 * verifier, sends only sha256hex(verifier) as a challenge, and the server mints
 * a single-use code bound to that challenge and to the authenticated user. The
 * verified App Link carries the code to the device (the normal path); when the
 * App Link cannot fire, the signed-in user confirms once and the app claims the
 * code by polling with its verifier (the fallback path). Either way the app
 * exchanges code plus verifier for a session, and possession of the code alone
 * is never enough.
 *
 * This module holds every arithmetic and cryptographic decision of that flow,
 * with the database behind an injected store, so that apps/web (which has no
 * test runner) keeps only thin adapters and all of the logic is provable from
 * apps/api's vitest.
 *
 * It imports node:crypto. It is therefore reachable only through the
 * "./appHandoff" subpath of this package and must never be re-exported from
 * src/index.ts: that barrel is imported by client components, and a node
 * builtin behind it ships to the browser and breaks the web build.
 *
 * Nothing in this module may log. The code and the verifier are bearer
 * credentials for a full session, so no success message, no error message and
 * no thrown error may carry either of them. Every refusal is a bare null.
 */

import {
  createHash,
  randomBytes,
  randomUUID,
  timingSafeEqual,
} from "node:crypto";

/** The NextAuth Credentials provider id that consumes a handoff. */
export const APP_HANDOFF_PROVIDER_ID = "app-handoff";

/** Cookie that parks the challenge across the trip out to the provider. */
export const APP_HANDOFF_COOKIE = "rentular_app_handoff";

/** Scope of that cookie, so it is sent to the handoff routes and nowhere else. */
export const APP_HANDOFF_COOKIE_PATH = "/api/app-handoff";

/**
 * How long a handoff row stays claimable, counted from the mint. Matches the
 * challenge cookie and the app's own pending-handoff lifetime, and covers
 * account choice, two-factor and a password manager.
 */
export const APP_HANDOFF_CLAIM_WINDOW_MS = 600_000;

/**
 * How long a minted or armed code stays valid (D-11, MOB-04). Comfortable for
 * a tap plus an App Link plus one POST, too short to be read out of a log and
 * replayed by hand.
 */
export const APP_HANDOFF_CODE_TTL_MS = 60_000;

/** Rows older than this are swept on every mint, so the table cannot grow. */
export const APP_HANDOFF_SWEEP_AFTER_MS = 3_600_000;

/**
 * The providers the handoff will start. A closed allow-list, as data: there is
 * no per-provider branch anywhere in the flow (D-15, MOB-07). The row records
 * which provider was used, and that column is the only provider-aware thing in
 * the design.
 */
export const APP_HANDOFF_SOCIAL_PROVIDERS = [
  "google",
  "facebook",
  "twitter",
] as const;

export type AppHandoffSocialProvider =
  (typeof APP_HANDOFF_SOCIAL_PROVIDERS)[number];

/** User-agent token the Android WebView always carries. */
export const APP_UA_TOKEN = "RentularApp/";

/**
 * Second user-agent token, added by the app only when it is talking to the
 * canonical origin (D-14). The login page requires both tokens before it shows
 * the social buttons. Spoofing it only reveals a button; the handoff itself is
 * gated cryptographically, so this is not a security boundary.
 */
export const APP_HANDOFF_UA_TOKEN = "RentularAppLinks/1";

/** Page the app loads to start a social sign-in. */
export const APP_HANDOFF_SENTINEL_PATH = "/app/social-signin";

/**
 * The App Link URL. Opened in the app it delivers the code; opened in a browser
 * that did not hand off to the app it is the fallback confirm page.
 */
export const APP_HANDOFF_RETURN_PATH = "/app/auth/handoff";

/** Where the browser leg ends once the code has been handed over. */
export const APP_HANDOFF_DONE_PATH = "/app/handoff-done";

/**
 * The code travels to the device in a fragment, never a query parameter:
 * APP_HANDOFF_RETURN_PATH + "#c=" + code. Fragments are not sent to a server,
 * so the code reaches no access log and no Referer.
 *
 * Handoff.isReturnLink on the Android side matches the path and this key
 * exactly, and rejects uppercase hex, so whoever builds the link must use the
 * two constants as they are and must not change the case of the code. Every hex
 * value this module produces is lowercase, which a test pins.
 */
export const APP_HANDOFF_LINK_FRAGMENT_KEY = "c";

/** Keys above which the rate limiter prunes stale windows (inbound.ts idiom). */
const RATE_LIMITER_MAX_KEYS = 10_000;

const HEX64_PATTERN = /^[0-9a-f]{64}$/;

/** Lowercase hex SHA-256 of the UTF-8 bytes of the input. */
export function sha256Hex(input: string): string {
  return createHash("sha256").update(input, "utf8").digest("hex");
}

/**
 * Shape gate for every value that crosses the wire in this flow: the verifier,
 * the challenge, the code and the code hash are all exactly 64 lowercase hex
 * characters. The cheapest check, so it runs first everywhere.
 */
export function isHex64(value: unknown): value is string {
  return typeof value === "string" && HEX64_PATTERN.test(value);
}

/** 32 bytes from the system CSPRNG, as 64 lowercase hex characters. */
export function randomHex32(): string {
  return randomBytes(32).toString("hex");
}

/**
 * Whether the presented verifier hashes to the stored challenge.
 *
 * Both sides are hashed once more before the comparison, the inbound.ts idiom,
 * so the two buffers always have the same length. A challenge of the wrong
 * length therefore returns false instead of making timingSafeEqual throw.
 */
export function verifierMatchesChallenge(
  verifier: string,
  challenge: string,
): boolean {
  const presented = createHash("sha256").update(sha256Hex(verifier)).digest();
  const stored = createHash("sha256").update(challenge).digest();
  return timingSafeEqual(presented, stored);
}

/** How many characters of the pairing code the user reads and types. */
export const APP_HANDOFF_PAIRING_CODE_LENGTH = 4;

/** The form field and JSON key the typed pairing code arrives under. */
export const APP_HANDOFF_PAIRING_FIELD = "pairing";

/**
 * Domain separator, so the pairing code is a value of its own and not a slice
 * of the challenge that the rest of the flow also uses.
 */
const PAIRING_DOMAIN = "rentular-app-handoff-pairing:v1:";

/**
 * The four characters the app shows and the user types into the confirm page.
 *
 * This is what closes the lure in D-31, which the design answered with the
 * verified App Link alone. That answer does not hold while
 * sha256_cert_fingerprints is empty, because verification then fails on every
 * build and every sign-in takes the fallback leg (review finding CR-01). On
 * that leg an attacker mints a verifier, derives a challenge, and sends the
 * victim a /start link on our own domain; the victim signs in for real, the
 * confirm page shows the victim's own address, and one tap releases the code to
 * the attacker's poll.
 *
 * The parked cookie cannot tell the two apart, because the attacker's link is
 * what caused the /start in the victim's browser. What the attacker cannot do
 * is make the victim's app show the attacker's code: the app derives it from a
 * challenge generated on the device after the lure was sent. So the code proves
 * the person at the confirm page can see the device that began the handoff, and
 * nothing else proves that.
 *
 * Uppercase hex, which keeps the alphabet to 0 to 9 and A to F and leaves out
 * every pair a reader confuses, no O against 0 and no I against 1.
 */
export function pairingCodeFor(challenge: string): string {
  return sha256Hex(PAIRING_DOMAIN + challenge)
    .slice(0, APP_HANDOFF_PAIRING_CODE_LENGTH)
    .toUpperCase();
}

/**
 * Whether what the user typed is the pairing code for this challenge. Case and
 * surrounding space are forgiven, because people type what they read.
 *
 * Not a constant-time comparison, and it does not need to be. The only party
 * that can reach the endpoint behind it is the signed-in user in the browser
 * that started the handoff, so there is no attacker on this side to time
 * anything. An attacker who sent the lure already knows the code their own
 * challenge produces; what stops them is that the victim's app shows a
 * different one.
 */
export function pairingCodeMatches(
  challenge: string,
  typed: unknown,
): boolean {
  if (typeof typed !== "string") return false;
  const normalised = typed.trim().toUpperCase();
  if (normalised.length !== APP_HANDOFF_PAIRING_CODE_LENGTH) return false;
  return normalised === pairingCodeFor(challenge);
}

/**
 * The row count out of a Drizzle mysql2 write result, which is the single-use
 * gate of the whole flow.
 *
 * Verified against the installed drizzle-orm 0.36.4: MySqlRawQueryResult is
 * [ResultSetHeader, FieldPacket[]], so the count is result[0].affectedRows. The
 * bare-object forms are accepted too because the e2e harness and any future
 * driver may surface either spelling. Anything unrecognised returns 0, which
 * refuses an exchange rather than honouring one twice. It never throws.
 */
export function affectedRowsOf(result: unknown): number {
  const read = (candidate: unknown): number => {
    if (!candidate || typeof candidate !== "object") return 0;
    const row = candidate as { affectedRows?: unknown; rowsAffected?: unknown };
    if (typeof row.affectedRows === "number") return row.affectedRows;
    if (typeof row.rowsAffected === "number") return row.rowsAffected;
    return 0;
  };
  return Array.isArray(result) ? read(result[0]) : read(result);
}

/** Whether a provider id is one the handoff will start. */
export function isAllowedSocialProvider(
  value: unknown,
): value is AppHandoffSocialProvider {
  return (
    typeof value === "string" &&
    (APP_HANDOFF_SOCIAL_PROVIDERS as readonly string[]).includes(value)
  );
}

export interface RateLimiter {
  /** True when this key is over the limit for the current window. */
  hit(key: string, now?: number): boolean;
  /** Test hook: start with an empty table. */
  reset(): void;
}

/**
 * In-memory fixed-window counter per key, modelled on rateLimited in
 * apps/api/src/routes/inbound.ts, including its opportunistic pruning.
 *
 * In-memory is sound because web runs as a single PM2 process on m1. That stops
 * being true the day anyone adds a second instance, at which point this has to
 * move to Redis.
 */
export function createRateLimiter(options: {
  limit: number;
  windowMs: number;
}): RateLimiter {
  const hits = new Map<string, { windowStart: number; count: number }>();

  return {
    hit(key: string, now: number = Date.now()): boolean {
      const entry = hits.get(key);
      if (!entry || now - entry.windowStart >= options.windowMs) {
        hits.set(key, { windowStart: now, count: 1 });
        if (hits.size > RATE_LIMITER_MAX_KEYS) {
          for (const [staleKey, stale] of hits) {
            if (now - stale.windowStart >= options.windowMs) {
              hits.delete(staleKey);
            }
          }
        }
        return 1 > options.limit;
      }
      entry.count += 1;
      return entry.count > options.limit;
    },
    reset(): void {
      hits.clear();
    },
  };
}

/**
 * The client address for rate limiting, taken only from a header a proxy we run
 * actually writes.
 *
 * Caddy's reverse_proxy APPENDS the peer it saw to x-forwarded-for, so the
 * rightmost entry is the one our own proxy put there and everything to its left
 * arrived from the caller. Reading the leftmost entry, which this used to do,
 * let any caller choose its own rate-limit bucket just by sending the header,
 * and so did preferring cf-connecting-ip and x-real-ip: nothing in front of the
 * web app writes either of those, so both arrive exactly as sent. All three
 * together meant the start, claim and exchange limiters counted whatever the
 * caller wanted them to count.
 *
 * trustedHops is how many proxies stand in front of this app, counted from the
 * right. It is 1 for Caddy alone, which is production today. Putting
 * Cloudflare's HTTP proxy in front of Caddy makes it 2, and leaving it at 1
 * would then key every visitor on Cloudflare's edge address and collapse them
 * into one bucket.
 *
 * When the chain is shorter than trustedHops the answer is "unknown" rather than
 * a guess. That shares one bucket, which is a visible failure, instead of
 * honouring a value the caller may have chosen, which is an invisible one.
 *
 * The API's own clientKey in routes/inbound.ts deliberately still prefers
 * cf-connecting-ip: the Cloudflare email worker really does set it on that
 * route, so that precedence is correct there and wrong here.
 */
export function clientKeyFromHeaders(
  get: (name: string) => string | null | undefined,
  trustedHops = 1,
): string {
  const forwarded = get("x-forwarded-for");
  if (!forwarded) return "unknown";

  const hops = forwarded
    .split(",")
    .map((hop) => hop.trim())
    .filter((hop) => hop.length > 0);

  const depth = Math.max(1, Math.trunc(trustedHops));
  const index = hops.length - depth;
  if (index < 0) return "unknown";

  return hops[index] ?? "unknown";
}

/** The columns the exchange needs, and nothing else. */
export interface AppHandoffRow {
  id: string;
  userId: string;
  challenge: string;
  codeExpiresAt: Date | null;
}

/**
 * The database behind the handoff. Implemented with Drizzle in plan 13-05 and
 * faked in the unit tests.
 *
 * releaseForClaim and armCode must each be exactly one atomic UPDATE, and
 * deleteByIdAndCodeHash exactly one DELETE, each returning the affected row
 * count through affectedRowsOf. Those counts are the only thing that can decide
 * a race between two concurrent legs; a read followed by a write cannot.
 */
export interface AppHandoffStore {
  /** Drop any earlier row for this challenge. Latest mint wins (D-32). */
  deleteByChallenge(challenge: string): Promise<void>;

  /**
   * Insert a MINTED row: a code hash is always present, so it is not claimable.
   *
   * challenge carries a UNIQUE key (app_handoff_codes_challenge_unique), and
   * the delete above is a separate statement, so two starts racing on the same
   * challenge can make this insert fail on a duplicate key. That rejection must
   * propagate: mintLinkCode then throws, no code is delivered, and the caller
   * answers the request as a failed start so the app retries with a fresh
   * verifier. It must never be swallowed into a code that no row backs.
   */
  insertMinted(row: {
    id: string;
    challenge: string;
    codeHash: string;
    codeExpiresAt: Date;
    userId: string;
    provider: string;
    claimExpiresAt: Date;
  }): Promise<void>;

  /**
   * UPDATE ... SET code_hash = NULL, code_expires_at = NULL
   * WHERE challenge = ? AND user_id = ? AND code_hash IS NOT NULL
   *   AND claim_expires_at > now
   * Clearing the hash kills the App Link code and makes the row claimable.
   * The code_hash IS NOT NULL guard is what makes a second confirmation
   * report 0 rather than depending on affected-rows semantics.
   */
  releaseForClaim(input: {
    challenge: string;
    userId: string;
    now: Date;
  }): Promise<number>;

  /** Delete rows that were minted before this instant (the D-11 sweep). */
  sweep(before: Date): Promise<void>;

  /**
   * UPDATE ... SET code_hash = ?, code_expires_at = ?
   * WHERE challenge = ? AND code_hash IS NULL AND claim_expires_at > now
   * Arms a fresh code on a released row. A row that was minted and never
   * confirmed still holds a code hash, so this matches nothing.
   */
  armCode(input: {
    challenge: string;
    codeHash: string;
    codeExpiresAt: Date;
    now: Date;
  }): Promise<number>;

  /** Look a row up by the hash of the presented code. */
  findByCodeHash(codeHash: string): Promise<AppHandoffRow | null>;

  /** DELETE ... WHERE id = ? AND code_hash = ?. The single-use gate. */
  deleteByIdAndCodeHash(id: string, codeHash: string): Promise<number>;
}

/**
 * End of the browser leg: mint the code the App Link will carry to the device,
 * and park it as a MINTED row.
 *
 * The row always carries a code hash, which is what keeps it unclaimable until
 * a confirmation. That is the defence against the lure of D-31: an attacker who
 * planted their own challenge gets nothing out of polling the claim endpoint.
 *
 * Returns the plaintext code. It is never stored and never logged. It rejects
 * rather than returning a code when the store rejects, which is what a race on
 * the UNIQUE challenge key looks like (see insertMinted).
 */
export async function mintLinkCode(
  store: AppHandoffStore,
  input: { challenge: string; userId: string; provider: string },
  now: Date,
): Promise<string> {
  const code = randomHex32();

  await store.deleteByChallenge(input.challenge);
  await store.insertMinted({
    id: randomUUID(),
    challenge: input.challenge,
    codeHash: sha256Hex(code),
    codeExpiresAt: new Date(now.getTime() + APP_HANDOFF_CODE_TTL_MS),
    userId: input.userId,
    provider: input.provider,
    claimExpiresAt: new Date(now.getTime() + APP_HANDOFF_CLAIM_WINDOW_MS),
  });
  await store.sweep(new Date(now.getTime() - APP_HANDOFF_SWEEP_AFTER_MS));

  return code;
}

/**
 * The fallback leg's confirmation: the signed-in user agrees to hand this
 * challenge their session. Kills the App Link code and makes the row claimable.
 *
 * True only on a row count of exactly 1, so a confirmation by another user, one
 * after the claim window, one for an unknown challenge and a second
 * confirmation of the same row all come back false.
 */
export async function confirmHandoff(
  store: AppHandoffStore,
  input: { challenge: string; userId: string },
  now: Date,
): Promise<boolean> {
  const released = await store.releaseForClaim({
    challenge: input.challenge,
    userId: input.userId,
    now,
  });
  return released === 1;
}

/**
 * The fallback leg's poll: hand the app a fresh code if, and only if, its
 * verifier matches a row that has been confirmed and is still inside its claim
 * window.
 *
 * The verifier is a device-held secret and the only credential on this leg
 * (D-23). It arrives in a POST body, never a URL. Only the hash of the minted
 * code reaches the store, and only a row count of exactly 1 yields the
 * plaintext, so the database decides a race between two polls.
 */
export async function claimHandoff(
  store: AppHandoffStore,
  verifier: unknown,
  now: Date,
): Promise<string | null> {
  if (!isHex64(verifier)) return null;

  const code = randomHex32();
  const armed = await store.armCode({
    challenge: sha256Hex(verifier),
    codeHash: sha256Hex(code),
    codeExpiresAt: new Date(now.getTime() + APP_HANDOFF_CODE_TTL_MS),
    now,
  });

  return armed === 1 ? code : null;
}

/**
 * The exchange: turn a code plus its verifier into the user id whose session is
 * being handed over, or into null.
 *
 * The order of the steps is the security property, not an implementation
 * detail. The row is deleted before the expiry and the challenge are looked at,
 * so any touch of a code kills it: a replay, an expired code and a wrong guess
 * all leave nothing behind to try again with. No refusal says which check
 * failed, and nothing is logged.
 */
export async function consumeHandoff(
  store: AppHandoffStore,
  input: { code: unknown; verifier: unknown },
  now: Date,
): Promise<string | null> {
  if (!isHex64(input.code) || !isHex64(input.verifier)) return null;

  const codeHash = sha256Hex(input.code);

  const row = await store.findByCodeHash(codeHash);
  if (!row) return null;

  const deleted = await store.deleteByIdAndCodeHash(row.id, codeHash);
  if (deleted !== 1) return null;

  if (!row.codeExpiresAt || now.getTime() > row.codeExpiresAt.getTime()) {
    return null;
  }

  if (!verifierMatchesChallenge(input.verifier, row.challenge)) return null;

  return row.userId;
}
