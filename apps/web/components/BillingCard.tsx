"use client";

import { useCallback, useEffect, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { CreditCard, CheckCircle2, AlertCircle } from "lucide-react";
import { formatDate } from "@/lib/dateLocale";
import { isBillingActive, useBillingStatus } from "@/lib/useBillingStatus";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";

// How long the card keeps asking the API whether the webhook landed after a
// return from Stripe Checkout. Stripe redirects before the subscription webhook
// is always processed, so the first status read can still say "free".
const POLL_INTERVAL_MS = 2000;
const POLL_ATTEMPTS = 8;

type Busy = "checkout" | "portal" | "cancel" | "resume" | null;

export function BillingCard({ apiUrl }: { apiUrl: string }) {
  const t = useTranslations("billing");
  const { status, loading, error, refresh } = useBillingStatus(apiUrl);
  const [busy, setBusy] = useState<Busy>(null);
  const [confirmCancel, setConfirmCancel] = useState(false);
  const checkoutHandled = useRef(false);
  const pollTimer = useRef<ReturnType<typeof setTimeout> | null>(null);

  // Clear a pending poll when the tab is left, so a timer cannot fire into an
  // unmounted card.
  useEffect(
    () => () => {
      if (pollTimer.current) clearTimeout(pollTimer.current);
    },
    [],
  );

  const pollUntilUpgraded = useCallback(
    (attemptsLeft: number) => {
      if (attemptsLeft <= 0) return;
      pollTimer.current = setTimeout(async () => {
        await refresh();
        pollUntilUpgraded(attemptsLeft - 1);
      }, POLL_INTERVAL_MS);
    },
    [refresh],
  );

  // The query string is attacker controllable, so it only ever triggers a toast
  // and a re-read of the authoritative status. It never unlocks anything here.
  useEffect(() => {
    if (checkoutHandled.current) return;
    checkoutHandled.current = true;
    const checkout = new URLSearchParams(window.location.search).get("checkout");
    if (checkout === "success") {
      toast.success(t("checkoutSuccess"));
      pollUntilUpgraded(POLL_ATTEMPTS);
    } else if (checkout === "cancelled") {
      toast(t("checkoutCancelled"));
    }
  }, [pollUntilUpgraded, t]);

  // Stop polling as soon as the plan actually flipped.
  useEffect(() => {
    if (status?.plan === "onbeperkt" && pollTimer.current) {
      clearTimeout(pollTimer.current);
      pollTimer.current = null;
    }
  }, [status?.plan]);

  const post = useCallback(
    async (path: string, body?: Record<string, unknown>) => {
      const res = await fetch(`${apiUrl}${path}`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body ?? {}),
      });
      if (!res.ok) return null;
      const parsed = (await res.json().catch(() => null)) as {
        data?: { url?: string; upgraded?: boolean };
      } | null;
      return parsed?.data ?? {};
    },
    [apiUrl],
  );

  const startCheckout = async () => {
    setBusy("checkout");
    try {
      const data = await post("/api/v1/billing/checkout", { intent: "onbeperkt" });
      if (!data) {
        toast.error(t("errorGeneric"));
        return;
      }
      if (data.url) {
        window.location.href = data.url;
        return;
      }
      // An exempt or already subscribed account is upgraded server side.
      await refresh();
      toast.success(t("checkoutSuccess"));
    } catch {
      toast.error(t("errorGeneric"));
    } finally {
      setBusy(null);
    }
  };

  const openPortal = async () => {
    setBusy("portal");
    try {
      const data = await post("/api/v1/billing/portal");
      if (data?.url) {
        window.location.href = data.url;
        return;
      }
      toast.error(t("errorGeneric"));
    } catch {
      toast.error(t("errorGeneric"));
    } finally {
      setBusy(null);
    }
  };

  const changeSubscription = async (action: "cancel" | "resume") => {
    setBusy(action);
    try {
      const data = await post(
        action === "cancel" ? "/api/v1/billing/cancel" : "/api/v1/billing/resume",
      );
      if (!data) {
        toast.error(t("errorGeneric"));
        return;
      }
      await refresh();
    } catch {
      toast.error(t("errorGeneric"));
    } finally {
      setBusy(null);
      setConfirmCancel(false);
    }
  };

  const header = (
    <CardHeader>
      <CardTitle className="flex items-center gap-2">
        <CreditCard className="h-5 w-5" />
        {t("title")}
      </CardTitle>
      <CardDescription>{t("description")}</CardDescription>
    </CardHeader>
  );

  if (loading) {
    return (
      <Card>
        {header}
        <CardContent className="space-y-3">
          <span className="sr-only">{t("loading")}</span>
          <Skeleton className="h-6 w-28" />
          <Skeleton className="h-4 w-56" />
          <Skeleton className="h-4 w-64" />
          <Skeleton className="h-9 w-48" />
        </CardContent>
      </Card>
    );
  }

  if (error || !status) {
    return (
      <Card>
        {header}
        <CardContent>
          <p className="flex items-center gap-2 text-sm text-amber-700 dark:text-amber-400">
            <AlertCircle className="h-4 w-4" />
            {t("errorGeneric")}
          </p>
        </CardContent>
      </Card>
    );
  }

  // Self-hosted: nothing is limited and nothing is sold, so no payment action
  // is rendered at all (BILL-06).
  if (!status.enabled) {
    return (
      <Card>
        {header}
        <CardContent>
          <p className="text-sm text-muted-foreground">{t("planSelfHosted")}</p>
        </CardContent>
      </Card>
    );
  }

  if (status.exempt) {
    return (
      <Card>
        {header}
        <CardContent>
          <p className="flex items-center gap-2 text-sm text-green-700 dark:text-green-400">
            <CheckCircle2 className="h-4 w-4" />
            {t("planExempt")}
          </p>
        </CardContent>
      </Card>
    );
  }

  const onbeperkt = status.plan === "onbeperkt";
  const canAct = isBillingActive(status) && busy === null;
  const periodEnd = formatDate(status.currentPeriodEnd);

  return (
    <Card>
      {header}
      <CardContent className="space-y-5">
        <div className="flex flex-wrap items-center gap-3">
          <Badge variant={onbeperkt ? "default" : "secondary"}>
            {onbeperkt ? t("planOnbeperkt") : t("planFree")}
          </Badge>
          {onbeperkt && (
            <span className="text-sm text-muted-foreground">
              {t("priceOnbeperkt", { price: status.prices.onbeperktEur })}
            </span>
          )}
        </div>

        <div className="space-y-1.5 text-sm">
          <p>
            {status.unlimited || status.propertyLimit === null
              ? t("propertiesUnlimited")
              : t("propertiesUsage", {
                  count: status.propertyCount,
                  limit: status.propertyLimit,
                })}
          </p>
          <p>
            {onbeperkt && status.smsLimit !== null
              ? t("smsUsage", { used: status.smsUsed, limit: status.smsLimit })
              : t("smsNotIncluded")}
          </p>
          <p>
            {status.bankTrackingQuantity > 0
              ? t("bankTracking", {
                  count: status.bankTrackingQuantity,
                  price: status.prices.bankTrackingEur,
                })
              : t("bankTrackingNone", { price: status.prices.bankTrackingEur })}
          </p>
        </div>

        {status.status === "past_due" && (
          <p className="flex items-start gap-2 rounded-md bg-amber-50 p-3 text-sm text-amber-800 dark:bg-amber-950 dark:text-amber-200">
            <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" />
            {t("statusPastDue")}
          </p>
        )}

        {status.cancelAtPeriodEnd && (
          <p className="text-sm text-muted-foreground">
            {t("cancelScheduled", { date: periodEnd })}
          </p>
        )}

        {onbeperkt && !status.cancelAtPeriodEnd && periodEnd && (
          <p className="text-sm text-muted-foreground">
            {t("renewsOn", { date: periodEnd })}
          </p>
        )}

        <p className="text-xs text-muted-foreground">
          {t("vatNote", { vat: status.prices.vatPercent })}
        </p>

        <div className="flex flex-wrap gap-2 border-t pt-4">
          {!onbeperkt && (
            <Button onClick={startCheckout} disabled={!canAct}>
              {t("upgrade")}
            </Button>
          )}
          {onbeperkt && status.cancelAtPeriodEnd && (
            <Button onClick={() => changeSubscription("resume")} disabled={!canAct}>
              {t("resume")}
            </Button>
          )}
          {onbeperkt && !status.cancelAtPeriodEnd && (
            <Button
              variant="outline"
              onClick={() => setConfirmCancel(true)}
              disabled={!canAct}
            >
              {t("cancel")}
            </Button>
          )}
          {status.hasCustomer && (
            <Button variant="outline" onClick={openPortal} disabled={!canAct}>
              {t("manage")}
            </Button>
          )}
        </div>
      </CardContent>

      <AlertDialog open={confirmCancel} onOpenChange={setConfirmCancel}>
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("cancel")}</AlertDialogTitle>
            <AlertDialogDescription>{t("cancelConfirm")}</AlertDialogDescription>
          </AlertDialogHeader>
          <AlertDialogFooter>
            <AlertDialogCancel>{t("resume")}</AlertDialogCancel>
            <AlertDialogAction onClick={() => changeSubscription("cancel")}>
              {t("cancel")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
