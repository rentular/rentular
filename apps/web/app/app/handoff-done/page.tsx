import type { Metadata } from "next";
import Image from "next/image";
import { getTranslations } from "next-intl/server";

/**
 * Where the confirm post lands, and where a refused confirmation lands with
 * ?error=1. Deliberately not the App Link path: an error redirect must never be
 * able to bounce a phone back into the app. Nothing here is interactive; the
 * user's next move is to return to the app and close the tab.
 */
export const dynamic = "force-dynamic";

export const metadata: Metadata = {
  robots: { index: false, follow: false },
};

export default async function HandoffDonePage({
  searchParams,
}: {
  searchParams: Promise<{ error?: string }>;
}) {
  const { error } = await searchParams;
  const t = await getTranslations("auth");
  const failed = error !== undefined;

  return (
    <div className="flex min-h-screen items-center justify-center bg-[hsl(var(--muted))] px-4">
      <div className="w-full max-w-md rounded-xl bg-[hsl(var(--background))] p-8 shadow-lg text-center">
        <Image
          src="/rentular.png"
          alt="Rentular"
          width={64}
          height={64}
          className="mx-auto mb-3"
        />
        <h1 className="text-2xl font-bold text-[hsl(var(--foreground))]">
          {failed ? t("handoffConfirmTitle") : t("handoffDoneTitle")}
        </h1>
        <p className="mt-4 text-sm text-[hsl(var(--muted-foreground))]">
          {failed ? t("handoffConfirmNoSession") : t("handoffDoneBody")}
        </p>
      </div>
    </div>
  );
}
