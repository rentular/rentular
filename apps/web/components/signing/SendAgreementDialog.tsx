"use client";

import { useEffect, useMemo, useState } from "react";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { toast } from "sonner";
import { AlertTriangle, Ban, FileText, Upload } from "lucide-react";
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from "@/components/ui/dialog";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { RadioGroup, RadioGroupItem } from "@/components/ui/radio-group";
import { Separator } from "@/components/ui/separator";
import LocaleDateInput from "@/components/LocaleDateInput";
import {
  SIGNING_FILE_MAX,
  signingErrorKey,
  type ClauseVerdict,
  type LeaseSigningState,
  type SigningParticular,
} from "@/lib/signingTypes";

/** The clause whose text needs a name before it can be printed. */
const EXPERT_CLAUSE_ID = "inventory_fixed_expert";

/**
 * The key the API reads the expert's name under. It is hardcoded here because
 * the state route lists the particulars for an empty clause selection, so a
 * descriptor that only exists once this clause is picked never appears in
 * `state.particulars`.
 */
const EXPERT_NAME_KEY = "clause.inventoryExpertName";

/**
 * The "there is none" label for each `text_or_none` particular, by label key.
 * Ticking it sends the key with an empty string, which is a real answer and not
 * the same as leaving the key out.
 */
const NONE_LABEL_KEY: Record<string, string> = {
  secondGivenName: "particulars.noSecondGivenName",
  chargesCommon: "particulars.noCommonCharges",
  chargesPrivate: "particulars.noPrivateCharges",
  quotities: "particulars.noCoOwnership",
};

/** Void last, so the list reads as "what you can have" before "what you cannot". */
const VERDICT_ORDER: Record<ClauseVerdict, number> = {
  enforceable: 0,
  permitted_unenforceable: 1,
  void: 2,
};

const BADGE_FOR_VERDICT: Record<
  ClauseVerdict,
  "default" | "secondary" | "destructive" | "outline"
> = {
  enforceable: "default",
  permitted_unenforceable: "outline",
  void: "destructive",
};

/** The party a per-party particular belongs to, or null for a lease-wide one. */
function subjectOf(particular: SigningParticular): string | null {
  const cut = particular.key.lastIndexOf(".");
  if (cut < 0) return null;
  const prefix = particular.key.slice(0, cut);
  return prefix.includes(".") ? null : prefix;
}

/** The options of a choice are labelled by the key's last segment. */
function optionLabelKey(particular: SigningParticular, option: string): string {
  const segment = particular.key.slice(particular.key.lastIndexOf(".") + 1);
  return `particulars.option.${segment}.${option}`;
}

/**
 * Send the rental agreement: pick the route, see who signs, answer what the
 * region's statute wants in writing, choose the clauses, or upload a PDF of
 * your own.
 *
 * The browser never decides whether a clause may be printed. It only refrains
 * from offering a control for one this lease cannot carry; the server refuses a
 * void clause whatever arrives.
 */
export function SendAgreementDialog({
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
  const tl = useTranslations("leases");

  const [route, setRoute] = useState<"generate" | "upload">("generate");
  const [clauseIds, setClauseIds] = useState<string[]>([]);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [noneFlags, setNoneFlags] = useState<Record<string, boolean>>({});
  const [expertName, setExpertName] = useState("");
  const [file, setFile] = useState<File | null>(null);
  const [dragging, setDragging] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [missing, setMissing] = useState<string[]>([]);

  // Opening the dialog starts a fresh document. Nothing carries over, including
  // a suggestion the landlord edited and then cancelled out of.
  useEffect(() => {
    if (!open) return;
    setRoute("generate");
    setClauseIds([]);
    setNoneFlags({});
    setExpertName("");
    setFile(null);
    setDragging(false);
    setBusy(false);
    setError(null);
    setMissing([]);
    const prefilled: Record<string, string> = {};
    for (const particular of state.particulars) {
      if (particular.suggestion)
        prefilled[particular.key] = particular.suggestion;
    }
    setAnswers(prefilled);
  }, [open, state.particulars]);

  const regionLabel = t(`region.${state.region}`);
  const leaseTypeLabel = useMemo(() => {
    const labels: Record<string, string> = {
      residential_long: tl("typeResidentialLong"),
      residential_short: tl("typeResidentialShort"),
      residential_lifetime: tl("typeLifetime"),
      student: tl("typeStudent"),
      commercial: tl("typeCommercial"),
    };
    return labels[state.leaseType] ?? state.leaseType;
  }, [state.leaseType, tl]);

  /** A particular the landlord has given an answer for. */
  const answered = (particular: SigningParticular): boolean => {
    if (particular.kind === "text_or_none" && noneFlags[particular.key])
      return true;
    return (answers[particular.key] ?? "").trim() !== "";
  };

  const answeredKeys = useMemo(() => {
    const set = new Set<string>();
    for (const particular of state.particulars) {
      if (particular.kind === "text_or_none" && noneFlags[particular.key]) {
        set.add(particular.key);
        continue;
      }
      if ((answers[particular.key] ?? "").trim() !== "")
        set.add(particular.key);
    }
    return set;
  }, [state.particulars, answers, noneFlags]);

  /**
   * Whether this answer is owed right now.
   *
   * `requiredWhen` turns an optional one on once the descriptor it names has
   * one of the listed values. `requiredUnless` turns a required one off once
   * every key it lists has an answer, which is how the Flemish choice between
   * the national register number and the birth data stays a choice instead of
   * becoming three mandatory fields.
   */
  const requiredNow = (particular: SigningParticular): boolean => {
    let required = particular.required;
    if (!required && particular.requiredWhen) {
      const current = (answers[particular.requiredWhen.key] ?? "").trim();
      required = particular.requiredWhen.values.includes(current);
    }
    if (
      required &&
      particular.requiredUnless &&
      particular.requiredUnless.length > 0 &&
      particular.requiredUnless.every((key) => answeredKeys.has(key))
    ) {
      required = false;
    }
    return required;
  };

  const missingEmail = state.recipients.some((r) => !r.email);

  const expertPicked = clauseIds.includes(EXPERT_CLAUSE_ID);
  const particularsOpen =
    route === "generate" &&
    state.particulars.some((p) => requiredNow(p) && !answered(p));
  const expertMissing =
    route === "generate" && expertPicked && expertName.trim() === "";

  const canSubmit =
    !busy &&
    !missingEmail &&
    (route === "upload" ? file !== null : !particularsOpen && !expertMissing);

  const sortedClauses = useMemo(
    () =>
      [...state.clauses].sort(
        (a, b) => VERDICT_ORDER[a.verdict] - VERDICT_ORDER[b.verdict],
      ),
    [state.clauses],
  );

  const toggleClause = (clauseId: string) => {
    setClauseIds((prev) =>
      prev.includes(clauseId)
        ? prev.filter((id) => id !== clauseId)
        : [...prev, clauseId],
    );
  };

  const pickFile = (picked: File | undefined) => {
    setError(null);
    if (!picked) {
      setFile(null);
      return;
    }
    if (!picked.name.toLowerCase().endsWith(".pdf")) {
      setFile(null);
      setError(t("errors.INVALID_UPLOAD"));
      return;
    }
    if (picked.size > SIGNING_FILE_MAX) {
      setFile(null);
      setError(t("errors.FILE_TOO_LARGE"));
      return;
    }
    setFile(picked);
  };

  /** The answers to send: only the keys the landlord actually answered. */
  const particularsPayload = (): Record<string, string> => {
    const out: Record<string, string> = {};
    for (const particular of state.particulars) {
      if (particular.kind === "text_or_none" && noneFlags[particular.key]) {
        out[particular.key] = "";
        continue;
      }
      const value = (answers[particular.key] ?? "").trim();
      if (value !== "") out[particular.key] = value;
    }
    if (expertPicked && expertName.trim() !== "") {
      out[EXPERT_NAME_KEY] = expertName.trim();
    }
    return out;
  };

  const refusalMessage = (body: Record<string, unknown>, code: string | null) =>
    t(signingErrorKey(code), {
      minutes:
        typeof body.retryAfterMinutes === "number" ? body.retryAfterMinutes : 0,
      months: typeof body.capMonths === "number" ? body.capMonths : 0,
    });

  const submit = async () => {
    setBusy(true);
    setError(null);
    setMissing([]);
    const base = `${apiUrl}/api/v1/leases/${leaseId}/signing`;
    try {
      let res: Response;
      if (route === "upload") {
        if (!file) {
          setError(t("errors.NO_FILE"));
          return;
        }
        // No content type is set by hand here. The browser writes the part
        // boundary itself, and it also writes the Origin header that the API's
        // CSRF check reads.
        const form = new FormData();
        form.append("file", file);
        res = await fetch(`${base}/agreement/upload`, {
          method: "POST",
          credentials: "include",
          body: form,
        });
      } else {
        res = await fetch(`${base}/agreement`, {
          method: "POST",
          credentials: "include",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            clauseIds,
            particulars: particularsPayload(),
          }),
        });
      }

      if (!res.ok) {
        const body = (await res.json().catch(() => ({}))) as Record<
          string,
          unknown
        >;
        const code = typeof body.code === "string" ? body.code : null;
        // A dead key is not a send failure: the document is stored, so the card
        // takes over with the reconnect banner and the row's own send again.
        if (code === "RECONNECT_REQUIRED") {
          await onSent();
          onOpenChange(false);
          return;
        }
        if (Array.isArray(body.missing)) {
          setMissing(
            body.missing.filter((k): k is string => typeof k === "string"),
          );
        }
        const message = refusalMessage(body, code);
        // The landlord needs to see the document that is already open, so the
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

  const routeOption = (
    value: "generate" | "upload",
    label: string,
    hint: string,
  ) => (
    <div
      className={`rounded-md border p-4 ${
        route === value
          ? "border-primary ring-2 ring-primary/20"
          : "border-border"
      }`}
    >
      <div className="flex items-center space-x-2">
        <RadioGroupItem value={value} id={`signing-route-${value}`} />
        <Label
          htmlFor={`signing-route-${value}`}
          className="cursor-pointer font-medium"
        >
          {label}
        </Label>
      </div>
      <p className="ml-6 mt-1 text-xs text-muted-foreground">{hint}</p>
    </div>
  );

  /** One particular, by kind. */
  const particularField = (particular: SigningParticular) => {
    const id = `particular-${particular.key}`;
    const required = requiredNow(particular);
    const flagged = missing.includes(particular.key);
    const label = t(`particulars.label.${particular.labelKey}`, {
      name: particular.subjectName ?? "",
    });
    const noneKey = NONE_LABEL_KEY[particular.labelKey];
    const isNone = noneFlags[particular.key] === true;

    return (
      <div key={particular.key} className="space-y-1">
        <Label
          // A radio group has no single control to point at: the id belongs to
          // each option, not to the group. htmlFor={id} here referenced an
          // element that does not exist, so the group had a visible label and
          // no programmatic one, and clicking the label did nothing. The group
          // is labelled by aria-labelledby instead.
          {...(particular.kind === "choice"
            ? { id: `${id}-label` }
            : { htmlFor: id })}
          className={flagged ? "text-red-700" : undefined}
        >
          {label}
          {required && <span className="ml-1 text-red-700">*</span>}
        </Label>

        {particular.kind === "choice" ? (
          <RadioGroup
            aria-labelledby={`${id}-label`}
            value={answers[particular.key] ?? ""}
            onValueChange={(next) =>
              setAnswers((prev) => ({ ...prev, [particular.key]: next }))
            }
            className="gap-1 pt-1"
          >
            {(particular.options ?? []).map((option) => (
              <div key={option} className="flex items-center space-x-2">
                <RadioGroupItem value={option} id={`${id}-${option}`} />
                <Label
                  htmlFor={`${id}-${option}`}
                  className="cursor-pointer font-normal"
                >
                  {t(optionLabelKey(particular, option))}
                </Label>
              </div>
            ))}
          </RadioGroup>
        ) : particular.kind === "date" ? (
          <LocaleDateInput
            id={id}
            value={answers[particular.key] ?? ""}
            onChange={(iso) =>
              setAnswers((prev) => ({ ...prev, [particular.key]: iso }))
            }
          />
        ) : (
          <div
            className={
              particular.kind === "text_or_none" ? "space-y-2" : undefined
            }
          >
            <Input
              id={id}
              value={answers[particular.key] ?? ""}
              maxLength={500}
              disabled={isNone}
              onChange={(e) =>
                setAnswers((prev) => ({
                  ...prev,
                  [particular.key]: e.target.value,
                }))
              }
            />
            {particular.kind === "text_or_none" && noneKey && (
              <div className="flex items-center gap-2">
                <label className="relative inline-flex cursor-pointer items-center">
                  <input
                    type="checkbox"
                    checked={isNone}
                    onChange={(e) =>
                      setNoneFlags((prev) => ({
                        ...prev,
                        [particular.key]: e.target.checked,
                      }))
                    }
                    className="peer sr-only"
                  />
                  <div className="h-6 w-11 rounded-full bg-muted after:absolute after:left-[2px] after:top-[2px] after:h-5 after:w-5 after:rounded-full after:bg-white after:transition-all peer-checked:bg-primary peer-checked:after:translate-x-full" />
                </label>
                <Label className="font-normal">
                  {t(noneKey, { name: particular.subjectName ?? "" })}
                </Label>
              </div>
            )}
          </div>
        )}

        {particular.suggestion && (
          <p className="text-xs text-muted-foreground">
            {t("particulars.domicileHint", {
              name: particular.subjectName ?? "",
            })}
          </p>
        )}
      </div>
    );
  };

  /** The particulars, with the either/or hint over each party's group. */
  const particularsSection = () => {
    const hinted = new Set<string>();
    return state.particulars.map((particular) => {
      const subject = subjectOf(particular);
      const needsHint =
        particular.requiredUnless !== null &&
        particular.requiredUnless.length > 0 &&
        subject !== null &&
        !hinted.has(subject);
      if (needsHint && subject) hinted.add(subject);
      return (
        <div key={particular.key} className="space-y-1">
          {needsHint && (
            <p className="text-xs text-muted-foreground">
              {t("particulars.registerOrBirthHint")}
            </p>
          )}
          {particularField(particular)}
        </div>
      );
    });
  };

  const clauseRow = (clauseId: string, verdict: ClauseVerdict) => {
    const reasonKey = `clauses.reason.${clauseId}.${state.region}`;
    const reason = t.has(reasonKey) ? t(reasonKey) : null;
    const on = clauseIds.includes(clauseId);
    const name = t.has(`clauses.name.${clauseId}`)
      ? t(`clauses.name.${clauseId}`)
      : clauseId;

    return (
      <div key={clauseId} className="rounded-lg border border-input px-4 py-3">
        <div className="flex items-center justify-between gap-4">
          <div className="min-w-0">
            <p className="text-sm font-medium">{name}</p>
          </div>
          <div className="flex shrink-0 items-center gap-2">
            <Badge variant={BADGE_FOR_VERDICT[verdict]}>
              {t(`verdict.${verdict}`)}
            </Badge>
            {verdict === "void" ? (
              // No control of any kind, and no disabled or hidden stand-in for
              // one. There is nothing here to click through.
              <Ban className="h-5 w-5 text-red-700" aria-hidden="true" />
            ) : (
              <button
                type="button"
                role="switch"
                aria-checked={on}
                aria-label={name}
                onClick={() => toggleClause(clauseId)}
                className={`relative inline-flex h-6 w-11 shrink-0 items-center rounded-full transition-colors ${
                  on ? "bg-primary" : "bg-muted"
                }`}
              >
                <span
                  className={`inline-block h-4 w-4 transform rounded-full bg-white transition-transform ${
                    on ? "translate-x-6" : "translate-x-1"
                  }`}
                />
              </button>
            )}
          </div>
        </div>
        {reason && (
          <p
            className={`mt-1 text-xs ${
              verdict === "void"
                ? "text-red-700"
                : verdict === "permitted_unenforceable"
                  ? "text-amber-800"
                  : "text-muted-foreground"
            }`}
          >
            {reason}
          </p>
        )}
        {clauseId === EXPERT_CLAUSE_ID && on && (
          <div className="mt-2 space-y-1">
            <Label htmlFor="clause-expert-name">
              {t("particulars.label.inventoryExpertName")}
              <span className="ml-1 text-red-700">*</span>
            </Label>
            <Input
              id="clause-expert-name"
              value={expertName}
              maxLength={500}
              onChange={(e) => setExpertName(e.target.value)}
            />
          </div>
        )}
      </div>
    );
  };

  const firstVoid = sortedClauses.findIndex((c) => c.verdict === "void");

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="max-h-[85vh] overflow-y-auto sm:max-w-lg">
        <DialogHeader>
          <DialogTitle>{t("send.agreementDialogTitle")}</DialogTitle>
          <DialogDescription>
            {t("send.agreementDialogDescription")}
          </DialogDescription>
        </DialogHeader>

        <div className="space-y-4">
          <RadioGroup
            value={route}
            onValueChange={(next) => {
              setRoute(next as "generate" | "upload");
              setError(null);
            }}
            className="space-y-2"
          >
            {routeOption(
              "generate",
              t("send.routeGenerate"),
              t("send.routeGenerateHint", { region: regionLabel }),
            )}
            {routeOption(
              "upload",
              t("send.routeUpload"),
              t("send.routeUploadHint"),
            )}
          </RadioGroup>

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
                        {t("send.recipientMissingEmail", {
                          name: recipient.name,
                        })}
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

          {route === "generate" && state.particulars.length > 0 && (
            <div className="space-y-3">
              <div>
                <p className="font-semibold">{t("particulars.heading")}</p>
                <p className="text-xs text-muted-foreground">
                  {t("particulars.hint", { region: regionLabel })}
                </p>
              </div>
              {particularsSection()}
            </div>
          )}

          {route === "generate" && state.annexRequired && (
            <p className="rounded-lg bg-muted p-3 text-xs text-muted-foreground">
              {t("send.annexNote", { region: regionLabel })}
            </p>
          )}

          {route === "generate" && (
            <div className="space-y-2">
              <div>
                <p className="font-semibold">{t("clauses.heading")}</p>
                <p className="text-xs text-muted-foreground">
                  {t("clauses.verdictsFor", {
                    region: regionLabel,
                    leaseType: leaseTypeLabel,
                  })}
                </p>
              </div>
              {sortedClauses.length === 0 ? (
                <p className="text-sm text-muted-foreground">
                  {t("clauses.none")}
                </p>
              ) : (
                sortedClauses.map((clause, index) => (
                  <div key={clause.clauseId} className="space-y-2">
                    {index === firstVoid && firstVoid > -1 && (
                      <>
                        <Separator />
                        <p className="text-sm font-semibold">
                          {t("clauses.unavailableHeading")}
                        </p>
                      </>
                    )}
                    {clauseRow(clause.clauseId, clause.verdict)}
                  </div>
                ))
              )}
            </div>
          )}

          {route === "upload" && (
            <div className="space-y-2">
              <div
                onDragOver={(e) => {
                  e.preventDefault();
                  setDragging(true);
                }}
                onDragLeave={() => setDragging(false)}
                onDrop={(e) => {
                  e.preventDefault();
                  setDragging(false);
                  pickFile(e.dataTransfer.files?.[0]);
                }}
                className={`flex flex-col items-center gap-2 rounded-xl border-2 border-dashed p-6 text-center text-sm transition-colors ${
                  dragging
                    ? "border-primary bg-primary/5"
                    : "border-muted-foreground/30"
                }`}
              >
                {file ? (
                  <FileText className="h-8 w-8 text-muted-foreground" />
                ) : (
                  <Upload className="h-8 w-8 text-muted-foreground" />
                )}
                <p>
                  {file
                    ? t("upload.fileChosen", { name: file.name })
                    : t("upload.drop")}
                </p>
                {file && (
                  <p className="text-xs text-muted-foreground">
                    {(file.size / 1000000).toFixed(1)} MB
                  </p>
                )}
                <label className="cursor-pointer text-primary underline underline-offset-4">
                  {t("upload.pick")}
                  <input
                    type="file"
                    className="sr-only"
                    accept="application/pdf,.pdf"
                    onChange={(e) => pickFile(e.target.files?.[0])}
                  />
                </label>
              </div>
              <p className="text-xs text-muted-foreground">
                {t("upload.limits")}
              </p>
              <p className="text-xs text-muted-foreground">
                {t("upload.signaturePageNote")}
              </p>
            </div>
          )}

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
