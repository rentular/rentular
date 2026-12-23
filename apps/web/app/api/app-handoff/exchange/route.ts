/**
 * The last hop: a handoff becomes the WebView's own session.
 *
 *   POST /api/app-handoff/exchange
 *     body: code=<64 lowercase hex>&verifier=<64 lowercase hex>
 *
 * Public on purpose, like the claim: the pair in the body is the
 * authentication, and the pair is worth exactly one session. Possession of the
 * code alone is not enough, which is the whole point of the verifier never
 * leaving the device (D-05, D-23). The WebView posts here with postUrl, so both
 * values stay in a body and never enter a URL (D-25).
 *
 * The session itself is minted by NextAuth's own server-side signIn against the
 * app-handoff credentials provider. Nothing here writes a token or a cookie by
 * hand (D-06). That is what makes the resulting session resolve to the very
 * same users row as an email and password login, rather than something that
 * merely looks like one (MOB-03).
 *
 * Every refusal lands on one URL, whichever check failed, so no refusal tells
 * the caller which one it was. The login page shows a single retryable message
 * for it.
 *
 * Where the user goes next is not decided here. Middleware sends a signed-in
 * user with unfinished onboarding from /properties to /onboarding on its own.
 */
import { NextResponse } from "next/server";
import { AuthError } from "next-auth";
import {
  APP_HANDOFF_PROVIDER_ID,
  APP_UA_TOKEN,
  isHex64,
} from "@rentular/shared/appHandoff";
import { signIn } from "@/lib/auth";
import {
  clientKey,
  exchangeLimiter,
  handoffRedirect,
} from "@/lib/appHandoffHttp";

export const dynamic = "force-dynamic";

/** The one answer to every refusal. */
const FAILED_PATH = "/login?handoff=failed";

/** Where a successful exchange sends the WebView. */
const SUCCESS_PATH = "/properties";

/**
 * A redirect thrown by next/navigation, identified by its digest rather than by
 * importing an internal helper. It has to be rethrown or the framework never
 * performs the navigation.
 */
function isNextRedirect(err: unknown): boolean {
  if (typeof err !== "object" || err === null) return false;
  const digest = (err as { digest?: unknown }).digest;
  return typeof digest === "string" && digest.startsWith("NEXT_REDIRECT");
}

export async function POST(request: Request): Promise<NextResponse> {
  if (exchangeLimiter.hit(clientKey(request))) {
    return handoffRedirect(FAILED_PATH);
  }

  // Page script in a browser cannot set a user agent, so requiring the app's
  // token stops a web page from posting a pair it somehow obtained and signing
  // a visitor in to the wrong account. It is a boundary for that one thing and
  // is not relied on for anything else.
  const userAgent = request.headers.get("user-agent") ?? "";
  if (!userAgent.includes(APP_UA_TOKEN)) {
    return handoffRedirect(FAILED_PATH);
  }

  const contentType = (request.headers.get("content-type") ?? "").toLowerCase();
  let presentedCode: unknown;
  let presentedVerifier: unknown;

  try {
    if (
      contentType.startsWith("application/x-www-form-urlencoded") ||
      contentType.startsWith("multipart/form-data")
    ) {
      const form = await request.formData();
      presentedCode = form.get("code");
      presentedVerifier = form.get("verifier");
    } else {
      // Defined fallback for a WebView that posts the body without the content
      // type we expect. Still a body, still never the URL.
      const fields = new URLSearchParams(await request.text());
      presentedCode = fields.get("code");
      presentedVerifier = fields.get("verifier");
    }
  } catch {
    return handoffRedirect(FAILED_PATH);
  }

  if (!isHex64(presentedCode) || !isHex64(presentedVerifier)) {
    return handoffRedirect(FAILED_PATH);
  }

  try {
    // redirect:false keeps the navigation in our hands. signIn writes the
    // session cookie through next/headers and Next merges it into the response
    // this handler returns, including a hand-built one.
    await signIn(APP_HANDOFF_PROVIDER_ID, {
      code: presentedCode,
      verifier: presentedVerifier,
      redirect: false,
    });

    return handoffRedirect(SUCCESS_PATH);
  } catch (err) {
    // A refused authorize surfaces as an AuthError (CredentialsSignin), which
    // is a clean refusal and not an incident, so nothing is logged for it:
    // @auth/core has already passed the error to its own logger, and anything
    // added here would only risk widening into an argument that carries a
    // credential.
    if (err instanceof AuthError) return handoffRedirect(FAILED_PATH);
    if (isNextRedirect(err)) throw err;

    const reason = err instanceof Error ? err.name : "UnknownError";
    console.error("[AppHandoff] exchange failed:", reason);
    return handoffRedirect(FAILED_PATH);
  }
}
