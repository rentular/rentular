"use client";

import { useEffect, useState, type ReactNode } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { useQuery, useQueryClient } from "@tanstack/react-query";
import { toast } from "sonner";
import {
  AlertTriangle,
  CheckCircle2,
  CircleSlash,
  Clock,
  FileText,
  Hourglass,
  Loader2,
} from "lucide-react";
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from "@/components/ui/alert-dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { downloadBlob } from "@/components/leases/FormalNotice";
import { SigningReconnectBanner } from "@/components/signing/SigningReconnectBanner";
import { SendAgreementDialog } from "@/components/signing/SendAgreementDialog";
import { SendKeyReceiptDialog } from "@/components/signing/SendKeyReceiptDialog";
import { formatDate } from "@/lib/dateLocale";
import {
  signingErrorKey,
  type LeaseSigningState,
  type SigningDocumentStatus,
  type SigningDocumentView,
} from "@/lib/signingTypes";

/** The two documents a lease carries, in the order the card shows them. */
type DocKind = "agreement" | "keyReceipt";
const DOC_KINDS: DocKind[] = ["agreement", "keyReceipt"];

/** A fixed ASCII file name per kind, matching the one the API sends. */
const FILE_NAME: Record<DocKind, string> = {
  agreement: "rental-agreement.pdf",
  keyReceipt: "key-receipt.pdf",
};

const BADGE_VARIANT: Record<
  SigningDocumentStatus,
  "default" | "secondary" | "destructive" | "outline"
> = {
  draft: "outline",
  sending: "outline",
  sent: "secondary",
  partially_signed: "secondary",
  completed: "default",
  send_failed: "destructive",
  expired: "outline",
  voided: "outline",
};

/**
 * How often to read the state again, exactly as the UI contract sets it: five
 * seconds while something is on its way to the provider, a minute while a
 * document is out for signature, and not at all once every document has
 * reached a state it will not leave by itself.
 */
function pollInterval(state: LeaseSigningState | null | undefined): number | false {
  if (!state) return false;
  const views = [state.documents.agreement, state.documents.keyReceipt];
  if (views.some((d) => d?.status === "sending")) return 5000;
  if (views.some((d) => d?.status === "sent" || d?.status === "partially_signed")) {
    return 60000;
  }
  return false;
}

function iconFor(status: SigningDocumentStatus): ReactNode {
  const shared = "h-4 w-4 shrink-0 text-muted-foreground";
  switch (status) {
    case "sending":
      return <Loader2 className={`${shared} animate-spin`} />;
    case "sent":
    case "partially_signed":
      return <Clock className={shared} />;
    case "completed":
      return <CheckCircle2 className={shared} />;
    case "send_failed":
      return <AlertTriangle className={shared} />;
    case "expired":
      return <Hourglass className={shared} />;
    case "voided":
      return <CircleSlash className={shared} />;
    default:
      return <FileText className={shared} />;
  }
}

/**
 * The signing block on a lease: the rental agreement and the key receipt, each
 * with its own status and its own actions, neither waiting on the other.
 *
 * Whether an action is offered at all comes from `canSend` in the state the API
 * returns. This component takes no edit flag and reads no role of its own,
 * because the lease page has none to give it, and the API refuses every
 * mutation below manager whatever the browser happens to show.
 */
export function SigningCard({
  leaseId,
  apiUrl,
}: {
  leaseId: string;
  apiUrl: string;
}) {
  const t = useTranslations("signing");
  const queryClient = useQueryClient();
  const base = `${apiUrl}/api/v1/leases/${leaseId}/signing`;

  const { data, isLoading, dataUpdatedAt } = useQuery<LeaseSigningState | null>({
    queryKey: ["lease-signing", leaseId],
    queryFn: async () => {
      const res = await fetch(base, { credentials: "include" });
      if (!res.ok) return null;
      return ((await res.json()).data ?? null) as LeaseSigningState | null;
    },
    refetchInterval: (query) => pollInterval(query.state.data),
  });

  const [openDialog, setOpenDialog] = useState<DocKind | null>(null);
  const [busy, setBusy] = useState<DocKind | null>(null);
  const [rowError, setRowError] = useState<Partial<Record<DocKind, string>>>({});
  /**
   * The read a send was fired against. The row stays on `sending` until a
   * newer read has come back, so a status that would otherwise flicker through
   * two states in a few hundred milliseconds is shown as the one thing that is
   * actually happening.
   */
  const [sendFloor, setSendFloor] = useState<Partial<Record<DocKind, number>>>({});

  useEffect(() => {
    setSendFloor((prev) => {
      let changed = false;
      const next = { ...prev };
      for (const kind of DOC_KINDS) {
        if (next[kind] !== undefined && next[kind] !== dataUpdatedAt) {
          delete next[kind];
          changed = true;
        }
      }
      return changed ? next : prev;
    });
  }, [dataUpdatedAt]);

  const invalidate = () =>
    queryClient.invalidateQueries({ queryKey: ["lease-signing", leaseId] });

  const refusalText = (body: Record<string, unknown>, code: string | null) =>
    t(signingErrorKey(code), {
      minutes: typeof body.retryAfterMinutes === "number" ? body.retryAfterMinutes : 0,
      months: typeof body.capMonths === "number" ? body.capMonths : 0,
    });

  /**
   * Send a stored document again, or withdraw or discard one. Both post to the
   * existing row: nothing is regenerated and nothing is uploaded a second time.
   */
  const act = async (
    kind: DocKind,
    documentId: string,
    action: "send" | "withdraw",
    announce: string | null,
  ) => {
    setBusy(kind);
    setRowError((prev) => ({ ...prev, [kind]: undefined }));
    const firedAt = dataUpdatedAt;
    try {
      const res = await fetch(`${base}/${documentId}/${action}`, {
        method: "POST",
        credentials: "include",
      });
      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        const code = typeof body.code === "string" ? body.code : null;
        // A dead key shows the banner the refetched state brings up, and no
        // error: nothing was sent and nothing went wrong with the document.
        if (code !== "RECONNECT_REQUIRED") {
          setRowError((prev) => ({ ...prev, [kind]: refusalText(body, code) }));
        }
        await invalidate();
        return;
      }
      if (action === "send") {
        setSendFloor((prev) => ({ ...prev, [kind]: firedAt }));
      }
      if (announce) toast.success(announce);
      await invalidate();
    } catch {
      setRowError((prev) => ({ ...prev, [kind]: t("errors.failed") }));
    } finally {
      setBusy(null);
    }
  };

  const download = async (kind: DocKind, documentId: string) => {
    setBusy(kind);
    setRowError((prev) => ({ ...prev, [kind]: undefined }));
    try {
      const ok = await downloadBlob(`${base}/${documentId}/pdf`, FILE_NAME[kind]);
      if (!ok) setRowError((prev) => ({ ...prev, [kind]: t("errors.failed") }));
    } catch {
      setRowError((prev) => ({ ...prev, [kind]: t("errors.failed") }));
    } finally {
      setBusy(null);
    }
  };

  if (isLoading) {
    return (
      <Card>
        <CardContent className="p-4">
          <Skeleton className="h-24 w-full" />
        </CardContent>
      </Card>
    );
  }

  if (!data) return null;

  const state = data;
  const connected = state.connectionState === "connected";
  const reconnectRequired = state.connectionState === "reconnect_required";
  /** A connection that can neither send nor be repaired from this card. */
  const notConnected = !connected && !reconnectRequired;

  const bothUntouched = DOC_KINDS.every((kind) => {
    const view = state.documents[kind];
    return view === null || view.status === "draft";
  });

  const notConnectedHint = (
    <div className="space-y-1">
      <p className="text-xs text-muted-foreground">{t("documents.notConnectedHint")}</p>
      <Link
        href="/settings?tab=signing"
        className="text-xs font-medium text-navy underline"
      >
        {t("documents.openSettings")}
      </Link>
    </div>
  );

  const discardControl = (kind: DocKind, view: SigningDocumentView, asLink: boolean) => (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          type="button"
          variant={asLink ? "link" : "outline"}
          size="sm"
          className={asLink ? "h-auto p-0" : "shrink-0"}
          disabled={busy === kind}
        >
          {t("documents.discardButton")}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>{t("documents.discardConfirmTitle")}</AlertDialogTitle>
          <AlertDialogDescription>
            {t("documents.discardConfirmBody")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy === kind}>
            {t("common.cancel")}
          </AlertDialogCancel>
          <AlertDialogAction
            disabled={busy === kind}
            onClick={() => void act(kind, view.id, "withdraw", null)}
          >
            {t("documents.discardButton")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  const withdrawControl = (kind: DocKind, view: SigningDocumentView) => (
    <AlertDialog>
      <AlertDialogTrigger asChild>
        <Button
          type="button"
          variant="outline"
          size="sm"
          className="shrink-0"
          disabled={busy === kind}
        >
          {t("documents.withdrawButton")}
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            {kind === "agreement"
              ? t("documents.withdrawAgreementTitle")
              : t("documents.withdrawKeyReceiptTitle")}
          </AlertDialogTitle>
          <AlertDialogDescription>
            {kind === "agreement"
              ? t("documents.withdrawAgreementBody")
              : t("documents.withdrawKeyReceiptBody")}
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy === kind}>
            {t("common.cancel")}
          </AlertDialogCancel>
          <AlertDialogAction
            disabled={busy === kind}
            onClick={() =>
              void act(kind, view.id, "withdraw", t("toasts.withdrawn"))
            }
          >
            {t("documents.withdrawAction")}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  );

  const sendAgainButton = (kind: DocKind, view: SigningDocumentView) => (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className="shrink-0"
      // It cannot succeed until the account is connected again, so it is shown
      // and refused here rather than shown and refused by the server.
      disabled={busy === kind || reconnectRequired}
      onClick={() => void act(kind, view.id, "send", t("toasts.sent"))}
    >
      {t("documents.sendAgainButton")}
    </Button>
  );

  const openDialogButton = (kind: DocKind, label: string, primary: boolean) => (
    <Button
      type="button"
      variant={primary ? "default" : "outline"}
      size="sm"
      className="shrink-0"
      disabled={busy === kind || reconnectRequired}
      onClick={() => setOpenDialog(kind)}
    >
      {label}
    </Button>
  );

  /** One document row: its status, its detail lines, and its own actions. */
  const row = (kind: DocKind) => {
    const view = state.documents[kind];
    const name =
      kind === "agreement"
        ? t("documents.agreementName")
        : t("documents.keyReceiptName");
    // The floor keeps a just-sent row on `sending` until a newer read lands.
    const flooring = sendFloor[kind] !== undefined;
    const status: SigningDocumentStatus = flooring
      ? "sending"
      : (view?.status ?? "draft");

    const detail: ReactNode[] = [];
    let action: ReactNode = null;
    /**
     * Whether this row's action is a send. Only a send is replaced by the
     * not-connected hint: a discard, a withdraw and a download all still work
     * on a lease whose signing account has gone away, and a stored draft that
     * cannot be sent would otherwise be left with no way to clear it.
     */
    let actionIsSend = false;

    if (status === "sending") {
      // No action at all while a send is in flight.
      if (view?.sendingSlow && !flooring) {
        detail.push(<span key="slow">{t("documents.sendingSlow")}</span>);
      }
    } else if (!view) {
      action = openDialogButton(kind, t("documents.sendButton"), kind === "agreement");
      actionIsSend = true;
    } else if (view.status === "draft" && !view.canResend) {
      // The row holds this lease's one open slot for this kind, so no send is
      // offered: the server could only answer DOCUMENT_IN_FLIGHT. Discarding it
      // is the one thing that moves the lease forward.
      detail.push(<span key="incomplete">{t("documents.incompleteDraft")}</span>);
      action = discardControl(kind, view, false);
    } else if (view.status === "draft") {
      detail.push(<span key="waiting">{t("documents.waitingToSend")}</span>);
      // Discard sits under the detail line rather than beside send again, so
      // the row still has one button. It is a control like any other, so it
      // goes away with the rest of them when the API says this caller may not
      // send.
      if (state.canSend) {
        detail.push(
          <span key="discard" className="block">
            {discardControl(kind, view, true)}
          </span>,
        );
      }
      action = sendAgainButton(kind, view);
      actionIsSend = true;
    } else if (view.status === "sent" || view.status === "partially_signed") {
      const signed = view.signers.filter((s) => s.signedAt !== null).map((s) => s.name);
      const waiting = view.signers.filter((s) => s.signedAt === null).map((s) => s.name);
      if (signed.length > 0) {
        detail.push(
          <span key="signed">{t("documents.signedBy", { names: signed.join(", ") })}</span>,
        );
      }
      if (waiting.length > 0) {
        detail.push(
          <span key="waiting">
            {t("documents.awaitingFrom", { names: waiting.join(", ") })}
          </span>,
        );
      }
      if (view.expiresAt) {
        detail.push(
          <span key="expires">
            {t("documents.expiresOn", { date: formatDate(view.expiresAt) })}
          </span>,
        );
      }
      action = withdrawControl(kind, view);
    } else if (view.status === "completed") {
      if (view.completedAt) {
        detail.push(
          <span key="completed">
            {t("documents.completedOn", { date: formatDate(view.completedAt) })}
          </span>,
        );
      }
      detail.push(<span key="signature">{t("signatureType")}</span>);
      if (view.undeliveredTo.length > 0) {
        detail.push(
          <span key="undelivered" className="text-amber-800">
            {t("documents.undelivered", { names: view.undeliveredTo.join(", ") })}
          </span>,
        );
      }
      if (view.hasPdf) {
        action = (
          <Button
            type="button"
            variant="outline"
            size="sm"
            className="shrink-0"
            disabled={busy === kind}
            onClick={() => void download(kind, view.id)}
          >
            {t("documents.downloadButton")}
          </Button>
        );
      }
    } else if (view.status === "send_failed") {
      detail.push(
        <span key="failed">
          {t(signingErrorKey(view.errorCode), {
            minutes: view.retryAfterMinutes ?? 0,
            months: view.capMonths ?? 0,
          })}
        </span>,
      );
      // The bytes are still here, so the same document goes out again. Without
      // them the row is closed and a fresh document starts from the dialog.
      action = view.canResend
        ? sendAgainButton(kind, view)
        : openDialogButton(kind, t("documents.sendAgainButton"), false);
      actionIsSend = true;
    } else if (view.status === "expired") {
      if (view.expiresAt) {
        detail.push(
          <span key="expired">
            {t("documents.expiredOn", { date: formatDate(view.expiresAt) })}
          </span>,
        );
      }
      action = openDialogButton(kind, t("documents.sendAgainButton"), false);
      actionIsSend = true;
    } else if (view.status === "voided") {
      // The status word carries it. No detail line.
      action = openDialogButton(kind, t("documents.sendAgainButton"), false);
      actionIsSend = true;
    }

    // Every action on this row comes from the API's own answer. A caller the
    // API says may not send sees the status and nothing else.
    if (!state.canSend) {
      action = null;
    } else if (notConnected && actionIsSend) {
      action = notConnectedHint;
    }

    const error = rowError[kind];

    return (
      <li key={kind} className="rounded-lg border p-2">
        <div className="flex flex-wrap items-center justify-between gap-2">
          <span className="flex min-w-0 items-center gap-2 text-sm">
            {iconFor(status)}
            <span className="truncate">{name}</span>
            <Badge
              variant={BADGE_VARIANT[status]}
              className={
                status === "sending"
                  ? "border-transparent bg-amber-100 text-amber-800"
                  : status === "expired" || status === "voided"
                    ? "text-muted-foreground"
                    : undefined
              }
            >
              {t(`status.${status}`)}
            </Badge>
          </span>
          {action}
        </div>
        {detail.length > 0 && (
          <div className="mt-1 space-y-0.5 text-xs text-muted-foreground">{detail}</div>
        )}
        {error && <p className="mt-1 text-xs text-red-700">{error}</p>}
      </li>
    );
  };

  return (
    <Card>
      <CardHeader>
        <CardTitle>{t("documents.title")}</CardTitle>
        <CardDescription>{t("connect.intro")}</CardDescription>
      </CardHeader>
      <CardContent className="space-y-3">
        <SigningReconnectBanner show={reconnectRequired} />

        {bothUntouched && (
          <div className="space-y-1 rounded-lg bg-muted p-3">
            <p className="font-semibold">{t("documents.emptyHeading")}</p>
            <p className="text-sm text-muted-foreground">{t("documents.emptyBody")}</p>
          </div>
        )}

        <ul className="space-y-2">{DOC_KINDS.map((kind) => row(kind))}</ul>
      </CardContent>

      <SendAgreementDialog
        leaseId={leaseId}
        apiUrl={apiUrl}
        state={state}
        open={openDialog === "agreement"}
        onOpenChange={(next) => setOpenDialog(next ? "agreement" : null)}
        onSent={invalidate}
      />
      <SendKeyReceiptDialog
        leaseId={leaseId}
        apiUrl={apiUrl}
        state={state}
        open={openDialog === "keyReceipt"}
        onOpenChange={(next) => setOpenDialog(next ? "keyReceipt" : null)}
        onSent={invalidate}
      />
    </Card>
  );
}
