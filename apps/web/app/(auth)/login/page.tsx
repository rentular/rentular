"use client";

import { useSearchParams } from "next/navigation";
import { signIn } from "next-auth/react";
import { useTranslations } from "next-intl";
import { useEffect, useState } from "react";
import Image from "next/image";
import LanguageSwitcher from "@/components/LanguageSwitcher";

// The social buttons as data. Adding or removing one is an entry here and a
// translation key, never a branch: nothing below asks which provider this is.
const SOCIAL_BUTTONS = [
  { id: "google", Icon: GoogleIcon, labelKey: "continueWithGoogle" },
  { id: "facebook", Icon: FacebookIcon, labelKey: "continueWithFacebook" },
  { id: "twitter", Icon: TwitterIcon, labelKey: "continueWithTwitter" },
] as const;

// Used when the provider list cannot be read, so the web keeps the behaviour it
// had before the provider filter existed.
const SOCIAL_FALLBACK = SOCIAL_BUTTONS.map((b) => b.id as string);

export default function LoginPage() {
  const t = useTranslations("auth");
  const searchParams = useSearchParams();
  const [email, setEmail] = useState("");
  const [password, setPassword] = useState("");
  const [confirmPassword, setConfirmPassword] = useState("");
  const [error, setError] = useState("");
  const [mode, setMode] = useState<"login" | "register" | "forgot" | "reset">("login");
  const [resetSent, setResetSent] = useState(false);
  const [resetComplete, setResetComplete] = useState(false);
  // Inside the Android app (a WebView) a social login cannot run in the WebView
  // itself: the providers refuse it. On the canonical origin the app hands the
  // sign-in to a browser tab instead, and it says so by adding a second user
  // agent token. So isApp alone hides the buttons and shows the email and
  // password hint; isApp plus appHandoff shows the buttons and routes their
  // taps to the app. This is presentation only. The handoff itself is
  // cryptographically gated, so a spoofed token only reveals a button.
  const [isApp, setIsApp] = useState(false);
  const [appHandoff, setAppHandoff] = useState(false);
  // The provider ids the server actually registered. Null means not yet known,
  // which is why the social block waits for it rather than flashing buttons.
  const [configuredProviders, setConfiguredProviders] = useState<string[] | null>(null);
  const apiUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";
  const resetToken = searchParams.get("resetToken");
  // Return to the page that sent the user here (e.g. a deep link from an alert).
  // Only same-origin relative paths are honoured, so the parameter cannot
  // bounce a user to another site. Browsers read "/\" like "//", so that is
  // rejected too.
  const callbackUrl = searchParams.get("callbackUrl");
  const handoffFailure = searchParams.get("handoff");
  const redirectTo =
    callbackUrl &&
    callbackUrl.startsWith("/") &&
    !callbackUrl.startsWith("//") &&
    !callbackUrl.startsWith("/\\")
      ? callbackUrl
      : "/properties";

  useEffect(() => {
    if (typeof navigator !== "undefined") {
      const ua = navigator.userAgent;
      // Mirrors APP_UA_TOKEN and APP_HANDOFF_UA_TOKEN from the shared handoff
      // module. Written out as literals on purpose: that module imports
      // node:crypto and must not enter the client bundle.
      const inApp = /RentularApp/i.test(ua);
      setIsApp(inApp);
      setAppHandoff(inApp && ua.includes("RentularAppLinks/1"));
    }
  }, []);

  // Which social providers the server registered. NextAuth returns an object
  // keyed by provider id, so a provider without credentials is simply absent
  // and gets no button. On a failed request fall back to the three the web has
  // always shown, so a network hiccup cannot empty the login page.
  useEffect(() => {
    let cancelled = false;
    fetch("/api/auth/providers")
      .then((res) => (res.ok ? res.json() : null))
      .then((body: unknown) => {
        if (cancelled) return;
        if (body && typeof body === "object" && !Array.isArray(body)) {
          setConfiguredProviders(Object.keys(body));
        } else {
          setConfiguredProviders(SOCIAL_FALLBACK);
        }
      })
      .catch(() => {
        if (!cancelled) setConfiguredProviders(SOCIAL_FALLBACK);
      });
    return () => {
      cancelled = true;
    };
  }, []);

  // The app sends the user back here with ?handoff=... when the browser leg did
  // not finish. Set the message once; the form stays as it is, with the social
  // buttons still visible, so the user can simply tap again.
  // t is deliberately not a dependency: re-running on a new translator would
  // overwrite an error the user caused since.
  useEffect(() => {
    if (handoffFailure !== null) {
      setError(t("handoffFailed"));
    }
  }, [handoffFailure]); // eslint-disable-line react-hooks/exhaustive-deps

  useEffect(() => {
    if (resetToken) {
      setMode("reset");
      setResetSent(false);
      setResetComplete(false);
      setError("");
    }
  }, [resetToken]);

  // One entry point for every social button. Inside the app the client signIn
  // must never run: it would navigate the WebView to the provider, which is the
  // 403 and the ejection to Chrome this whole flow exists to avoid.
  const startSocial = (id: string) => {
    if (appHandoff) {
      // Mirrors APP_HANDOFF_SENTINEL_PATH. The Android app intercepts this
      // navigation and opens a browser tab, so the page is never loaded here.
      window.location.href = "/app/social-signin?provider=" + encodeURIComponent(id);
      return;
    }
    signIn(id, { callbackUrl: redirectTo });
  };

  const socialButtons = configuredProviders
    ? SOCIAL_BUTTONS.filter((b) => configuredProviders.includes(b.id))
    : [];

  const handleCredentials = async (e: React.FormEvent) => {
    e.preventDefault();
    setError("");

    if (mode === "forgot") {
      const res = await fetch(`${apiUrl}/api/v1/auth/forgot-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(data?.error || t("registrationFailed"));
        return;
      }
      setResetSent(true);
      return;
    }

    if (password.length < 10) {
      setError(t("passwordTooShort"));
      return;
    }

    if (mode === "reset") {
      if (!resetToken) {
        setError(t("resetTokenMissing"));
        return;
      }

      const res = await fetch(`${apiUrl}/api/v1/auth/reset-password`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ token: resetToken, password }),
      });
      if (!res.ok) {
        const data = await res.json().catch(() => null);
        setError(data?.error || t("registrationFailed"));
        return;
      }

      setResetComplete(true);
      setMode("login");
      return;
    }

    if (mode === "register") {
      if (password !== confirmPassword) {
        setError(t("passwordsDoNotMatch"));
        return;
      }
      const res = await fetch(`${apiUrl}/api/v1/auth/register`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ email, password }),
      });
      if (!res.ok) {
        const data = await res.json();
        setError(data.error || t("registrationFailed"));
        return;
      }
    }

    const result = await signIn("credentials", {
      email,
      password,
      redirect: false,
    });

    if (result?.error) {
      setError(t("invalidCredentials"));
    } else {
      window.location.href = redirectTo;
    }
  };

  return (
    <div className="relative flex min-h-screen items-center justify-center bg-[hsl(var(--muted))]">
      {/* Background watermark */}
      <div className="pointer-events-none absolute inset-0 flex items-center justify-center opacity-[0.04]">
        <Image src="/rentular.png" alt="" width={600} height={600} className="select-none" />
      </div>

      <div className="absolute right-4 top-4 z-10">
        <LanguageSwitcher />
      </div>

      <div className="relative w-full max-w-md rounded-xl bg-[hsl(var(--background))] p-8 shadow-lg">
        <div className="mb-8 text-center">
          <Image src="/rentular.png" alt="Rentular" width={72} height={72} className="mx-auto mb-3" />
          <h1 className="text-3xl font-bold text-[hsl(var(--foreground))]">
            Rentular
          </h1>
          <p className="mt-2 text-[hsl(var(--muted-foreground))]">
            {t("loginSubtitle")}
          </p>
        </div>

        {/* Email/password form */}
        <form onSubmit={handleCredentials} className="mb-6 space-y-3">
          {mode !== "reset" && (
            <div>
              <input
                type="email"
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                placeholder={t("emailPlaceholder")}
                required
                className="w-full rounded-lg border border-[hsl(var(--border))] px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-[hsl(var(--primary))]"
              />
            </div>
          )}
          {mode !== "forgot" && (
            <div>
              <input
                type="password"
                value={password}
                onChange={(e) => setPassword(e.target.value)}
                placeholder={t("passwordPlaceholder")}
                required
                minLength={10}
                className="w-full rounded-lg border border-[hsl(var(--border))] px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-[hsl(var(--primary))]"
              />
              <p className="mt-1 text-xs text-[hsl(var(--muted-foreground))]">
                {t("passwordRequirement")}
              </p>
            </div>
          )}
          {mode === "register" && (
            <div>
              <input
                type="password"
                value={confirmPassword}
                onChange={(e) => setConfirmPassword(e.target.value)}
                placeholder={t("confirmPasswordPlaceholder")}
                required
                minLength={10}
                className="w-full rounded-lg border border-[hsl(var(--border))] px-4 py-3 text-sm focus:outline-none focus:ring-2 focus:ring-[hsl(var(--primary))]"
              />
            </div>
          )}
          {error && (
            <p className="text-sm text-red-600">{error}</p>
          )}
          {resetSent && (
            <p className="text-sm text-green-600">{t("resetEmailSent")}</p>
          )}
          {resetComplete && (
            <p className="text-sm text-green-600">{t("resetPasswordSuccess")}</p>
          )}
          <button
            type="submit"
            className="w-full rounded-lg bg-[hsl(var(--primary))] px-4 py-3 text-sm font-medium text-[hsl(var(--primary-foreground))] hover:opacity-90"
          >
            {mode === "login"
              ? t("signIn")
              : mode === "register"
                ? t("createAccount")
                : mode === "forgot"
                  ? t("sendResetLink")
                  : t("setNewPassword")}
          </button>

          <div className="flex justify-between text-xs">
            {mode === "login" ? (
              <>
                <button
                  type="button"
                  onClick={() => { setMode("register"); setError(""); setResetSent(false); setResetComplete(false); }}
                  className="text-[hsl(var(--primary))] hover:underline"
                >
                  {t("noAccount")}
                </button>
                <button
                  type="button"
                  onClick={() => { setMode("forgot"); setError(""); setResetSent(false); setResetComplete(false); }}
                  className="text-[hsl(var(--primary))] hover:underline"
                >
                  {t("forgotPassword")}
                </button>
              </>
            ) : mode !== "reset" ? (
              <button
                type="button"
                onClick={() => { setMode("login"); setError(""); setResetSent(false); setResetComplete(false); }}
                className="text-[hsl(var(--primary))] hover:underline"
              >
                {t("backToLogin")}
              </button>
            ) : null}
          </div>
        </form>

        {isApp && !appHandoff && (mode === "login" || mode === "register") && (
          <p className="mt-4 text-center text-xs text-[hsl(var(--muted-foreground))]">
            {t("appLoginHint")}
          </p>
        )}

        {mode !== "reset" && (!isApp || appHandoff) && socialButtons.length > 0 && (
          <>
            <div className="relative mb-6">
              <div className="absolute inset-0 flex items-center">
                <div className="w-full border-t border-[hsl(var(--border))]" />
              </div>
              <div className="relative flex justify-center text-xs uppercase">
                <span className="bg-[hsl(var(--background))] px-2 text-[hsl(var(--muted-foreground))]">
                  {t("orContinueWith")}
                </span>
              </div>
            </div>

            <div className="space-y-3">
              {socialButtons.map(({ id, Icon, labelKey }) => (
                <button
                  key={id}
                  type="button"
                  onClick={() => startSocial(id)}
                  className="flex w-full items-center justify-center gap-3 rounded-lg border border-[hsl(var(--border))] px-4 py-3 text-sm font-medium transition-colors hover:bg-[hsl(var(--muted))]"
                >
                  <Icon />
                  {t(labelKey)}
                </button>
              ))}
            </div>
          </>
        )}

        <p className="mt-6 text-center text-xs text-[hsl(var(--muted-foreground))]">
          {t("termsNotice")}
        </p>
      </div>
    </div>
  );
}

function GoogleIcon() {
  return (
    <svg className="h-5 w-5" viewBox="0 0 24 24">
      <path d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 01-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z" fill="#4285F4" />
      <path d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z" fill="#34A853" />
      <path d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z" fill="#FBBC05" />
      <path d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z" fill="#EA4335" />
    </svg>
  );
}

function FacebookIcon() {
  return (
    <svg className="h-5 w-5" fill="#1877F2" viewBox="0 0 24 24">
      <path d="M24 12.073c0-6.627-5.373-12-12-12s-12 5.373-12 12c0 5.99 4.388 10.954 10.125 11.854v-8.385H7.078v-3.47h3.047V9.43c0-3.007 1.792-4.669 4.533-4.669 1.312 0 2.686.235 2.686.235v2.953H15.83c-1.491 0-1.956.925-1.956 1.874v2.25h3.328l-.532 3.47h-2.796v8.385C19.612 23.027 24 18.062 24 12.073z" />
    </svg>
  );
}

function TwitterIcon() {
  return (
    <svg className="h-5 w-5" viewBox="0 0 24 24">
      <path d="M18.244 2.25h3.308l-7.227 8.26 8.502 11.24H16.17l-5.214-6.817L4.99 21.75H1.68l7.73-8.835L1.254 2.25H8.08l4.713 6.231zm-1.161 17.52h1.833L7.084 4.126H5.117z" fill="currentColor" />
    </svg>
  );
}
