/**
 * Where a social sign-in from inside the Android app begins.
 *
 *   GET /api/app-handoff/start?provider=<id>&challenge=<64 hex>
 *
 * The app opens this in a Chrome Custom Tab. Unauthenticated on purpose, and
 * necessarily so: it is the door to the provider, and the user is by definition
 * not signed in yet. Nothing here reads or writes application data. The only
 * things it does are park the challenge in an httpOnly cookie scoped to this
 * route group (D-07) and hand over to the normal NextAuth provider flow, whose
 * callback comes back to /api/app-handoff/return.
 *
 * The challenge is sha256hex of a verifier that never leaves the device, so
 * what is parked here is a public value. The credential is the verifier, and it
 * is held by the app alone.
 *
 * middleware.ts does not match /api, so this route is not auth-gated from
 * outside and gates itself. Each client address gets a fixed number of starts
 * per minute.
 */
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import {
  APP_HANDOFF_COOKIE,
  APP_HANDOFF_COOKIE_PATH,
  APP_HANDOFF_DONE_PATH,
  isAllowedSocialProvider,
  isHex64,
} from "@rentular/shared/appHandoff";
import { signIn, socialProviderIds } from "@/lib/auth";
import {
  HANDOFF_HEADERS,
  clientKey,
  encodeParked,
  PARKED_STAGE_STARTED,
  handoffRedirect,
  isSecureRequest,
  startLimiter,
} from "@/lib/appHandoffHttp";

export const dynamic = "force-dynamic";

/** Where the provider callback comes back to. A constant, never built from the request. */
const RETURN_TARGET = "/api/app-handoff/return";

/** One refusal for every reason, so no refusal says which check failed. */
function refuse(): NextResponse {
  return handoffRedirect(`${APP_HANDOFF_DONE_PATH}?error=1`);
}

export async function GET(request: Request): Promise<NextResponse> {
  if (startLimiter.hit(clientKey(request))) {
    return new NextResponse(null, {
      status: 429,
      headers: { ...HANDOFF_HEADERS, "Retry-After": "60" },
    });
  }

  const params = new URL(request.url).searchParams;
  const provider = params.get("provider");
  const challenge = params.get("challenge");

  // The provider has to be in the allow-list AND actually registered in this
  // deployment. Checking the second is what closes provider injection and what
  // keeps an unconfigured provider unreachable instead of merely broken
  // (D-15, D-29, MOB-07). There is no branch per provider anywhere below.
  if (!isAllowedSocialProvider(provider)) return refuse();
  if (!socialProviderIds.includes(provider)) return refuse();
  if (!isHex64(challenge)) return refuse();

  const jar = await cookies();

  try {
    jar.set(
      APP_HANDOFF_COOKIE,
      encodeParked(challenge, provider, PARKED_STAGE_STARTED),
      {
        httpOnly: true,
        // Follows the request rather than being hardcoded, the same way NextAuth
        // decides its own secure cookies, so the e2e stack on plain http works
        // and production always gets a Secure cookie.
        secure: isSecureRequest(request),
        // Lax survives the cross-site top-level GET back from the provider,
        // which is the same reason NextAuth's own state and pkce cookies are
        // Lax. None would be strictly worse. NextAuth's state is not touched.
        sameSite: "lax",
        path: APP_HANDOFF_COOKIE_PATH,
        maxAge: 600,
      },
    );

    // redirect:false hands back the provider authorization URL instead of
    // throwing. signIn also writes the state, pkce and callback-url cookies
    // through next/headers, and Next merges those into whatever response this
    // handler returns, including a hand-built one.
    const authorizeUrl = String(
      await signIn(provider, { redirect: false, redirectTo: RETURN_TARGET }),
    );

    return NextResponse.redirect(authorizeUrl, {
      status: 302,
      headers: HANDOFF_HEADERS,
    });
  } catch (err) {
    // The parked cookie is worthless without a provider leg behind it, so it
    // goes. Only the error name is logged: nothing on this path may widen into
    // an argument that carries a credential.
    jar.set(APP_HANDOFF_COOKIE, "", {
      path: APP_HANDOFF_COOKIE_PATH,
      maxAge: 0,
    });
    const reason = err instanceof Error ? err.name : "UnknownError";
    console.error("[AppHandoff] start failed:", reason);
    return refuse();
  }
}
