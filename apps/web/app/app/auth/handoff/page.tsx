import type { Metadata } from "next";
import Image from "next/image";
import { getTranslations } from "next-intl/server";
import { auth } from "@/lib/auth";
import { HandoffConfirmForm } from "./HandoffConfirmForm";

/**
 * The URL the Android app claims as an App Link. On a phone where verification
 * succeeded the browser never loads this page: it opens the app instead, and
 * the user confirms nothing. So reaching this page means the link could not
 * deliver, and showing it is how the fallback leg begins. The one tap here is
 * what releases the session to the app, which is why the page names the account
 * and warns about links received from others.
 *
 * Naming the account and warning is not enough on its own: the page shows the
 * victim's own address in a lure too, because the victim really did sign in
 * (CR-01). So the tap also requires the four character pairing code the app
 * displays, which only someone looking at that device can supply. The expected
 * code is never rendered here.
 */
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default async function HandoffConfirmPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const t = await getTranslations("auth");
  const session = await auth();
  const email = session?.user?.email;
  // Set by the confirm route when the typed code did not match. It names no
  // account, no handoff and no code, so it is safe in an address bar.
  const mismatch = (await searchParams).pairing === "mismatch";

  return (
    <div className="flex min-h-screen items-center justify-center bg-[hsl(var(--muted))] px-4">
      <div className="w-full max-w-md rounded-xl bg-[hsl(var(--background))] p-8 shadow-lg">
        <div className="text-center">
          <Image
            src="/rentular.png"
            alt="Rentular"
            width={64}
            height={64}
            className="mx-auto mb-3"
          />
          <h1 className="text-2xl font-bold text-[hsl(var(--foreground))]">
            {t("handoffConfirmTitle")}
          </h1>
        </div>

        {email ? (
          <>
            <p className="mt-6 text-sm text-[hsl(var(--foreground))]">
              {t("handoffConfirmBody", { email })}
            </p>
            <p className="mt-4 rounded-lg bg-[hsl(var(--muted))] p-4 text-sm text-[hsl(var(--muted-foreground))]">
              {t("handoffConfirmWarning")}
            </p>
            <HandoffConfirmForm
              label={t("handoffConfirmButton")}
              pairingLabel={t("handoffConfirmPairingLabel")}
              pairingHelp={t("handoffConfirmPairingHelp")}
              pairingError={mismatch ? t("handoffConfirmPairingError") : null}
            />
          </>
        ) : (
          <p className="mt-6 text-sm text-[hsl(var(--muted-foreground))]">
            {t("handoffConfirmNoSession")}
          </p>
        )}
      </div>
    </div>
  );
}
