"use client";

import { useEffect, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { AlertTriangle, Plus, Trash2 } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import LocaleDateInput from "@/components/LocaleDateInput";
import { todayInZone } from "@/lib/dateLocale";
import { signingErrorKey, type LeaseSigningState } from "@/lib/signingTypes";

/** The bounds the API's own schema enforces, mirrored so nothing travels in vain. */
const MAX_KEY_ROWS = 30;
const MAX_METER_ROWS = 20;
const KEY_DESCRIPTION_MAX = 120;
const METER_NAME_MAX = 120;
const METER_INDEX_MAX = 60;
const MIN_KEY_COUNT = 1;
const MAX_KEY_COUNT = 99;

interface KeyRow {
  description: string;
  /** Kept as text while typing so the field can be cleared and retyped. */
  count: string;
}

interface MeterRow {
  name: string;
  index: string;
}

function validCount(value: string): boolean {
  if (!/^\d+$/.test(value.trim())) return false;
  const n = Number(value);
  return Number.isInteger(n) && n >= MIN_KEY_COUNT && n <= MAX_KEY_COUNT;
}

/**
 * Send the key receipt: which way the keys went, when, what changed hands, the
 * meter readings and whether a lock was changed.
 *
 * It works whether or not an agreement was ever sent for this lease, and it
 * prefills nothing from a previous receipt. A handover and a return are
 * different facts, and a lease normally produces one of each.
 */
export function SendKeyReceiptDialog({
  leaseId,
  apiUrl,
  state,
  open,
  onOpenChange,
  onSent,
}: {
  leaseId: string;
  apiUrl: string;
  state: LeaseSigningState;
  open: boolean;
  onOpenChange: (open: boolean) => void;
  onSent: () => void | Promise<void>;
}) {
  const t = useTranslations("signing");

  const [direction, setDirection] = useState("");
  const [handoverDate, setHandoverDate] = useState("");
  const [keys, setKeys] = useState<KeyRow[]>([{ description: "", count: "1" }]);
  const [meters, setMeters] = useState<MeterRow[]>([]);
  const [lockChange, setLockChange] = useState("none");
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  // Every receipt starts empty but for the date, which defaults to today
  // because that is the day a handover is almost always recorded on.
  useEffect(() => {
    if (!open) return;
    setDirection("");
    setHandoverDate(todayInZone());
    setKeys([{ description: "", count: "1" }]);
    setMeters([]);
    setLockChange("none");
    setBusy(false);
    setError(null);
  }, [open]);

  const missingEmail = state.recipients.some((r) => !r.email);

  const keysValid =
    keys.length > 0 &&
    keys.every((row) => row.description.trim() !== "" && validCount(row.count));
  const metersValid = meters.every(
    (row) => row.name.trim() !== "" && row.index.trim() !== "",
  );

  const canSubmit =
    !busy &&
    !missingEmail &&
    direction !== "" &&
    /^\d{4}-\d{2}-\d{2}$/.test(handoverDate) &&
    keysValid &&
    metersValid;

  const submit = async () => {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch(
        `${apiUrl}/api/v1/leases/${leaseId}/signing/key-receipt`,
        {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            direction,
            handoverDate,
            keys: keys.map((row) => ({
              description: row.description.trim(),
              count: Number(row.count),
            })),
            meters: meters.map((row) => ({
              name: row.name.trim(),
              index: row.index.trim(),
            })),
            lockChange,
          }),
        },
      );

      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as Record<string, unknown>;
        const code = typeof body.code === "string" ? body.code : null;
        // A dead key is not a send failure: the receipt is stored, so the card
        // takes over with the reconnect banner and the row's own send again.
        if (code === "RECONNECT_REQUIRED") {
          await onSent();
          onOpenChange(false);
          return;
        }
        const message = t(signingErrorKey(code), {
          minutes:
            typeof body.retryAfterMinutes === "number" ? body.retryAfterMinutes : 0,
          months: typeof body.capMonths === "number" ? body.capMonths : 0,
        });
        // The landlord needs to see the receipt that is already open, so the
        // message travels as a toast and the dialog gets out of the way.
        if (code === "DOCUMENT_IN_FLIGHT") {
          toast.error(message);
          await onSent();
          onOpenChange(false);
          return;
        }
        setError(message);
        return;
      }

      toast.success(t("toasts.sent"));
      await onSent();
      onOpenChange(false);
    } catch {
      setError(t("errors.failed"));
    } finally {
      setBusy(false);
    }
  };

  const radioOption = (group: string, value: string, label: string) => (
    <div className="flex items-center space-x-2">
      <RadioGroupItem value={value} id={`${group}-${value}`} />
      <Label htmlFor={`${group}-${value}`} className="cursor-pointer font-normal">
        {label}
      </Label>
    </div>
  );

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("send.keyReceiptDialogTitle")}</DialogTitle>
          <DialogDescription>{t("send.keyReceiptDialogDescription")}</DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-1 rounded-lg bg-muted p-3">
            <p className="font-semibold">{t("send.recipientsHeading")}</p>
            <ul className="space-y-1">
              {state.recipients.map((recipient) => (
                <li key={recipient.signerKey} className="text-sm">
                  <span className="flex flex-wrap items-center gap-x-2">
                    <span className="font-medium">
                      {recipient.order + 1}. {recipient.name}
                    </span>
                    <span className="text-xs text-muted-foreground">
                      {t(`role.${recipient.role}`)}
                    </span>
                    {recipient.email && (
                      <span className="text-xs text-muted-foreground">
                        {recipient.email}
                      </span>
                    )}
                  </span>
                  {!recipient.email && (
                    <span className="mt-1 flex flex-wrap items-center gap-1 text-xs text-red-700">
                      <AlertTriangle className="h-3.5 w-3.5 shrink-0" />
                      <span>
                        {t("send.recipientMissingEmail", { name: recipient.name })}
                      </span>
                      <Link href="/tenants" className="font-medium underline">
                        {t("send.recipientFixHint", { name: recipient.name })}
                      </Link>
                    </span>
                  )}
                </li>
              ))}
            </ul>
          </div>

          <RadioGroup value={direction} onValueChange={setDirection} className="gap-1">
            {radioOption("receipt-direction", "in", t("send.directionIn"))}
            {radioOption("receipt-direction", "out", t("send.directionOut"))}
          </RadioGroup>

          <div className="space-y-1">
            <Label htmlFor="receipt-handover-date">{t("send.handoverDate")}</Label>
            <LocaleDateInput
              id="receipt-handover-date"
              value={handoverDate}
              onChange={setHandoverDate}
            />
          </div>

          <div className="space-y-2">
            <p className="font-semibold">{t("send.keysHeading")}</p>
            {keys.map((row, index) => (
              <div key={index} className="flex gap-2">
                <div className="min-w-0 flex-1">
                  <Input
                    aria-label={t("send.keyDescription")}
                    placeholder={t("send.keyDescription")}
                    value={row.description}
                    maxLength={KEY_DESCRIPTION_MAX}
                    onChange={(e) =>
                      setKeys((prev) =>
                        prev.map((r, i) =>
                          i === index ? { ...r, description: e.target.value } : r,
                        ),
                      )
                    }
                  />
                </div>
                <Input
                  aria-label={t("send.keyCount")}
                  type="number"
                  inputMode="numeric"
                  min={MIN_KEY_COUNT}
                  max={MAX_KEY_COUNT}
                  step={1}
                  className="w-20 shrink-0"
                  value={row.count}
                  onChange={(e) =>
                    setKeys((prev) =>
                      prev.map((r, i) =>
                        i === index ? { ...r, count: e.target.value } : r,
                      ),
                    )
                  }
                />
                {keys.length > 1 && (
                  <Button
                    type="button"
                    variant="outline"
                    size="icon"
                    aria-label={t("send.remove")}
                    className="shrink-0 text-muted-foreground hover:text-destructive"
                    onClick={() => setKeys((prev) => prev.filter((_, i) => i !== index))}
                  >
                    <Trash2 className="h-4 w-4" />
                  </Button>
                )}
              </div>
            ))}
            {keys.length < MAX_KEY_ROWS && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() =>
                  setKeys((prev) => [...prev, { description: "", count: "1" }])
                }
              >
                <Plus className="mr-2 h-4 w-4" />
                {t("send.addKey")}
              </Button>
            )}
          </div>

          <div className="space-y-2">
            <p className="font-semibold">{t("send.metersHeading")}</p>
            {meters.map((row, index) => (
              <div key={index} className="flex gap-2">
                <div className="min-w-0 flex-1">
                  <Input
                    aria-label={t("send.meterName")}
                    placeholder={t("send.meterName")}
                    value={row.name}
                    maxLength={METER_NAME_MAX}
                    onChange={(e) =>
                      setMeters((prev) =>
                        prev.map((r, i) =>
                          i === index ? { ...r, name: e.target.value } : r,
                        ),
                      )
                    }
                  />
                </div>
                <div className="min-w-0 flex-1">
                  <Input
                    aria-label={t("send.meterIndex")}
                    placeholder={t("send.meterIndex")}
                    value={row.index}
                    maxLength={METER_INDEX_MAX}
                    onChange={(e) =>
                      setMeters((prev) =>
                        prev.map((r, i) =>
                          i === index ? { ...r, index: e.target.value } : r,
                        ),
                      )
                    }
                  />
                </div>
                <Button
                  type="button"
                  variant="outline"
                  size="icon"
                  aria-label={t("send.remove")}
                  className="shrink-0 text-muted-foreground hover:text-destructive"
                  onClick={() => setMeters((prev) => prev.filter((_, i) => i !== index))}
                >
                  <Trash2 className="h-4 w-4" />
                </Button>
              </div>
            ))}
            {meters.length < MAX_METER_ROWS && (
              <Button
                type="button"
                variant="outline"
                size="sm"
                onClick={() => setMeters((prev) => [...prev, { name: "", index: "" }])}
              >
                <Plus className="mr-2 h-4 w-4" />
                {t("send.addMeter")}
              </Button>
            )}
          </div>

          <div className="space-y-2">
            <p className="font-semibold">{t("send.lockHeading")}</p>
            <RadioGroup value={lockChange} onValueChange={setLockChange} className="gap-1">
              {radioOption("receipt-lock", "none", t("send.lockNone"))}
              {radioOption("receipt-lock", "landlord", t("send.lockByLandlord"))}
              {radioOption("receipt-lock", "tenant", t("send.lockByTenant"))}
            </RadioGroup>
          </div>

          <p className="rounded-lg bg-muted p-3 text-xs text-muted-foreground">
            {t("send.inventoryNote")}
          </p>

          {error && <p className="text-sm text-red-700">{error}</p>}

          <p className="text-xs text-muted-foreground">{t("signatureType")}</p>
        </div>

        <DialogFooter className="gap-2">
          <Button
            type="button"
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={busy}
          >
            {t("common.cancel")}
          </Button>
          <Button type="button" onClick={submit} disabled={!canSubmit}>
            {busy ? t("send.sending") : t("send.sendButton")}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  );
}
