/**
 * The fallback leg's one tap.
 *
 *   POST /api/app-handoff/confirm
 *
 * Reached only from the confirm page on our own origin, and only when the App
 * Link did not open the app (D-32). What authenticates it is the session in
 * this browser; what binds it to a particular handoff is the parked cookie that
 * only /api/app-handoff/start sets. Neither is accepted from the request body,
 * and no parameter names a user or a handoff.
 *
 * It exists because a polled claim hands the session to whoever holds the
 * verifier, and an attacker can mint their own verifier and lure a victim
 * through /start with it (D-31). On the normal path that gains them nothing,
 * because the credential goes to the victim's own device. On the fallback path
 * their poll would collect the session, so the claim stays shut until the
 * signed-in user agrees here, on a page that names the account.
 *
 * Two independent things make a forged cross-site tap fail: the Origin check
 * below, and the parked cookie being SameSite=Lax, which a cross-site POST does
 * not carry at all.
 *
 * This endpoint produces nothing. It only clears the hash of the value that
 * went out through the App Link, which kills it, and opens the row to one
 * claim.
 */
import { cookies } from "next/headers";
import { NextResponse } from "next/server";
import { eq } from "drizzle-orm";
import {
  APP_HANDOFF_COOKIE,
  APP_HANDOFF_COOKIE_PATH,
  APP_HANDOFF_DONE_PATH,
  confirmHandoff,
} from "@rentular/shared/appHandoff";
import { getDb, users } from "@rentular/db";
import { auth } from "@/lib/auth";
import { appHandoffStore } from "@/lib/appHandoffStore";
import {
  confirmLimiter,
  decodeParked,
  handoffJson,
  handoffRedirect,
  isSameOriginPost,
} from "@/lib/appHandoffHttp";

export const dynamic = "force-dynamic";

function wantsJson(request: Request): boolean {
  return (request.headers.get("accept") ?? "").includes("application/json");
}

/** One refusal for every reason, so no refusal says which check failed. */
function refuse(request: Request, status = 400): NextResponse {
  return wantsJson(request)
    ? handoffJson({ ok: false }, status)
    : handoffRedirect(`${APP_HANDOFF_DONE_PATH}?error=1`);
}

export async function POST(request: Request): Promise<NextResponse> {
  try {
    if (!isSameOriginPost(request)) return refuse(request);

    // Session first, parked cookie second, and only then anything that reads
    // the database. The order is the security property, not a style choice.
    const session = await auth();
    const email = session?.user?.email?.trim().toLowerCase();
    if (!email) return refuse(request);

    const jar = await cookies();
    const parked = decodeParked(jar.get(APP_HANDOFF_COOKIE)?.value);
    if (!parked) return refuse(request);

    // Expired now, whatever happens below. One start buys at most one
    // confirmation, so a replayed tap finds nothing parked to act on.
    jar.set(APP_HANDOFF_COOKIE, "", {
      path: APP_HANDOFF_COOKIE_PATH,
      maxAge: 0,
    });

    if (confirmLimiter.hit(email)) return refuse(request);

    // The account is resolved from the session's email and nowhere else.
    const rows = await getDb()
      .select({ id: users.id })
      .from(users)
      .where(eq(users.email, email))
      .limit(1);

    const userId = rows[0]?.id;
    if (!userId) return refuse(request);

    // The store matches on the parked value AND this user id, so a tap can
    // only ever release a handoff that this same browser started for this same
    // account, and only once.
    const released = await confirmHandoff(
      appHandoffStore,
      { challenge: parked.challenge, userId },
      new Date(),
    );
    if (!released) return refuse(request);

    console.log("[AppHandoff] fallback confirmed for user", userId);

    return wantsJson(request)
      ? handoffJson({ ok: true })
      : handoffRedirect(APP_HANDOFF_DONE_PATH);
  } catch (err) {
    const reason = err instanceof Error ? err.name : "UnknownError";
    console.error("[AppHandoff] confirm failed:", reason);
    return refuse(request, 500);
  }
}
