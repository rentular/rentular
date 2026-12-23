/**
 * The fallback leg's poll.
 *
 *   POST /api/app-handoff/claim
 *     body: {"verifier":"<64 lowercase hex>"}
 *
 * Public on purpose, exactly like the inbound mail endpoint: the verifier in
 * the body is the authentication (D-23). It is a device-held secret, it travels
 * only in a POST body over TLS, and it is accepted from nowhere else. Not from
 * the query string, not from a header, so it reaches no access log.
 *
 * The Android app polls this every 2 seconds for up to 10 minutes while the
 * Custom Tab is open, on both paths. On the normal path, where the App Link
 * delivered to the device, every poll answers 204 and that is the correct
 * answer: a minted row still holds a code hash, so there is nothing to arm.
 *
 * Reaching this route reads no cookie and no session. It cannot: the caller is
 * the app, whose whole problem is that it has no session yet. What stands in
 * for one is that the row must already have been confirmed by the signed-in
 * user on our own origin (D-31, D-32).
 *
 * Every unproductive outcome is the same empty 204: nothing minted yet, minted
 * but not confirmed, already claimed, expired, and never existed. A poller
 * learns nothing from the difference because there is none.
 */
import { NextResponse } from "next/server";
import { claimHandoff, isHex64 } from "@rentular/shared/appHandoff";
import { appHandoffStore } from "@/lib/appHandoffStore";
import {
  HANDOFF_HEADERS,
  claimLimiter,
  clientKey,
  handoffJson,
} from "@/lib/appHandoffHttp";

export const dynamic = "force-dynamic";

export async function POST(request: Request): Promise<NextResponse> {
  if (claimLimiter.hit(clientKey(request))) {
    return new NextResponse(null, {
      status: 429,
      headers: { ...HANDOFF_HEADERS, "Retry-After": "5" },
    });
  }

  try {
    let presented: unknown = null;
    try {
      const body: unknown = await request.json();
      if (body && typeof body === "object") {
        presented = (body as Record<string, unknown>).verifier;
      }
    } catch {
      presented = null;
    }

    if (!isHex64(presented)) return handoffJson({ error: "invalid" }, 400);

    const claimed = await claimHandoff(appHandoffStore, presented, new Date());
    if (claimed === null) {
      return new NextResponse(null, { status: 204, headers: HANDOFF_HEADERS });
    }

    return handoffJson({ code: claimed });
  } catch (err) {
    const reason = err instanceof Error ? err.name : "UnknownError";
    console.error("[AppHandoff] claim failed:", reason);
    return handoffJson({ error: "unavailable" }, 500);
  }
}
