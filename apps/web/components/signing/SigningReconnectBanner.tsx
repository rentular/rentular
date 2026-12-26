"use client";

import Link from "next/link";
import { useTranslations } from "next-intl";
import { Button } from "@/components/ui/button";

/**
 * Shown when a collected key stopped working. The copy asks for a reconnect
 * and says nothing about a send going wrong, because nothing was sent.
 */
export function SigningReconnectBanner({
  show,
  settingsHref = "/settings?tab=signing",
}: {
  show: boolean;
  settingsHref?: string;
}) {
  const t = useTranslations("signing");

  if (!show) return null;

  return (
    <div
      role="alert"
      className="flex flex-wrap items-center gap-3 rounded-lg border border-amber-300 bg-amber-50 p-3 text-sm text-amber-900"
    >
      <p className="min-w-0 flex-1">
        <span className="font-semibold">{t("connect.reconnectTitle")}</span>{" "}
        {t("connect.reconnectBody")}
      </p>
      <Button asChild variant="outline" size="sm">
        <Link href={settingsHref}>{t("documents.openSettings")}</Link>
      </Button>
    </div>
  );
}
