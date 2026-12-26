/**
 * Shared plumbing for the /api/app-handoff route handlers: the response
 * headers every one of them carries, the two response builders, the two request
 * predicates, the five rate limiters, and the parked-cookie codec.
 *
 * Nothing in this codebase set Cache-Control, Pragma or Referrer-Policy before
 * these routes existed, and on this path they are load-bearing rather than
 * hygiene: a cached or referrer-leaking response here hands out a credential.
 * So the headers live in one constant and every response in the flow goes
 * through handoffRedirect or handoffJson.
 *
 * No value in this file is ever a code or a verifier. The paths passed to
 * handoffRedirect are constants at every call site, which is what keeps a
 * credential out of a Location header and therefore out of Caddy's access log.
 */
import { NextResponse } from "next/server";
import {
  clientKeyFromHeaders,
  createRateLimiter,
  isAllowedSocialProvider,
  isHex64,
  type AppHandoffSocialProvider,
} from "@rentular/shared/appHandoff";

/** On every handoff response, without exception. */
export const HANDOFF_HEADERS: Record<string, string> = {
  "Cache-Control": "no-store",
  Pragma: "no-cache",
  "Referrer-Policy": "no-referrer",
};

/**
 * A redirect with a RELATIVE Location header.
 *
 * Relative on purpose: the web app runs behind Caddy, so a URL built from the
 * incoming request can carry the internal host and send the browser nowhere
 * useful. NextResponse.redirect insists on an absolute URL, hence the
 * hand-built response.
 *
 * The path must never contain a code, a verifier or a challenge.
 */
export function handoffRedirect(path: string, status = 303): NextResponse {
  return new NextResponse(null, {
    status,
    headers: { ...HANDOFF_HEADERS, Location: path },
  });
}

/** A JSON response carrying the handoff headers. */
export function handoffJson(body: unknown, status = 200): NextResponse {
  return NextResponse.json(body, { status, headers: HANDOFF_HEADERS });
}

/**
 * Whether this request reached us over https, decided the way NextAuth decides
 * it for its own cookies: the proxy header first, the request URL second. The
 * parked cookie's secure flag follows, so production always gets a Secure
 * cookie while the e2e stack on plain http still works.
 */
export function isSecureRequest(request: Request): boolean {
  const forwarded = request.headers
    .get("x-forwarded-proto")
    ?.split(",")[0]
    ?.trim()
    .toLowerCase();
  if (forwarded === "https") return true;

  try {
    return new URL(request.url).protocol === "https:";
  } catch {
    return false;
  }
}

/**
 * Whether a POST came from our own origin.
 *
 * A missing Origin header is accepted: a native HTTP client has no reason to
 * send one, and the WebView and the Android app are exactly that. Anything else
 * must match the host we were reached on, preferring the proxy header because
 * Caddy sits in front of PM2.
 *
 * The opaque origin, the literal string "null", is the awkward case. It is what
 * a sandboxed frame or a data: document sends, and it is also what a browser
 * sends for ANY non-GET request whose referrer policy is no-referrer, because
 * Fetch serialises the origin as "null" in that case. The confirm page carries
 * Referrer-Policy: no-referrer, so our own confirm form post arrives exactly
 * like that: observed in the browser tests of plan 13-08, where refusing it
 * outright made the whole fallback leg unreachable.
 *
 * So an opaque origin is accepted only when Sec-Fetch-Site says the request
 * came from this very origin. That header is computed by the browser and is a
 * forbidden header name, so neither page script nor a form can set it: a
 * cross-site post carries "cross-site" and is refused, and so is a request that
 * sends no Sec-Fetch-Site at all. The sandboxed frame and data: document this
 * check was written for are cross-site and stay refused.
 *
 * On the confirm route this pairs with the SameSite=Lax parked cookie, which a
 * cross-site POST does not carry at all, so the two defences of D-32 are both
 * still in place.
 */
export function isSameOriginPost(request: Request): boolean {
  const origin = request.headers.get("origin");
  if (origin === null) return true;
  if (origin === "null") {
    return request.headers.get("sec-fetch-site") === "same-origin";
  }

  let originHost: string;
  try {
    originHost = new URL(origin).host;
  } catch {
    return false;
  }
  if (!originHost) return false;

  const forwardedHost = request.headers
    .get("x-forwarded-host")
    ?.split(",")[0]
    ?.trim();
  if (forwardedHost) return originHost === forwardedHost;

  const host = request.headers.get("host");
  return host !== null && originHost === host;
}

// Fixed windows of one minute, in memory, which is sound only because web runs
// as a single PM2 process on m1. The day anyone adds a second instance these
// have to move to Redis, and the mint and confirm limits are the ones that
// matter, because those two endpoints produce credentials.
const WINDOW_MS = 60_000;

/** Starts of a handoff, per client address. */
export const startLimiter = createRateLimiter({
  limit: 20,
  windowMs: WINDOW_MS,
});

/** Codes minted at the browser return, per signed-in user. */
export const mintLimiter = createRateLimiter({ limit: 5, windowMs: WINDOW_MS });

/** Fallback confirmations, per signed-in user. */
export const confirmLimiter = createRateLimiter({
  limit: 5,
  windowMs: WINDOW_MS,
});

/**
 * Claim polls, per client address. The app polls every 2 seconds, so one device
 * accounts for 30 a minute and this leaves room for three behind one NAT before
 * anyone is refused.
 */
export const claimLimiter = createRateLimiter({
  limit: 90,
  windowMs: WINDOW_MS,
});

/** Exchanges, per client address. */
export const exchangeLimiter = createRateLimiter({
  limit: 10,
  windowMs: WINDOW_MS,
});

/**
 * How many proxies stand in front of the web app, counted from the right of
 * x-forwarded-for. Production is one containerized Caddy reaching PM2 over
 * host.docker.internal, so the default is 1. Set TRUSTED_PROXY_HOPS to 2 if
 * Cloudflare's HTTP proxy is ever switched on in front of Caddy, otherwise
 * every visitor is keyed on Cloudflare's edge address and shares one bucket.
 */
const TRUSTED_PROXY_HOPS = ((): number => {
  const raw = Number.parseInt(process.env.TRUSTED_PROXY_HOPS ?? "", 10);
  return Number.isFinite(raw) && raw >= 1 ? raw : 1;
})();

/**
 * The client address the handoff limiters count.
 *
 * Deliberately NOT the header precedence the API uses: see clientKeyFromHeaders
 * for why cf-connecting-ip and x-real-ip are evidence on the API's inbound
 * route and are not evidence here.
 */
export function clientKey(request: Request): string {
  return clientKeyFromHeaders(
    (name) => request.headers.get(name),
    TRUSTED_PROXY_HOPS,
  );
}

/**
/**
 * How far along the handoff the parked cookie says this browser is.
 *
 * It is what stops a second /return for one start (review finding WR-02). Both
 * the parked cookie and the session cookie are SameSite=Lax, and Lax cookies
 * ride along on a top-level cross-site GET, so any page could navigate a victim
 * to /api/app-handoff/return with both attached. Sec-Fetch-Site cannot separate
 * that from the real arrival, because the real one is also a cross-site
 * navigation, this time from the provider. What separates them is that the real
 * one is the FIRST after a start.
 *
 * So /return accepts only "started" and rewrites the cookie to "minted" the
 * moment it succeeds. A second /return then finds "minted" and refuses before
 * it touches the database, which is what used to delete and re-insert the row,
 * killing a code already delivered to the device and spending one of the five
 * mint slots a minute. The confirmation reads "minted" and nothing else, so it
 * has its own parked value rather than reusing the start's.
 *
 * The marker is trustworthy for the same reason the challenge in this cookie is:
 * it is httpOnly, so the page cannot read or write it, and cross-site script
 * cannot either.
 */
export const PARKED_STAGE_STARTED = "s";
export const PARKED_STAGE_MINTED = "m";

export type ParkedStage =
  | typeof PARKED_STAGE_STARTED
  | typeof PARKED_STAGE_MINTED;

/**
 * The parked cookie carries the challenge, the provider and the stage across the
 * trip out to the provider and back. Dots separate them, which is unambiguous
 * because a challenge is 64 hex characters, a provider id has no dot in it and
 * the stage is one letter.
 */
export function encodeParked(
  challenge: string,
  provider: string,
  stage: ParkedStage,
): string {
  return `${challenge}.${provider}.${stage}`;
}

/**
 * The reverse, and a validator: both halves must still pass their own shape
 * check, so a tampered or truncated cookie yields null rather than a value the
 * routes would go on to use.
 */
export function decodeParked(value: string | undefined | null): {
  challenge: string;
  provider: AppHandoffSocialProvider;
  stage: ParkedStage;
} | null {
  if (!value) return null;

  const parts = value.split(".");
  if (parts.length !== 3) return null;

  const [challenge, provider, stage] = parts;
  if (!isHex64(challenge)) return null;
  if (!isAllowedSocialProvider(provider)) return null;
  if (stage !== PARKED_STAGE_STARTED && stage !== PARKED_STAGE_MINTED) {
    return null;
  }

  // A cookie in the two part shape this used to write decodes to nothing, so a
  // handoff in flight across the deploy that adds the stage simply fails and the
  // app starts another. Failing closed is the right way round here.
  return { challenge, provider, stage };
}
