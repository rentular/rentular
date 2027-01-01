"use client";

import { useState, useEffect, useCallback } from "react";
import { useSearchParams } from "next/navigation";
import { useLocale, useTranslations } from "next-intl";
import { TrendingUp, Calculator, AlertTriangle, Check, X as XIcon } from "lucide-react";
import { toast } from "sonner";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Card, CardContent } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Textarea } from "@/components/ui/textarea";
import { Skeleton } from "@/components/ui/skeleton";
import { epcBadgeClass } from "@/lib/epc";
import { formatDate } from "@/lib/dateLocale";
import { BrusselsEpcNote, type BrusselsEpcInfo } from "@/components/BrusselsEpcNote";
import { WalloniaPebNote, type WalloniaPebInfo } from "@/components/WalloniaPebNote";
import { FlandersAnnouncedNote, type FlandersAnnouncedRestriction } from "@/components/FlandersAnnouncedNote";
import {
  Table,
  TableHeader,
  TableBody,
  TableHead,
  TableRow,
  TableCell,
} from "@/components/ui/table";
import {
  Dialog,
  DialogContent,
  DialogHeader,
  DialogTitle,
  DialogFooter,
} from "@/components/ui/dialog";
import {
  Select,
  SelectTrigger,
  SelectValue,
  SelectContent,
  SelectItem,
} from "@/components/ui/select";

/**
 * What the apply did, as the API reports it. The months beyond the remainder
 * sweep's six-month lookback are never billed automatically, so that count is
 * shown as a warning rather than a line of routine bookkeeping (D-37).
 */
interface ApplySchedule {
  raisedRows: number;
  skippedRows: number;
  resubmitted: number;
  leftAtOldRent: number;
  unbilledMonths: number;
}

interface Property {
  id: string;
  name: string;
  city: string;
  epcLabel?: string;
}

interface Tenant {
  id: string;
  firstName: string;
  lastName: string;
}

interface Lease {
  id: string;
  propertyId: string;
  tenantIds?: string[];
  type: string;
  region: string;
  status: string;
  startDate: string;
  monthlyRent: string;
  indexationEnabled?: boolean;
  // Set when the contract postpones its first indexation past the first
  // anniversary. Null or absent means the first anniversary.
  indexationFirstDate?: string | null;
}

interface CalcResult {
  baseRent: number;
  baseIndex: number;
  currentIndex: number;
  newRent: number;
  unrestrictedNewRent: number;
  difference: number;
  effectiveDate: string;
  // Legal anniversary date of this indexation.
  indexationDate: string;
  // Rent due dates the new rent may start from, newest first, default first.
  effectiveDateOptions: string[];
  region: string;
  epcLabel?: string | null;
  epcRestricted?: boolean;
  correctionApplied?: boolean;
  epcIndexationFactor?: number;
  correctionMonth?: number | null;
  formulaNote?: string;
  brussels?: BrusselsEpcInfo | null;
  wallonia?: WalloniaPebInfo | null;
  announcedRestriction?: FlandersAnnouncedRestriction | null;
  indexationBlocked?: string | null;
  latestIndex: number;
  latestIndexMonth: string;
  newRentAtLatest: number;
  canApply: boolean;
  applicableFrom: string;
  nextAnniversary: string;
  // The saved lease the calculation ran on, of which this page reads one field.
  lease?: { indexationFirstDate?: string | null };
}

/** Local midnight of a YYYY-MM-DD value, or null when it is missing or unreadable. */
function parseCalendarDate(value?: string | null): Date | null {
  if (!value || !/^\d{4}-\d{2}-\d{2}/.test(value)) return null;
  const [y, m, d] = value.slice(0, 10).split("-").map(Number) as [number, number, number];
  return new Date(y, m - 1, d);
}

function getNextIndexationDate(startDate: string, indexationFirstDate?: string | null): Date {
  const start = new Date(startDate);
  const now = new Date();
  const anniversary = new Date(start);
  anniversary.setFullYear(now.getFullYear());
  if (anniversary <= now) {
    anniversary.setFullYear(now.getFullYear() + 1);
  }
  const first = parseCalendarDate(indexationFirstDate);
  if (!first || anniversary >= first) return anniversary;
  // The contract postpones its first indexation, so the next one the landlord
  // may actually claim is the first anniversary on or after that date. The year
  // is worked out with numbers rather than by stepping, so a far-future date
  // costs nothing.
  const month = anniversary.getMonth();
  const day = anniversary.getDate();
  const inYear = (year: number): Date =>
    new Date(year, month, Math.min(day, new Date(year, month + 1, 0).getDate()));
  const candidate = inYear(first.getFullYear());
  return candidate < first ? inYear(first.getFullYear() + 1) : candidate;
}

function getLastIndexationDate(startDate: string, indexationFirstDate?: string | null): Date {
  const next = getNextIndexationDate(startDate, indexationFirstDate);
  const last = new Date(next);
  last.setFullYear(last.getFullYear() - 1);
  return last;
}

// Whole calendar days between two dates, ignoring the time of day (so it doesn't
// shave a day off just because "now" is past midnight).
function wholeDaysBetween(from: Date, to: Date): number {
  const a = new Date(from.getFullYear(), from.getMonth(), from.getDate());
  const b = new Date(to.getFullYear(), to.getMonth(), to.getDate());
  return Math.round((b.getTime() - a.getTime()) / (1000 * 60 * 60 * 24));
}

function daysSinceLastIndexation(startDate: string, indexationFirstDate?: string | null): number {
  return wholeDaysBetween(getLastIndexationDate(startDate, indexationFirstDate), new Date());
}

function daysUntilNextIndexation(startDate: string, indexationFirstDate?: string | null): number {
  return wholeDaysBetween(new Date(), getNextIndexationDate(startDate, indexationFirstDate));
}

function getIndexationStatus(
  startDate: string,
  indexationFirstDate?: string | null
): "overdue" | "due_soon" | "ok" {
  const daysUntil = daysUntilNextIndexation(startDate, indexationFirstDate);
  const first = parseCalendarDate(indexationFirstDate);
  const now = new Date();
  if (first && new Date(now.getFullYear(), now.getMonth(), now.getDate()) < first) {
    // The postponement is what decides the next date, so this contract has
    // never been indexable and nothing about it is overdue yet.
    return daysUntil <= 30 ? "due_soon" : "ok";
  }
  const daysSince = daysSinceLastIndexation(startDate, indexationFirstDate);
  if (daysSince > 365) return "overdue";
  if (daysUntil <= 30) return "due_soon";
  return "ok";
}

const ROW_HIGHLIGHT = " bg-[hsl(var(--primary))]/10 ring-2 ring-inset ring-[hsl(var(--primary))]";
const CARD_HIGHLIGHT = " ring-2 ring-[hsl(var(--primary))]";

export default function IndexationPage() {
  const t = useTranslations("indexation");
  const tc = useTranslations("dashboard");
  const locale = useLocale();
  // Deep link from the indexation alert digest: /indexation?lease=<id>
  const searchParams = useSearchParams();
  const highlightLeaseId = searchParams.get("lease");
  const [leases, setLeases] = useState<Lease[]>([]);
  const [properties, setProperties] = useState<Property[]>([]);
  const [tenants, setTenants] = useState<Tenant[]>([]);
  const [loading, setLoading] = useState(true);
  const [previewLease, setPreviewLease] = useState<Lease | null>(null);
  const [calc, setCalc] = useState<CalcResult | null>(null);
  const [calcLoading, setCalcLoading] = useState(false);
  const [calcError, setCalcError] = useState<string | null>(null);
  // Apply flow: step 1 = calculation + custom rent, step 2 = editable email.
  const [step, setStep] = useState<"preview" | "email">("preview");
  const [customRent, setCustomRent] = useState<string>("");
  // Rent due date the new rent starts from (one of calc.effectiveDateOptions).
  const [effectiveDate, setEffectiveDate] = useState<string>("");
  const [emailSubject, setEmailSubject] = useState("");
  const [emailBody, setEmailBody] = useState("");
  const [emailBusy, setEmailBusy] = useState(false);
  const [sendNotification, setSendNotification] = useState(true);
  const [applying, setApplying] = useState(false);
  const [applyResult, setApplyResult] = useState<ApplySchedule | null>(null);
  const [raiseByLease, setRaiseByLease] = useState<
    Record<string, { canApply: boolean; raiseAmount: number }>
  >({});

  const apiUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";

  const fetchData = useCallback(async () => {
    try {
      const [leasesRes, propsRes, tenantsRes, raiseRes] = await Promise.all([
        fetch(`${apiUrl}/api/v1/leases`, { credentials: "include" }),
        fetch(`${apiUrl}/api/v1/properties`, { credentials: "include" }),
        fetch(`${apiUrl}/api/v1/tenants`, { credentials: "include" }),
        fetch(`${apiUrl}/api/v1/indexation/raise-summary`, { credentials: "include" }),
      ]);
      if (leasesRes.ok) {
        const json = await leasesRes.json();
        setLeases(json.data || []);
      }
      if (propsRes.ok) {
        const json = await propsRes.json();
        setProperties(json.data || []);
      }
      if (tenantsRes.ok) {
        const json = await tenantsRes.json();
        setTenants(json.data || []);
      }
      if (raiseRes.ok) {
        const json = await raiseRes.json();
        const map: Record<string, { canApply: boolean; raiseAmount: number }> = {};
        for (const r of json.data || []) {
          map[r.leaseId] = { canApply: r.canApply, raiseAmount: r.raiseAmount };
        }
        setRaiseByLease(map);
      }
    } catch {
      toast.error(tc("toast.loadFailed") || "Failed to load data");
    } finally {
      setLoading(false);
    }
  }, [apiUrl, tc]);

  useEffect(() => {
    fetchData();
  }, [fetchData]);

  // Month-based health index status: warn when last month's index is overdue.
  const [indexStatus, setIndexStatus] = useState<{
    isStale: boolean;
    expectedMonth: string | null;
    latestMonth: string | null;
  } | null>(null);
  useEffect(() => {
    let cancelled = false;
    fetch(`${apiUrl}/api/v1/indexation/health-index`, { credentials: "include" })
      .then((res) => (res.ok ? res.json() : null))
      .then((json) => {
        if (!cancelled && json) setIndexStatus(json);
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [apiUrl]);

  // Bring the deep-linked lease into view once the list has rendered.
  useEffect(() => {
    if (loading || !highlightLeaseId) return;
    document
      .getElementById(`lease-${highlightLeaseId}`)
      ?.scrollIntoView({ behavior: "smooth", block: "center" });
  }, [loading, highlightLeaseId]);

  // Fetch the calculated (possible) rent whenever a lease preview is opened.
  useEffect(() => {
    if (!previewLease) {
      setCalc(null);
      setCalcError(null);
      return;
    }
    let cancelled = false;
    setCalc(null);
    setCalcError(null);
    setCalcLoading(true);
    setStep("preview");
    setEffectiveDate("");
    setEmailSubject("");
    setEmailBody("");
    setSendNotification(true);
    fetch(`${apiUrl}/api/v1/indexation/calculate/${previewLease.id}`, {
      credentials: "include",
    })
      .then(async (res) => {
        const json = await res.json().catch(() => ({}));
        if (cancelled) return;
        if (res.ok) {
          const c = json as CalcResult;
          setCalc(c);
          setEffectiveDate(c.effectiveDate);
          // Default the editable rent to the official indexed amount.
          setCustomRent((c.canApply ? c.newRent : c.newRentAtLatest).toFixed(2));
        } else setCalcError(json?.error || "Failed to calculate");
      })
      .catch(() => {
        if (!cancelled) setCalcError("Network error");
      })
      .finally(() => {
        if (!cancelled) setCalcLoading(false);
      });
    return () => {
      cancelled = true;
    };
  }, [previewLease, apiUrl]);

  // Filter active leases with indexation enabled
  const activeLeases = leases.filter(
    (l) => l.status === "active" && l.indexationEnabled !== false
  );

  // Sort: most overdue first, then by next due date ascending
  const sortedLeases = [...activeLeases].sort((a, b) => {
    const statusA = getIndexationStatus(a.startDate, a.indexationFirstDate);
    const statusB = getIndexationStatus(b.startDate, b.indexationFirstDate);
    const order = { overdue: 0, due_soon: 1, ok: 2 };
    if (order[statusA] !== order[statusB]) return order[statusA] - order[statusB];
    return (
      daysUntilNextIndexation(a.startDate, a.indexationFirstDate) -
      daysUntilNextIndexation(b.startDate, b.indexationFirstDate)
    );
  });

  // Disabled indexation leases
  const disabledLeases = leases.filter(
    (l) => l.status === "active" && l.indexationEnabled === false
  );

  // Stats
  const overdueCount = activeLeases.filter(
    (l) => getIndexationStatus(l.startDate, l.indexationFirstDate) === "overdue"
  ).length;
  const dueSoonCount = activeLeases.filter(
    (l) => getIndexationStatus(l.startDate, l.indexationFirstDate) === "due_soon"
  ).length;
  const epcRestrictedCount = activeLeases.filter((l) => {
    const prop = properties.find((p) => p.id === l.propertyId);
    return prop?.epcLabel && ["E", "F", "G"].includes(prop.epcLabel) && ["flanders", "brussels"].includes(l.region);
  }).length;

  const getProp = (id: string) => properties.find((p) => p.id === id);
  const getTenantNames = (ids?: string[]) => {
    if (!ids || ids.length === 0) return "-";
    return ids
      .map((id) => {
        const tenant = tenants.find((tn) => tn.id === id);
        return tenant ? `${tenant.firstName} ${tenant.lastName}` : "";
      })
      .filter(Boolean)
      .join(", ") || "-";
  };

  const statusBadgeConfig: Record<string, { variant: "default" | "secondary" | "destructive" | "outline"; className: string; label: string }> = {
    overdue: { variant: "destructive", className: "", label: t("statusOverdue") },
    due_soon: { variant: "secondary", className: "bg-yellow-100 text-yellow-700 border-transparent", label: t("statusDueSoon") },
    ok: { variant: "default", className: "bg-green-100 text-green-700 border-transparent", label: t("statusOk") },
  };

  // Official indexed rent at the anniversary (the hard cap for the custom rent).
  const officialRent = calc ? calc.newRent : 0;
  const customRentNum = Number(customRent);
  const customRentValid =
    customRent !== "" && !Number.isNaN(customRentNum) && customRentNum > 0 && customRentNum <= officialRent + 0.005;
  const isOverride = calc ? customRentNum < officialRent - 0.005 : false;

  // Step 1 -> 2: ask the API to build the notification email (with the official
  // calculation and, when rounded down, a note of both amounts). Fully editable.
  const handlePrepareEmail = async (leaseId: string) => {
    if (!customRentValid) return;
    setEmailBusy(true);
    try {
      const res = await fetch(`${apiUrl}/api/v1/indexation/preview/${leaseId}`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          ...(isOverride ? { overrideNewRent: customRentNum } : {}),
          ...(effectiveDate ? { effectiveDate } : {}),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        setEmailSubject(json.subject || "");
        setEmailBody(json.body || "");
        setStep("email");
      } else {
        toast.error(json?.error || t("emailPrepareFailed"));
      }
    } catch {
      toast.error(tc("toast.networkError"));
    } finally {
      setEmailBusy(false);
    }
  };

  // Step 2: apply the (possibly rounded-down) rent and, if requested, send the
  // edited email to the tenant.
  const handleApplyIndexation = async (leaseId: string) => {
    if (!customRentValid) return;
    setApplying(true);
    try {
      const res = await fetch(`${apiUrl}/api/v1/indexation/apply/${leaseId}`, {
        method: "POST",
        credentials: "include",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          newRent: customRentNum,
          subject: emailSubject,
          body: emailBody,
          sendNotification,
          ...(effectiveDate ? { effectiveDate } : {}),
        }),
      });
      const json = await res.json().catch(() => ({}));
      if (res.ok) {
        toast.success(tc("toast.updated"));
        setPreviewLease(null);
        // An API that does not report the schedule yet opens nothing, so a
        // half-finished deploy just leaves the page as it was.
        const schedule = json?.schedule;
        if (schedule && typeof schedule === "object") {
          setApplyResult({
            raisedRows: Number(schedule.raisedRows) || 0,
            skippedRows: Number(schedule.skippedRows) || 0,
            resubmitted: Number(schedule.resubmitted) || 0,
            leftAtOldRent: Number(schedule.leftAtOldRent) || 0,
            unbilledMonths: Number(schedule.unbilledMonths) || 0,
          });
        }
        fetchData();
      } else {
        toast.error(json?.error || tc("toast.saveFailed"));
      }
    } catch {
      toast.error(tc("toast.networkError"));
    } finally {
      setApplying(false);
    }
  };

  // When indexation can't be applied yet (first year / less than a year since the
  // last one), show the rent at the LATEST published index -- how much it has
  // already risen -- instead of the anniversary figure.
  const shownNewRent = calc ? (calc.canApply ? calc.newRent : calc.newRentAtLatest) : 0;
  const shownIncrease =
    calc && previewLease ? shownNewRent - Number(previewLease.monthlyRent) : 0;

  return (
    <div className="space-y-6">
      <div className="flex flex-col gap-4 sm:flex-row sm:items-center sm:justify-between">
        <div>
          <h1 className="text-2xl font-bold">{t("title")}</h1>
          <p className="text-muted-foreground">
            {t("subtitle")}
          </p>
        </div>
        <Button>
          <Calculator className="mr-1 h-4 w-4" />
          {t("calculate")}
        </Button>
      </div>

      {indexStatus?.isStale && (
        <p className="flex items-center gap-2 rounded-md border border-yellow-200 bg-yellow-50 px-3 py-2 text-xs text-yellow-800 dark:border-yellow-900 dark:bg-yellow-950 dark:text-yellow-200">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          {indexStatus.expectedMonth
            ? t("healthIndexOverdue", {
                month: indexStatus.expectedMonth,
                latest: indexStatus.latestMonth ?? "-",
              })
            : t("healthIndexMissing")}
        </p>
      )}

      {/* Stats */}
      <div className="grid grid-cols-1 gap-4 md:grid-cols-3">
        <Card>
          <CardContent className="p-6">
            <p className="text-sm text-muted-foreground">{t("overdueIndexations")}</p>
            <p className={`mt-2 text-3xl font-bold ${overdueCount > 0 ? "text-red-600" : ""}`}>{overdueCount}</p>
            <p className="mt-1 text-xs text-muted-foreground">{t("leasesOverdue")}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-6">
            <p className="text-sm text-muted-foreground">{t("nextIndexation")}</p>
            <p className={`mt-2 text-3xl font-bold ${dueSoonCount > 0 ? "text-yellow-600" : ""}`}>{dueSoonCount}</p>
            <p className="mt-1 text-xs text-muted-foreground">{t("leasesUpcoming")}</p>
          </CardContent>
        </Card>
        <Card>
          <CardContent className="p-6">
            <p className="text-sm text-muted-foreground">{t("epcRestrictions")}</p>
            <p className="mt-2 text-3xl font-bold">{epcRestrictedCount}</p>
            <p className="mt-1 text-xs text-muted-foreground">{t("leasesRestricted")}</p>
          </CardContent>
        </Card>
      </div>

      {/* EPC warning */}
      {epcRestrictedCount > 0 && (
        <div className="flex items-start gap-3 rounded-lg border border-yellow-200 bg-yellow-50 p-4 dark:border-yellow-900 dark:bg-yellow-950">
          <AlertTriangle className="mt-0.5 h-5 w-5 text-yellow-600" />
          <div>
            <p className="text-sm font-medium text-yellow-800 dark:text-yellow-200">
              {t("epcWarningTitle")}
            </p>
            <p className="mt-1 text-sm text-yellow-700 dark:text-yellow-300">
              {t("epcWarningDescription")}
            </p>
          </div>
        </div>
      )}

      {/* Skeleton loading */}
      {loading && (
        <>
          <div className="hidden md:block">
            <Card>
              <Table>
                <TableHeader>
                  <TableRow>
                    {Array.from({ length: 6 }).map((_, i) => (
                      <TableHead key={i}><Skeleton className="h-4 w-20" /></TableHead>
                    ))}
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {Array.from({ length: 3 }).map((_, i) => (
                    <TableRow key={i}>
                      {Array.from({ length: 6 }).map((_, j) => (
                        <TableCell key={j}><Skeleton className="h-4 w-full" /></TableCell>
                      ))}
                    </TableRow>
                  ))}
                </TableBody>
              </Table>
            </Card>
          </div>
          <div className="md:hidden space-y-3">
            {Array.from({ length: 3 }).map((_, i) => (
              <Skeleton key={i} className="h-28 w-full rounded-lg" />
            ))}
          </div>
        </>
      )}

      {/* Lease list */}
      {!loading && sortedLeases.length === 0 && disabledLeases.length === 0 && (
        <div className="flex flex-col items-center justify-center rounded-xl border border-dashed py-16">
          <TrendingUp className="h-12 w-12 text-muted-foreground" />
          <h3 className="mt-4 text-lg font-medium">{t("emptyTitle")}</h3>
          <p className="mt-1 text-sm text-muted-foreground">
            {t("emptyDescription")}
          </p>
        </div>
      )}

      {!loading && (sortedLeases.length > 0 || disabledLeases.length > 0) && (
        <>
          {/* Desktop table */}
          <div className="hidden md:block">
            <Card>
              <Table>
                <TableHeader>
                  <TableRow>
                    <TableHead className="text-xs uppercase">{t("property") || "Property"}</TableHead>
                    <TableHead className="text-xs uppercase">{t("tenantLabel") || "Tenant"}</TableHead>
                    <TableHead className="text-right text-xs uppercase">{t("rent") || "Rent"}</TableHead>
                    <TableHead className="text-right text-xs uppercase">{t("raiseColumn")}</TableHead>
                    <TableHead className="text-xs uppercase">{t("nextDue")}</TableHead>
                    <TableHead className="text-xs uppercase">{t("statusLabel") || "Status"}</TableHead>
                  </TableRow>
                </TableHeader>
                <TableBody>
                  {sortedLeases.map((lease) => {
                    const prop = getProp(lease.propertyId);
                    const status = getIndexationStatus(lease.startDate, lease.indexationFirstDate);
                    const daysUntil = daysUntilNextIndexation(lease.startDate, lease.indexationFirstDate);
                    const nextDate = getNextIndexationDate(lease.startDate, lease.indexationFirstDate);
                    const epcRestricted = prop?.epcLabel && ["E", "F", "G"].includes(prop.epcLabel) && ["flanders", "brussels"].includes(lease.region);

                    return (
                      <TableRow
                        key={lease.id}
                        id={`lease-${lease.id}`}
                        className={`cursor-pointer ${status === "overdue" ? "bg-red-50/30" : ""}${lease.id === highlightLeaseId ? ROW_HIGHLIGHT : ""}`}
                        onClick={() => setPreviewLease(lease)}
                      >
                        <TableCell>
                          <div className="flex items-center gap-2">
                            <span className="font-medium">{prop?.name || lease.propertyId}</span>
                            {prop?.epcLabel && (
                              <Badge
                                variant="outline"
                                className={`text-xs ${epcBadgeClass(prop.epcLabel)}${epcRestricted ? " ring-1 ring-orange-400" : ""}`}
                              >
                                EPC {prop.epcLabel}
                              </Badge>
                            )}
                          </div>
                          <p className="text-xs text-muted-foreground">{prop?.city || ""}</p>
                        </TableCell>
                        <TableCell className="text-sm">{getTenantNames(lease.tenantIds)}</TableCell>
                        <TableCell className="text-right text-sm font-medium">&euro;{lease.monthlyRent}/m</TableCell>
                        <TableCell className="text-right text-sm">
                          {(() => {
                            const r = raiseByLease[lease.id];
                            if (!r || r.raiseAmount <= 0.005)
                              return <span className="text-muted-foreground">-</span>;
                            return (
                              <span
                                className={`font-medium ${r.canApply ? "text-green-700 dark:text-green-400" : "text-muted-foreground"}`}
                                title={r.canApply ? undefined : t("raiseNotYet")}
                              >
                                +&euro;{r.raiseAmount.toFixed(2)}
                              </span>
                            );
                          })()}
                        </TableCell>
                        <TableCell className="text-sm">
                          <div>
                            <span>{formatDate(nextDate)}</span>
                            {status === "overdue" ? (
                              <p className="text-xs font-medium text-red-600">
                                {t("daysOverdue", { days: Math.abs(daysUntil) })}
                              </p>
                            ) : (
                              <p className="text-xs text-muted-foreground">
                                {t("daysUntil", { days: daysUntil })}
                              </p>
                            )}
                          </div>
                        </TableCell>
                        <TableCell>
                          <Badge
                            variant={statusBadgeConfig[status]?.variant || "outline"}
                            className={statusBadgeConfig[status]?.className || ""}
                          >
                            {statusBadgeConfig[status]?.label || status}
                          </Badge>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                  {disabledLeases.map((lease) => {
                    const prop = getProp(lease.propertyId);
                    return (
                      <TableRow
                        key={lease.id}
                        id={`lease-${lease.id}`}
                        className={`opacity-60${lease.id === highlightLeaseId ? ROW_HIGHLIGHT : ""}`}
                      >
                        <TableCell>
                          <span className="font-medium">{prop?.name || lease.propertyId}</span>
                        </TableCell>
                        <TableCell className="text-sm">{getTenantNames(lease.tenantIds)}</TableCell>
                        <TableCell className="text-right text-sm font-medium">&euro;{lease.monthlyRent}/m</TableCell>
                        <TableCell className="text-right text-sm text-muted-foreground">-</TableCell>
                        <TableCell className="text-sm">-</TableCell>
                        <TableCell>
                          <Badge variant="outline">{t("indexationOff")}</Badge>
                        </TableCell>
                      </TableRow>
                    );
                  })}
                </TableBody>
              </Table>
            </Card>
          </div>

          {/* Mobile cards */}
          <div className="md:hidden space-y-3">
            {sortedLeases.map((lease) => {
              const prop = getProp(lease.propertyId);
              const status = getIndexationStatus(lease.startDate, lease.indexationFirstDate);
              const daysUntil = daysUntilNextIndexation(lease.startDate, lease.indexationFirstDate);
              const nextDate = getNextIndexationDate(lease.startDate, lease.indexationFirstDate);
              const epcRestricted = prop?.epcLabel && ["E", "F", "G"].includes(prop.epcLabel) && ["flanders", "brussels"].includes(lease.region);

              return (
                <Card
                  key={lease.id}
                  id={`lease-${lease.id}`}
                  className={`cursor-pointer ${status === "overdue" ? "border-red-300 bg-red-50/30" : ""}${lease.id === highlightLeaseId ? CARD_HIGHLIGHT : ""}`}
                  onClick={() => setPreviewLease(lease)}
                >
                  <CardContent className="p-5">
                    <div className="flex items-center justify-between">
                      <div>
                        <div className="flex items-center gap-2">
                          <h3 className="font-semibold">{prop?.name || lease.propertyId}</h3>
                          <Badge
                            variant={statusBadgeConfig[status]?.variant || "outline"}
                            className={statusBadgeConfig[status]?.className || ""}
                          >
                            {statusBadgeConfig[status]?.label || status}
                          </Badge>
                          {prop?.epcLabel && (
                            <Badge
                              variant="outline"
                              className={`${epcBadgeClass(prop.epcLabel)}${epcRestricted ? " ring-1 ring-orange-400" : ""}`}
                            >
                              EPC {prop.epcLabel}
                            </Badge>
                          )}
                        </div>
                        <p className="mt-1 text-sm text-muted-foreground">
                          {getTenantNames(lease.tenantIds)} &middot; {prop?.city || ""}
                        </p>
                      </div>
                      <div className="text-right">
                        <p className="font-semibold">&euro;{lease.monthlyRent}/m</p>
                        {(() => {
                          const r = raiseByLease[lease.id];
                          if (!r || r.raiseAmount <= 0.005) return null;
                          return (
                            <p
                              className={`text-xs font-medium ${r.canApply ? "text-green-700 dark:text-green-400" : "text-muted-foreground"}`}
                            >
                              {t("raiseColumn")}: +&euro;{r.raiseAmount.toFixed(2)}
                            </p>
                          );
                        })()}
                        <p className="text-xs text-muted-foreground">
                          {t("nextDue")}: {formatDate(nextDate)}
                        </p>
                        {status === "overdue" ? (
                          <p className="text-xs font-medium text-red-600">
                            {t("daysOverdue", { days: Math.abs(daysUntil) })}
                          </p>
                        ) : (
                          <p className="text-xs text-muted-foreground">
                            {t("daysUntil", { days: daysUntil })}
                          </p>
                        )}
                      </div>
                    </div>
                  </CardContent>
                </Card>
              );
            })}

            {/* Disabled indexation leases */}
            {disabledLeases.length > 0 && (
              <>
                <div className="mt-6 flex items-center gap-2 text-sm text-muted-foreground">
                  <XIcon className="h-4 w-4" />
                  <span>{t("indexationDisabled")} ({disabledLeases.length})</span>
                </div>
                {disabledLeases.map((lease) => {
                  const prop = getProp(lease.propertyId);
                  return (
                    <Card
                      key={lease.id}
                      id={`lease-${lease.id}`}
                      className={`opacity-60${lease.id === highlightLeaseId ? CARD_HIGHLIGHT : ""}`}
                    >
                      <CardContent className="p-5">
                        <div className="flex items-center justify-between">
                          <div>
                            <div className="flex items-center gap-2">
                              <h3 className="font-semibold">{prop?.name || lease.propertyId}</h3>
                              <Badge variant="outline">{t("indexationOff")}</Badge>
                            </div>
                            <p className="mt-1 text-sm text-muted-foreground">
                              {getTenantNames(lease.tenantIds)}
                            </p>
                          </div>
                          <div className="text-right">
                            <p className="font-semibold">&euro;{lease.monthlyRent}/m</p>
                          </div>
                        </div>
                      </CardContent>
                    </Card>
                  );
                })}
              </>
            )}
          </div>
        </>
      )}

      {/* Indexation preview dialog */}
      <Dialog open={!!previewLease} onOpenChange={(open) => !open && setPreviewLease(null)}>
        {previewLease && (
          <DialogContent className="max-h-[88vh] overflow-y-auto sm:max-w-3xl">
            <DialogHeader>
              <DialogTitle>{t("previewTitle") || "Indexation Preview"}</DialogTitle>
            </DialogHeader>
            <div className="space-y-4">
              <div className="grid grid-cols-2 gap-4 text-sm">
                <div>
                  <span className="text-muted-foreground">{t("property")}:</span>
                  <p className="font-medium">{getProp(previewLease.propertyId)?.name || previewLease.propertyId}</p>
                </div>
                <div>
                  <span className="text-muted-foreground">{t("tenantLabel")}:</span>
                  <p className="font-medium">{getTenantNames(previewLease.tenantIds)}</p>
                </div>
              </div>

              {calcLoading && (
                <div className="space-y-2">
                  <Skeleton className="h-20 w-full rounded-lg" />
                  <Skeleton className="h-4 w-2/3" />
                </div>
              )}

              {!calcLoading && calcError && (
                <div className="flex items-start gap-3 rounded-lg border border-red-200 bg-red-50 p-4 dark:border-red-900 dark:bg-red-950">
                  <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-red-600" />
                  <div>
                    <p className="text-sm font-medium text-red-800 dark:text-red-200">{t("calcErrorTitle")}</p>
                    <p className="mt-1 text-sm text-red-700 dark:text-red-300">{calcError}</p>
                    <p className="mt-1 text-xs text-red-600/80 dark:text-red-400/80">{t("calcErrorHint")}</p>
                  </div>
                </div>
              )}

              {!calcLoading && calc && (
                <>
                  <div className="rounded-lg border bg-muted/40 p-4">
                    <div className="flex items-end justify-between gap-3">
                      <div>
                        <p className="text-xs text-muted-foreground">{t("currentRent")}</p>
                        <p className="text-lg font-medium">&euro;{Number(previewLease.monthlyRent).toFixed(2)}</p>
                      </div>
                      <TrendingUp className="mb-1 h-5 w-5 shrink-0 text-muted-foreground" />
                      <div className="text-right">
                        <p className="text-xs text-muted-foreground">
                          {calc.canApply ? t("possibleRent") : t("risenSoFar")}
                        </p>
                        <p className="text-2xl font-bold text-green-700 dark:text-green-400">&euro;{shownNewRent.toFixed(2)}</p>
                      </div>
                    </div>
                    <div className="mt-3 flex items-center justify-between border-t pt-3 text-sm">
                      <span className="text-muted-foreground">{t("increaseVsCurrent")}</span>
                      <span className={`font-medium ${shownIncrease > 0 ? "text-green-700 dark:text-green-400" : ""}`}>
                        {shownIncrease >= 0 ? "+" : ""}
                        &euro;{shownIncrease.toFixed(2)}/m
                      </span>
                    </div>
                    <div className="mt-1 flex items-center justify-between text-sm">
                      <span className="text-muted-foreground">{t("effectiveDateLabel")}</span>
                      <span className="font-medium">{formatDate(effectiveDate || calc.effectiveDate)}</span>
                    </div>
                    {!calc.canApply && (
                      <p className="mt-3 border-t pt-3 text-xs text-muted-foreground">
                        {t(
                          calc.lease?.indexationFirstDate &&
                            calc.lease.indexationFirstDate === calc.applicableFrom
                            ? "notApplicableUntilDeferred"
                            : "notApplicableUntil",
                          { date: formatDate(calc.applicableFrom) }
                        )}
                      </p>
                    )}
                    {(() => {
                      const days = wholeDaysBetween(
                        new Date(),
                        new Date(`${calc.nextAnniversary}T00:00:00`)
                      );
                      const forecast = calc.newRentAtLatest;
                      if (
                        days < 0 ||
                        days > 90 ||
                        forecast - Number(previewLease.monthlyRent) <= 0.005 ||
                        Math.abs(forecast - shownNewRent) <= 0.005
                      )
                        return null;
                      return (
                        <p className="mt-2 text-xs text-blue-700 dark:text-blue-400">
                          {t("anniversaryForecast", {
                            amount: `€${forecast.toFixed(2)}`,
                            date: formatDate(calc.nextAnniversary),
                            days,
                          })}
                        </p>
                      );
                    })()}
                  </div>

                  {calc.region === "brussels" && (
                    <div className="rounded-lg border p-4">
                      <BrusselsEpcNote
                        brussels={calc.brussels}
                        blocked={calc.indexationBlocked}
                        className="text-sm"
                      />
                    </div>
                  )}

                  {calc.region === "flanders" && !calc.epcLabel && (
                    <div className="flex items-start gap-3 rounded-lg border border-yellow-200 bg-yellow-50 p-4 dark:border-yellow-900 dark:bg-yellow-950">
                      <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-yellow-600" />
                      <div>
                        <p className="text-sm font-medium text-yellow-800 dark:text-yellow-200">{t("epcNeededTitle")}</p>
                        <p className="mt-1 text-sm text-yellow-700 dark:text-yellow-300">{t("epcNeededDesc")}</p>
                      </div>
                    </div>
                  )}

                  {calc.region === "wallonia" && calc.wallonia && (
                    <div className="rounded-lg border p-4">
                      <WalloniaPebNote
                        wallonia={calc.wallonia}
                        blocked={calc.indexationBlocked}
                        className="text-sm"
                      />
                    </div>
                  )}

                  {calc.region === "flanders" && calc.announcedRestriction && (
                    <div className="rounded-lg border p-4">
                      <FlandersAnnouncedNote restriction={calc.announcedRestriction} className="text-sm" />
                    </div>
                  )}

                  {calc.region === "flanders" && (calc.epcLabel || calc.correctionApplied) && calc.epcRestricted && (
                    <div className="flex items-start gap-3 rounded-lg border border-orange-200 bg-orange-50 p-4 dark:border-orange-900 dark:bg-orange-950">
                      <AlertTriangle className="mt-0.5 h-5 w-5 shrink-0 text-orange-600" />
                      <div>
                        <p className="text-sm font-medium text-orange-800 dark:text-orange-200">
                          {t("epcRestrictedTitle")}
                          {calc.epcLabel ? ` (EPC ${calc.epcLabel})` : ""}
                        </p>
                        <p className="mt-1 text-sm text-orange-700 dark:text-orange-300">{t("epcRestrictedDesc")}</p>
                        {calc.correctionApplied && calc.epcIndexationFactor && calc.correctionMonth ? (
                          <p className="mt-1 text-sm text-orange-700 dark:text-orange-300">
                            {t("flandersCorrectionApplied", {
                              month: new Intl.DateTimeFormat(locale, { month: "long" }).format(
                                new Date(Date.UTC(2000, calc.correctionMonth - 1, 1))
                              ),
                              factor: calc.epcIndexationFactor.toFixed(9),
                            })}
                          </p>
                        ) : null}
                      </div>
                    </div>
                  )}

                  {/* Step 1: the landlord can round the new rent down manually. */}
                  {calc.canApply && !calc.indexationBlocked && step === "preview" && (
                    <div className="space-y-2 rounded-lg border p-4">
                      <label className="text-sm font-medium">{t("newRentFromLabel")}</label>
                      <Select value={effectiveDate} onValueChange={setEffectiveDate}>
                        <SelectTrigger
                          className="w-48"
                          disabled={(calc.effectiveDateOptions ?? [calc.effectiveDate]).length <= 1}
                        >
                          <SelectValue />
                        </SelectTrigger>
                        <SelectContent>
                          {(calc.effectiveDateOptions ?? [calc.effectiveDate]).map((d) => (
                            <SelectItem key={d} value={d}>
                              {formatDate(d)}
                            </SelectItem>
                          ))}
                        </SelectContent>
                      </Select>
                      {/* YYYY-MM-DD strings compare correctly as text. */}
                      {effectiveDate && effectiveDate < calc.effectiveDate && (
                        <p className="text-xs text-muted-foreground">{t("backdatedNote")}</p>
                      )}
                      {effectiveDate && effectiveDate < calc.effectiveDate && (
                        <p className="text-xs text-muted-foreground">{t("paidMonthsNote")}</p>
                      )}
                      <label className="block pt-2 text-sm font-medium">{t("customRentLabel")}</label>
                      <div className="flex items-center gap-2">
                        <span className="text-sm text-muted-foreground">&euro;</span>
                        <Input
                          type="number"
                          step="0.01"
                          min="0"
                          max={officialRent}
                          value={customRent}
                          onChange={(e) => setCustomRent(e.target.value)}
                          className="w-40"
                        />
                      </div>
                      <p className="text-xs text-muted-foreground">
                        {t("officialIndexedRent")}: &euro;{officialRent.toFixed(2)}. {t("roundDownHint")}
                      </p>
                    </div>
                  )}

                  {/* Step 2: the fully editable notification email. */}
                  {step === "email" && (
                    <div className="space-y-3">
                      <div className="flex items-center justify-between rounded-lg border bg-muted/40 p-3 text-sm">
                        <span className="text-muted-foreground">{t("customRentLabel")}</span>
                        <span className="font-semibold">
                          &euro;{customRentNum.toFixed(2)}
                          {isOverride && (
                            <span className="ml-1 font-normal text-muted-foreground">
                              ({t("officialIndexedRent")}: &euro;{officialRent.toFixed(2)})
                            </span>
                          )}
                        </span>
                      </div>
                      <div>
                        <label className="mb-1 block text-sm font-medium">{t("emailSubjectLabel")}</label>
                        <Input value={emailSubject} onChange={(e) => setEmailSubject(e.target.value)} />
                      </div>
                      <div>
                        <label className="mb-1 block text-sm font-medium">{t("emailBodyLabel")}</label>
                        <Textarea
                          value={emailBody}
                          onChange={(e) => setEmailBody(e.target.value)}
                          rows={14}
                          className="text-xs"
                        />
                      </div>
                      <label className="flex items-center gap-2 text-sm">
                        <input
                          type="checkbox"
                          checked={sendNotification}
                          onChange={(e) => setSendNotification(e.target.checked)}
                          className="h-4 w-4"
                        />
                        {t("sendToTenant")}
                      </label>
                    </div>
                  )}
                </>
              )}
            </div>
            <DialogFooter>
              {step === "preview" ? (
                <>
                  <Button variant="outline" onClick={() => setPreviewLease(null)}>
                    {t("cancel")}
                  </Button>
                  <Button
                    onClick={() => previewLease && handlePrepareEmail(previewLease.id)}
                    disabled={!calc || calcLoading || !calc.canApply || !!calc.indexationBlocked || !customRentValid || emailBusy}
                  >
                    {t("prepareEmail")}
                  </Button>
                </>
              ) : (
                <>
                  <Button variant="outline" onClick={() => setStep("preview")} disabled={applying}>
                    {t("backStep")}
                  </Button>
                  <Button
                    onClick={() => previewLease && handleApplyIndexation(previewLease.id)}
                    disabled={applying || !customRentValid}
                  >
                    {(sendNotification ? t("applyAndSend") : t("applyOnly")) +
                      ` (€${customRentNum.toFixed(2)})`}
                  </Button>
                </>
              )}
            </DialogFooter>
          </DialogContent>
        )}
      </Dialog>

      {/* What the apply actually did to the open rent rows and the debits. */}
      <Dialog open={!!applyResult} onOpenChange={(open) => !open && setApplyResult(null)}>
        <DialogContent className="sm:max-w-md">
          <DialogHeader>
            <DialogTitle>{t("applyResultTitle")}</DialogTitle>
          </DialogHeader>
          {applyResult && (
            <div className="space-y-2 text-sm">
              {applyResult.raisedRows > 0 && (
                <p>{t("applyResultRaised", { count: applyResult.raisedRows })}</p>
              )}
              {applyResult.resubmitted > 0 && (
                <p>{t("applyResultResubmitted", { count: applyResult.resubmitted })}</p>
              )}
              {applyResult.leftAtOldRent > 0 && (
                <p>{t("applyResultLeftAtOldRent", { count: applyResult.leftAtOldRent })}</p>
              )}
              {applyResult.unbilledMonths > 0 && (
                <p className="flex items-start gap-2 rounded-md border border-yellow-200 bg-yellow-50 px-3 py-2 text-xs text-yellow-800 dark:border-yellow-900 dark:bg-yellow-950 dark:text-yellow-200">
                  <AlertTriangle className="mt-0.5 h-4 w-4 shrink-0" />
                  {t("applyResultNotBilled", { count: applyResult.unbilledMonths })}
                </p>
              )}
              {applyResult.skippedRows > 0 && (
                <p>{t("applyResultSkipped", { count: applyResult.skippedRows })}</p>
              )}
            </div>
          )}
          <DialogFooter>
            <Button onClick={() => setApplyResult(null)}>{t("applyResultClose")}</Button>
          </DialogFooter>
        </DialogContent>
      </Dialog>
    </div>
  );
}
