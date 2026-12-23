import { NextRequest, NextResponse } from "next/server";
import { getToken } from "next-auth/jwt";

const locales = ["en", "nl", "fr", "de"];

// The three pages the browser leg of the app sign-in needs. A signed-out
// visitor must get the page itself: the sign-in has not finished yet, so
// bouncing to /login would end the flow it is in the middle of. The expression
// matches these three paths and nothing else under /app.
const handoffPages = /^\/app\/(social-signin|auth\/handoff|handoff-done)$/;

const publicPatterns = [/^\/$/, /^\/login$/, /^\/register$/, /^\/privacy$/, /^\/terms$/, /^\/accept-invitation$/, /^\/download$/, /^\/help(\/.*)?$/, handoffPages];

function stripLocale(pathname: string): string {
  return locales.some(
    (l) => pathname.startsWith(`/${l}/`) || pathname === `/${l}`
  )
    ? pathname.replace(/^\/[a-z]{2}/, "") || "/"
    : pathname;
}

function isPublicPage(pathname: string) {
  const strippedPath = stripLocale(pathname);
  return publicPatterns.some((pattern) => pattern.test(strippedPath));
}

function isHandoffPage(pathname: string) {
  return handoffPages.test(stripLocale(pathname));
}

export default async function middleware(req: NextRequest) {
  const { pathname } = req.nextUrl;
  const token = await getToken({
    req,
    secret: process.env.AUTH_SECRET,
    secureCookie: req.nextUrl.protocol === "https:",
  });

  // 1. Landing page is public -- let it through
  if (pathname === "/") {
    return NextResponse.next();
  }

  // 2. If not authenticated and not on public page, redirect to login
  if (!token && !isPublicPage(pathname)) {
    const loginUrl = new URL("/login", req.url);
    loginUrl.searchParams.set("callbackUrl", pathname + req.nextUrl.search);
    return NextResponse.redirect(loginUrl);
  }

  // 3. Onboarding check: redirect incomplete users to /onboarding
  // Skip if already on /onboarding or /api paths to prevent loops
  const strippedPath = stripLocale(pathname);
  if (
    token &&
    token.onboardingComplete === false &&
    strippedPath !== "/onboarding" &&
    !strippedPath.startsWith("/api")
  ) {
    // Only redirect authenticated users on protected (non-public) pages
    if (!isPublicPage(pathname)) {
      return NextResponse.redirect(new URL("/onboarding", req.url));
    }
  }

  const res = NextResponse.next();

  // The confirm page carries a button that releases a session to the app, so it
  // must not be framed and must not be cached or leak a referrer on the way
  // out. Set on all three handoff pages, not just the confirm page, so a later
  // edit to one of them cannot quietly lose the protection.
  if (isHandoffPage(pathname)) {
    res.headers.set("Cache-Control", "no-store");
    res.headers.set("Referrer-Policy", "no-referrer");
    res.headers.set("X-Frame-Options", "DENY");
    res.headers.set("Content-Security-Policy", "frame-ancestors 'none'");
  }

  return res;
}

export const config = {
  matcher: ["/((?!api|_next|_vercel|.*\\..*).*)"],
};
