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
 * Neither of those answers the lure, because in a lure the victim's own browser
 * makes the request and carries its own cookie. That is what the pairing code
 * is for (CR-01): four characters the app shows and the user types, which the
 * attacker cannot produce because they cannot make the victim's app display a
 * challenge the attacker chose. See pairingCodeFor in the shared module.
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
  APP_HANDOFF_PAIRING_FIELD,
  APP_HANDOFF_RETURN_PATH,
  confirmHandoff,
  pairingCodeMatches,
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
  PARKED_STAGE_MINTED,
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

/**
 * The one refusal that does say what failed, because it is the only one a
 * legitimate user ever sees and they cannot act on it otherwise. It costs
 * nothing: an attacker cannot reach this endpoint at all, needing the victim's
 * session and the parked cookie from the victim's own browser, and an attacker
 * who sent the lure already knows what their own challenge produces.
 *
 * The start is NOT spent here, so a mistyped code can be retyped. Single use is
 * enforced by the row release further down, never by the cookie.
 */
function pairingMismatch(request: Request): NextResponse {
  return wantsJson(request)
    ? handoffJson({ ok: false, pairing: "mismatch" }, 400)
    : handoffRedirect(`${APP_HANDOFF_RETURN_PATH}?pairing=mismatch`);
}

/**
 * The typed pairing code, from a form post or from a JSON body. Nothing else in
 * either body is read, and a body that will not parse is simply no code.
 */
async function readPairingCode(request: Request): Promise<string | null> {
  try {
    if (
      (request.headers.get("content-type") ?? "").includes("application/json")
    ) {
      const body: unknown = await request.json();
      const value = (body as Record<string, unknown> | null)?.[
        APP_HANDOFF_PAIRING_FIELD
      ];
      return typeof value === "string" ? value : null;
    }
    const value = (await request.formData()).get(APP_HANDOFF_PAIRING_FIELD);
    return typeof value === "string" ? value : null;
  } catch {
    return null;
  }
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
    // Only a start that actually minted may be confirmed. A start that never
    // reached /return has no code to release (WR-02).
    if (!parked || parked.stage !== PARKED_STAGE_MINTED) return refuse(request);

    // Before the pairing check, so a wrong code cannot be retried without
    // limit, and before any read of the database.
    if (confirmLimiter.hit(email)) return refuse(request);

    // The tap alone is not enough. Whoever taps must also be able to read the
    // code off the device that began this handoff (CR-01).
    const typed = await readPairingCode(request);
    if (!pairingCodeMatches(parked.challenge, typed)) {
      return pairingMismatch(request);
    }

    // Spent only once the code was right. A replayed tap then finds nothing
    // parked, and the row release below refuses a second confirmation anyway.
    jar.set(APP_HANDOFF_COOKIE, "", {
      path: APP_HANDOFF_COOKIE_PATH,
      maxAge: 0,
    });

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
