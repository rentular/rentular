"use client";

import { useState } from "react";
import { useTranslations } from "next-intl";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import { Loader2 } from "lucide-react";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
} from "@/components/ui/card";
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
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatDate } from "@/lib/dateLocale";
import { useDashboardUser } from "@/components/DashboardUserContext";
import type { SigningConnectionStatus } from "@/lib/signingTypes";
import { signingErrorKey } from "@/lib/signingTypes";

/**
 * The landlord's signing connection, read from the API on every mount and
 * never held in component state, so a reload, a second tab or another device
 * all show the same thing.
 *
 * Every path that ends in an approval email goes through one confirmation
 * first, because that email carries a Decline button Rentular cannot annotate
 * and declining locks the address for thirty days.
 */

/** Which entry point opened the confirmation, which decides whose address it names. */
type ConfirmShape = "connect" | "reconnect" | "ask_again" | "other_email";

/**
 * Shallow on purpose: one "@" and a dot in the domain, the same as a tenant's
 * address is checked against. Holosign is the only party that can say whether
 * an address can receive the approval, and it will not say, so a stricter rule
 * here would only block addresses that work.
 */
function looksLikeEmail(value: string): boolean {
  const parts = value.trim().split("@");
  if (parts.length !== 2) return false;
  const [local, domain] = parts;
  if (local.length === 0) return false;
  return domain.includes(".") && !domain.startsWith(".") && !domain.endsWith(".");
}

function sameAddress(a: string | null, b: string | null): boolean {
  if (!a || !b) return false;
  return a.trim().toLowerCase() === b.trim().toLowerCase();
}

/** True once the calendar day stored on the request has arrived. */
function dayHasArrived(ymd: string | null): boolean {
  if (!ymd) return true;
  const at = new Date(`${ymd}T00:00:00`);
  if (Number.isNaN(at.getTime())) return true;
  return at.getTime() <= Date.now();
}

export function HolosignConnectionCard({ apiUrl }: { apiUrl: string }) {
  const t = useTranslations("signing");
  const queryClient = useQueryClient();
  const { userEmail } = useDashboardUser();

  const [shape, setShape] = useState<ConfirmShape | null>(null);
  const [typedEmail, setTypedEmail] = useState("");
  const [disconnectOpen, setDisconnectOpen] = useState(false);
  const [busy, setBusy] = useState(false);
  const [errorCode, setErrorCode] = useState<string | null>(null);

  const { data: status, isLoading } = useQuery<SigningConnectionStatus | null>({
    queryKey: ["holosign-connection"],
    queryFn: async () => {
      const res = await fetch(`${apiUrl}/api/v1/holosign/connection`, {
        credentials: "include",
      });
      const json = res.ok ? await res.json() : null;
      return (json?.data as SigningConnectionStatus | undefined) ?? null;
    },
    refetchInterval: (query) => {
      const state = query.state.data?.state;
      if (state === "pending") return 30000;
      if (state === "approved") return 5000;
      return false;
    },
  });

  const lockedEmail = status?.email ?? null;
  const lockedUntil = status?.lockedUntil ? formatDate(status.lockedUntil) : "";

  /**
   * The message for a refused request. Two of the connect codes have copy of
   * their own that says more than the generic line does, so they are named
   * here; everything else goes through the shared lookup.
   */
  const errorMessage = (code: string | null): string | null => {
    if (!code) return null;
    if (code === "ASK_AGAIN_TOMORROW") return t("connect.askAgainTomorrow");
    if (code === "EMAIL_LOCKED" && lockedUntil) {
      return t("connect.emailStillLocked", { lockedUntil });
    }
    return t(signingErrorKey(code));
  };

  const openConfirm = (next: ConfirmShape) => {
    setErrorCode(null);
    setTypedEmail("");
    setShape(next);
  };

  const closeConfirm = () => {
    setShape(null);
    setTypedEmail("");
  };

  /** The address the confirmation names, which is also the one it will ask at. */
  const confirmAddress = (): string => {
    if (shape === "other_email") return typedEmail.trim();
    if (shape === "connect") return userEmail ?? status?.email ?? "";
    return status?.email ?? userEmail ?? "";
  };

  const typedIsLocked = shape === "other_email" && sameAddress(typedEmail, lockedEmail);
  const confirmReady =
    shape !== "other_email" || (looksLikeEmail(typedEmail) && !typedIsLocked);

  const post = async (path: string, body?: Record<string, string>) => {
    setBusy(true);
    setErrorCode(null);
    try {
      const res = await fetch(`${apiUrl}/api/v1/holosign/${path}`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body ?? {}),
      });
      const json = await res.json().catch(() => null);
      if (!res.ok) {
        setErrorCode(typeof json?.code === "string" ? json.code : "INTERNAL_ERROR");
        return false;
      }
      return true;
    } catch {
      setErrorCode("INTERNAL_ERROR");
      return false;
    } finally {
      setBusy(false);
      await queryClient.invalidateQueries({ queryKey: ["holosign-connection"] });
    }
  };

  const submitConfirm = async () => {
    // The address travels only when the landlord typed one: everywhere else the
    // API resolves it, from the account for a first connect and from the
    // connection itself for a reconnect.
    const body = shape === "other_email" ? { email: typedEmail.trim() } : undefined;
    const ok = await post("connect", body);
    if (ok) {
      toast.success(t("toasts.requestSent"));
      closeConfirm();
    }
  };

  const submitDisconnect = async () => {
    const ok = await post("disconnect");
    if (ok) {
      toast.success(t("toasts.disconnected"));
      setDisconnectOpen(false);
    }
  };

  const spinner = busy ? <Loader2 className="mr-2 h-4 w-4 animate-spin" /> : null;
  const dialogOpen = shape !== null || disconnectOpen;
  // A refused request is reported next to the action that was taken: inside the
  // open dialog, or under the card's own action once no dialog is open. The
  // reconnect state never carries red text, because nothing failed there.
  const cardError =
    dialogOpen || status?.state === "reconnect_required" ? null : errorMessage(errorCode);
  const dialogError = dialogOpen ? errorMessage(errorCode) : null;

  const dot = (tone: "green" | "amber" | "red") => (
    <span
      className={`inline-block h-2.5 w-2.5 rounded-full ${
        tone === "green" ? "bg-green-500" : tone === "red" ? "bg-red-500" : "bg-amber-500"
      }`}
    />
  );

  const body = () => {
    if (isLoading) {
      return <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />;
    }
    if (!status) {
      return <p className="text-sm text-muted-foreground">{t("errors.failed")}</p>;
    }

    switch (status.state) {
      case "pending": {
        const canAskAgain = dayHasArrived(status.askAgainFrom);
        return (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm font-medium" aria-live="polite">
              {dot("amber")}
              {t("connect.pending")}
            </div>
            <p className="text-xs text-muted-foreground">
              {t("connect.pendingSentTo", { email: status.email ?? "" })}
            </p>
            {status.expiresAt && (
              <p className="text-xs text-muted-foreground">
                {t("connect.pendingApproveBy", { date: formatDate(status.expiresAt) })}
              </p>
            )}
            <p className="text-sm text-muted-foreground">{t("connect.pendingNoEmail")}</p>
            <div className="space-y-1">
              <Button
                variant="outline"
                onClick={() => openConfirm("ask_again")}
                disabled={busy || !canAskAgain}
              >
                {t("connect.askAgainButton")}
              </Button>
              {!canAskAgain && (
                <p className="text-xs text-muted-foreground">{t("connect.askAgainTomorrow")}</p>
              )}
            </div>
          </div>
        );
      }

      case "approved":
        return (
          <div className="flex items-center gap-2 text-sm font-medium" aria-live="polite">
            {dot("amber")}
            {t("connect.approved")}
          </div>
        );

      case "connected":
        return (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm font-medium">
              {dot("green")}
              {t("connect.connected")}
            </div>
            {status.email && (
              <p className="text-xs text-muted-foreground">{status.email}</p>
            )}
            {status.connectedAt && (
              <p className="text-xs text-muted-foreground">
                {t("connect.connectedSince")} {formatDate(status.connectedAt)}
              </p>
            )}
            <p className="text-xs text-muted-foreground">{t("signatureType")}</p>
            <div className="flex justify-end">
              <Button
                variant="outline"
                className="text-destructive hover:text-destructive"
                onClick={() => {
                  setErrorCode(null);
                  setDisconnectOpen(true);
                }}
                disabled={busy}
              >
                {t("connect.disconnectButton")}
              </Button>
            </div>
          </div>
        );

      case "declined":
        return (
          <div className="space-y-3" role="alert">
            <div className="flex items-center gap-2 text-sm font-medium">
              {dot("red")}
              {t("connect.declinedTitle")}
            </div>
            <p className="text-sm text-muted-foreground">
              {t("connect.declinedBody", {
                declinedAt: formatDate(status.declinedAt),
                lockedUntil: formatDate(status.lockedUntil),
              })}
            </p>
            <Button onClick={() => openConfirm("other_email")} disabled={busy}>
              {t("connect.useOtherEmailButton")}
            </Button>
          </div>
        );

      case "expired":
        return (
          <div className="space-y-3" role="alert">
            <div className="flex items-center gap-2 text-sm font-medium">
              {dot("amber")}
              {t("connect.expiredTitle")}
            </div>
            <p className="text-sm text-muted-foreground">{t("connect.expiredBody")}</p>
            <Button onClick={() => openConfirm("ask_again")} disabled={busy}>
              {t("connect.askAgainButton")}
            </Button>
          </div>
        );

      case "reconnect_required":
        return (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm font-medium">
              {dot("amber")}
              {t("connect.reconnectTitle")}
            </div>
            <p className="text-sm text-muted-foreground">{t("connect.reconnectBody")}</p>
            {status.email && <p className="text-xs text-muted-foreground">{status.email}</p>}
            <Button onClick={() => openConfirm("reconnect")} disabled={busy}>
              {t("connect.reconnectButton")}
            </Button>
          </div>
        );

      case "not_connected":
      default:
        return (
          <div className="space-y-3">
            <div className="flex items-center gap-2 text-sm font-medium">
              {dot("amber")}
              {t("connect.notConnected")}
            </div>
            <p className="text-sm text-muted-foreground">{t("connect.notConnectedHelp")}</p>
            <Button onClick={() => openConfirm("connect")} disabled={busy}>
              {t("connect.connectButton")}
            </Button>
          </div>
        );
    }
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("connect.title")}</CardTitle>
        <CardDescription>{t("connect.intro")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-4">
        {body()}
        {cardError && <p className="text-sm text-red-700">{cardError}</p>}
      </CardContent>

      <AlertDialog
        open={shape !== null}
        onOpenChange={(open) => {
          if (!open) closeConfirm();
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("connect.connectConfirmTitle")}</AlertDialogTitle>
            <AlertDialogDescription>
              {t("connect.connectConfirmBody", { email: confirmAddress() })}
            </AlertDialogDescription>
          </AlertDialogHeader>

          {shape === "other_email" && (
            <div className="space-y-1.5">
              <Label htmlFor="signing-connect-email">{t("connect.emailLabel")}</Label>
              <Input
                id="signing-connect-email"
                type="email"
                value={typedEmail}
                onChange={(e) => setTypedEmail(e.target.value)}
                autoComplete="email"
                spellCheck={false}
              />
              <p className="text-xs text-muted-foreground">
                {t("connect.emailHint", {
                  lockedEmail: lockedEmail ?? "",
                  lockedUntil,
                })}
              </p>
              {typedIsLocked ? (
                <p className="text-xs text-red-700">
                  {t("connect.emailStillLocked", { lockedUntil })}
                </p>
              ) : typedEmail.trim() !== "" && !looksLikeEmail(typedEmail) ? (
                <p className="text-xs text-red-700">{t("connect.emailInvalid")}</p>
              ) : null}
            </div>
          )}

          {dialogError && <p className="text-sm text-red-700">{dialogError}</p>}

          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy || !confirmReady}
              onClick={(e) => {
                // The dialog stays open when the request is refused, so the
                // reason is read where the action was taken.
                e.preventDefault();
                void submitConfirm();
              }}
            >
              {spinner}
              {t("connect.connectConfirmAction")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>

      <AlertDialog
        open={disconnectOpen}
        onOpenChange={(open) => {
          if (!open) setDisconnectOpen(false);
        }}
      >
        <AlertDialogContent>
          <AlertDialogHeader>
            <AlertDialogTitle>{t("connect.disconnectTitle")}</AlertDialogTitle>
            <AlertDialogDescription>{t("connect.disconnectBody")}</AlertDialogDescription>
          </AlertDialogHeader>
          {dialogError && <p className="text-sm text-red-700">{dialogError}</p>}
          <AlertDialogFooter>
            <AlertDialogCancel disabled={busy}>{t("common.cancel")}</AlertDialogCancel>
            <AlertDialogAction
              disabled={busy}
              className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
              onClick={(e) => {
                e.preventDefault();
                void submitDisconnect();
              }}
            >
              {spinner}
              {t("connect.disconnectAction")}
            </AlertDialogAction>
          </AlertDialogFooter>
        </AlertDialogContent>
      </AlertDialog>
    </Card>
  );
}
