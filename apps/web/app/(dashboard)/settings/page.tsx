"use client";

import { useState, useEffect, useCallback } from "react";
import { useTranslations } from "next-intl";
import { useQueryClient } from "@tanstack/react-query";
import {
  Settings,
  Mail,
  Clock,
  Percent,
  RotateCcw,
  Eye,
  Save,
  FileBarChart,
  X,
  Globe,
  Landmark,
  Trash2,
  CheckCircle,
  XCircle,
  MessageSquare,
} from "lucide-react";
import { toast } from "sonner";
import Link from "next/link";
import { SmsSettingsCard } from "@/components/SmsSettingsCard";
import { ApiTokensCard } from "@/components/ApiTokensCard";
import { BillingCard } from "@/components/BillingCard";
import {
  GoCardlessConnectionCard,
  type GoCardlessSetupStatus,
} from "@/components/GoCardlessConnectionCard";
import IbanInput, { BicSelect, BankNameSelect } from "@/components/IbanInput";
import BelgianCityInput from "@/components/BelgianCityInput";
import CountrySelect from "@/components/CountrySelect";
import { Tabs, TabsList, TabsTrigger, TabsContent } from "@/components/ui/tabs";
import { HolosignConnectionCard } from "@/components/signing/HolosignConnectionCard";
import { HolosignPasteKeyCard } from "@/components/signing/HolosignPasteKeyCard";
import {
  Card,
  CardHeader,
  CardTitle,
  CardDescription,
  CardContent,
  CardFooter,
} from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Button } from "@/components/ui/button";
import { Textarea } from "@/components/ui/textarea";
import { Separator } from "@/components/ui/separator";
import { Skeleton } from "@/components/ui/skeleton";
import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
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

type Lang = "nl" | "fr" | "en" | "de";
type Level = "friendly" | "formal" | "final";

interface LevelTemplate {
  subject: string;
  body: string;
}

const LANGS = ["nl", "fr", "en", "de"] as const;
const LEVELS = ["friendly", "formal", "final"] as const;

// One stored e-mail customisation. An absent field means "no override": the
// reminder uses the built-in default text for that language and level.
type LevelOverride = Partial<LevelTemplate>;

// Override documents, keyed language -> level. They hold real customisations
// only: a field the landlord clears is removed instead of stored blank, so a
// cleared field and a never-set field end up in the same state.
type EmailOverrides = Partial<Record<Lang, Partial<Record<Level, LevelOverride>>>>;
type SmsOverrides = Partial<Record<Lang, Partial<Record<Level, string>>>>;

// The built-in texts, served next to the overrides, so the editor shows what a
// tenant would actually receive without keeping its own copy of the defaults.
interface TemplateDefaults {
  email: EmailOverrides;
  sms: SmsOverrides;
}

const LANG_LABELS: Record<Lang, string> = {
  nl: "Nederlands",
  fr: "Français",
  en: "English",
  de: "Deutsch",
};

interface FollowUpSettings {
  enabled: boolean;
  friendlyReminderDays: number;
  formalReminderDays: number;
  finalReminderDays: number;
  interestEnabled: boolean;
  annualInterestRate: number;
}

interface LandlordReportSettings {
  enabled: boolean;
  reportDays: number[];
  skipIfAllPaid: boolean;
}

const FOLLOW_UP_DEFAULTS: FollowUpSettings = {
  enabled: true,
  friendlyReminderDays: 0,
  formalReminderDays: 3,
  finalReminderDays: 6,
  interestEnabled: false,
  annualInterestRate: 3.75,
};

const REPORT_DEFAULTS: LandlordReportSettings = {
  enabled: true,
  reportDays: [3, 7, 15, 28],
  skipIfAllPaid: false,
};

const PLACEHOLDER_HELP =
  "{{tenantName}}, {{amount}}, {{dueDate}}, {{propertyName}}, {{daysPastDue}}, {{interestAmount}}, {{adminFee}}, {{totalOwed}}, {{ownerName}}";

const ALL_DAYS = Array.from({ length: 28 }, (_, i) => i + 1);

// A JSON column on MariaDB is LONGTEXT, so a template document can arrive here
// either already parsed or as text. Anything else is treated as empty.
function asRecord(value: unknown): Record<string, unknown> {
  let parsed = value;
  if (typeof parsed === "string") {
    try {
      parsed = JSON.parse(parsed);
    } catch {
      return {};
    }
  }
  return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
    ? (parsed as Record<string, unknown>)
    : {};
}

function toNumber(value: unknown, fallback: number): number {
  const parsed = typeof value === "number" ? value : parseFloat(String(value));
  return Number.isFinite(parsed) ? parsed : fallback;
}

// Keeps only the languages, levels and fields this editor knows about, and
// drops blanks, so a document written by an older build cannot reappear as an
// override that renders as an empty field.
function parseEmailOverrides(raw: unknown): EmailOverrides {
  const source = asRecord(raw);
  const doc: EmailOverrides = {};
  for (const lang of LANGS) {
    const levels = asRecord(source[lang]);
    const kept: Partial<Record<Level, LevelOverride>> = {};
    for (const level of LEVELS) {
      const slot = asRecord(levels[level]);
      const entry: LevelOverride = {};
      if (typeof slot.subject === "string" && slot.subject.trim()) entry.subject = slot.subject;
      if (typeof slot.body === "string" && slot.body.trim()) entry.body = slot.body;
      if (Object.keys(entry).length > 0) kept[level] = entry;
    }
    if (Object.keys(kept).length > 0) doc[lang] = kept;
  }
  return doc;
}

function parseSmsOverrides(raw: unknown): SmsOverrides {
  const source = asRecord(raw);
  const doc: SmsOverrides = {};
  for (const lang of LANGS) {
    const levels = asRecord(source[lang]);
    const kept: Partial<Record<Level, string>> = {};
    for (const level of LEVELS) {
      const text = levels[level];
      if (typeof text === "string" && text.trim()) kept[level] = text;
    }
    if (Object.keys(kept).length > 0) doc[lang] = kept;
  }
  return doc;
}

// Writes or removes doc[lang][level], then drops the level and the language
// once they hold nothing, so the document never carries empty branches.
function withSlot<V>(
  doc: Partial<Record<Lang, Partial<Record<Level, V>>>>,
  lang: Lang,
  level: Level,
  value: V | undefined
): Partial<Record<Lang, Partial<Record<Level, V>>>> {
  const levels: Partial<Record<Level, V>> = { ...doc[lang] };
  if (value === undefined) delete levels[level];
  else levels[level] = value;
  const next = { ...doc };
  if (Object.keys(levels).length === 0) delete next[lang];
  else next[lang] = levels;
  return next;
}

function withoutLang<V>(
  doc: Partial<Record<Lang, Partial<Record<Level, V>>>>,
  lang: Lang
): Partial<Record<Lang, Partial<Record<Level, V>>>> {
  const next = { ...doc };
  delete next[lang];
  return next;
}

function GoCardlessSettingsTab({ apiUrl }: { apiUrl: string }) {
  const t = useTranslations("settings");
  const [gcStatus, setGcStatus] = useState<GoCardlessSetupStatus | null>(null);
  const [creditor, setCreditor] = useState<{
    creditorId: string;
    scheme: string;
  } | null>(null);
  const [creditorLoading, setCreditorLoading] = useState(true);
  const [creditorError, setCreditorError] = useState(false);
  const [defaultMethod, setDefaultMethod] = useState<string>(
    typeof window !== "undefined"
      ? localStorage.getItem("rentular_default_payment_method") || "bank_transfer"
      : "bank_transfer"
  );

  const gcReady =
    !!gcStatus &&
    (gcStatus.mode === "instance" ? gcStatus.configured : !!gcStatus.connection?.connected);

  useEffect(() => {
    // Creditor info, only once GoCardless can be used for this landlord
    if (!gcReady) {
      setCreditor(null);
      setCreditorLoading(false);
      return;
    }
    setCreditorLoading(true);
    fetch(`${apiUrl}/api/v1/gocardless/creditor`, { credentials: "include" })
      .then((res) => {
        if (!res.ok) throw new Error("Failed");
        return res.json();
      })
      .then((data) => {
        setCreditor(data.data);
        setCreditorError(false);
      })
      .catch(() => {
        setCreditor(null);
        setCreditorError(true);
      })
      .finally(() => setCreditorLoading(false));
  }, [apiUrl, gcReady]);

  const handleUpdateDefaultMethod = () => {
    if (typeof window !== "undefined") {
      localStorage.setItem("rentular_default_payment_method", defaultMethod);
    }
    toast.success(t("defaultPaymentMethodUpdated"));
  };

  return (
    <div className="space-y-6">
      {/* Bank account connection (PSD2) cross-link */}
      <Card>
        <CardHeader>
          <CardTitle>{t("bankConnectionsCrossLink.title")}</CardTitle>
          <CardDescription>
            {t("bankConnectionsCrossLink.description")}
          </CardDescription>
        </CardHeader>
        <CardContent>
          <Button asChild>
            <Link href="/bank-connections">
              {t("bankConnectionsCrossLink.manageButton")}
            </Link>
          </Button>
        </CardContent>
      </Card>

      <Separator />

      {/* Direct debit: the landlord's own GoCardless account (hosted) or the
          server's token (self-hosted). Never shows a token. */}
      <GoCardlessConnectionCard apiUrl={apiUrl} onStatus={setGcStatus} />

      {gcReady && (
        <>
      <Separator />

      {/* Creditor Info */}
      <Card>
        <CardHeader>
          <CardTitle>{t("goCardlessCreditorInfo")}</CardTitle>
        </CardHeader>
        <CardContent>
          {creditorLoading ? (
            <div className="space-y-2">
              <Skeleton className="h-4 w-48" />
              <Skeleton className="h-4 w-48" />
            </div>
          ) : creditorError ? (
            <p className="text-sm text-muted-foreground">{t("goCardlessCreditorError")}</p>
          ) : creditor ? (
            <div className="space-y-3">
              <div className="flex items-center justify-between">
                <span className="text-sm text-muted-foreground">{t("goCardlessCreditorId")}</span>
                <span className="text-sm font-mono">{creditor.creditorId}</span>
              </div>
              <div className="flex items-center justify-between">
                <span className="text-sm text-muted-foreground">{t("goCardlessScheme")}</span>
                <span className="text-sm">SEPA Core</span>
              </div>
            </div>
          ) : (
            <p className="text-sm text-muted-foreground">{t("goCardlessCreditorError")}</p>
          )}
        </CardContent>
      </Card>
        </>
      )}

      <Separator />

      {/* Default Payment Method */}
      <Card>
        <CardHeader>
          <CardTitle>{t("defaultPaymentMethod")}</CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <Select value={defaultMethod} onValueChange={setDefaultMethod}>
            <SelectTrigger className="w-full max-w-sm">
              <SelectValue />
            </SelectTrigger>
            <SelectContent>
              <SelectItem value="gocardless">{t("defaultPaymentMethodGoCardless")}</SelectItem>
              <SelectItem value="bank_transfer">{t("defaultPaymentMethodBankTransfer")}</SelectItem>
              <SelectItem value="manual">{t("defaultPaymentMethodManual")}</SelectItem>
            </SelectContent>
          </Select>
          <div className="flex justify-end">
            <Button onClick={handleUpdateDefaultMethod}>
              {t("updateDefaultMethod")}
            </Button>
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

function ProfileTab({ apiUrl }: { apiUrl: string }) {
  const t = useTranslations("settings");
  const [landlordType, setLandlordType] = useState<"individual" | "company">(
    "individual"
  );
  const [vatNumber, setVatNumber] = useState("");
  const [whatsappNumber, setWhatsappNumber] = useState("");
  const [indexationAlertsEnabled, setIndexationAlertsEnabled] = useState(true);
  const [street, setStreet] = useState("");
  const [streetNumber, setStreetNumber] = useState("");
  const [box, setBox] = useState("");
  const [postalCode, setPostalCode] = useState("");
  const [city, setCity] = useState("");
  const [country, setCountry] = useState("BE");
  const [saving, setSaving] = useState(false);

  useEffect(() => {
    fetch(`${apiUrl}/api/v1/settings/profile`, { credentials: "include" })
      .then((r) => r.json())
      .then((d) => {
        if (d.landlordType === "company" || d.landlordType === "individual") {
          setLandlordType(d.landlordType);
        }
        setVatNumber(d.vatNumber || "");
        setWhatsappNumber(d.whatsappNumber || "");
        setIndexationAlertsEnabled(d.indexationAlertsEnabled !== false);
        setStreet(d.street || "");
        setStreetNumber(d.streetNumber || "");
        setBox(d.box || "");
        setPostalCode(d.postalCode || "");
        setCity(d.city || "");
        setCountry(d.country || "BE");
      })
      .catch(() => {});
  }, [apiUrl]);

  const handleSave = async () => {
    setSaving(true);
    try {
      const res = await fetch(`${apiUrl}/api/v1/settings/profile`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          landlordType,
          vatNumber: landlordType === "company" ? vatNumber : "",
          whatsappNumber,
          indexationAlertsEnabled,
          // An empty string clears the column on the API side.
          street,
          streetNumber,
          box,
          postalCode,
          city,
          country,
        }),
      });
      const data = await res.json().catch(() => ({}));
      if (res.ok) {
        setWhatsappNumber(data.whatsappNumber || "");
        toast.success(t("settingsSaved"));
      } else if (data.error === "invalid_phone") {
        toast.error(t("indexationAlerts.invalidNumber"));
      } else {
        toast.error(t("settingsSaveError"));
      }
    } catch {
      toast.error(t("settingsSaveError"));
    } finally {
      setSaving(false);
    }
  };

  return (
    <div className="space-y-6">
      <Card>
        <CardHeader>
          <CardTitle>{t("landlordType.title")}</CardTitle>
          <CardDescription>{t("landlordType.description")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <Label className="mb-2 block">{t("landlordType.label")}</Label>
            <Select
              value={landlordType}
              onValueChange={(v) =>
                setLandlordType(v as "individual" | "company")
              }
            >
              <SelectTrigger className="w-full max-w-sm">
                <SelectValue />
              </SelectTrigger>
              <SelectContent>
                <SelectItem value="individual">
                  {t("landlordType.individual")}
                </SelectItem>
                <SelectItem value="company">
                  {t("landlordType.company")}
                </SelectItem>
              </SelectContent>
            </Select>
          </div>
          {landlordType === "company" && (
            <div>
              <Label className="mb-2 block">{t("landlordType.vat")}</Label>
              <Input
                value={vatNumber}
                onChange={(e) => setVatNumber(e.target.value)}
                placeholder="BE0123456789"
                className="max-w-sm"
              />
            </div>
          )}
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("senderAddress.title")}</CardTitle>
          <CardDescription>{t("senderAddress.description")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <Label htmlFor="sender-street" className="mb-2 block">
              {t("senderAddress.street")}
            </Label>
            <Input
              id="sender-street"
              value={street}
              onChange={(e) => setStreet(e.target.value)}
              maxLength={255}
              className="max-w-sm"
            />
          </div>
          <div className="grid max-w-sm grid-cols-2 gap-4">
            <div>
              <Label htmlFor="sender-street-number" className="mb-2 block">
                {t("senderAddress.streetNumber")}
              </Label>
              <Input
                id="sender-street-number"
                value={streetNumber}
                onChange={(e) => setStreetNumber(e.target.value)}
                maxLength={20}
              />
            </div>
            <div>
              <Label htmlFor="sender-box" className="mb-2 block">
                {t("senderAddress.box")}
              </Label>
              <Input
                id="sender-box"
                value={box}
                onChange={(e) => setBox(e.target.value)}
                maxLength={20}
              />
            </div>
          </div>
          <BelgianCityInput
            className="max-w-sm"
            postalCodeLabel={t("senderAddress.postalCode")}
            cityLabel={t("senderAddress.city")}
            postalCodeValue={postalCode}
            cityValue={city}
            onPostalCodeChange={setPostalCode}
            onCityChange={setCity}
          />
          <div>
            <Label className="mb-2 block">{t("senderAddress.country")}</Label>
            <CountrySelect
              className="max-w-sm"
              value={country}
              onChange={setCountry}
            />
          </div>
        </CardContent>
      </Card>

      <Card>
        <CardHeader>
          <CardTitle>{t("indexationAlerts.title")}</CardTitle>
          <CardDescription>{t("indexationAlerts.description")}</CardDescription>
        </CardHeader>
        <CardContent className="space-y-4">
          <div>
            <Label htmlFor="whatsapp-number" className="mb-2 block">
              {t("indexationAlerts.whatsappNumber")}
            </Label>
            <Input
              id="whatsapp-number"
              type="tel"
              value={whatsappNumber}
              onChange={(e) => setWhatsappNumber(e.target.value)}
              placeholder="+32 470 12 34 56"
              className="max-w-sm"
            />
            <p className="mt-1 text-sm text-muted-foreground">
              {t("indexationAlerts.whatsappNumberHint")}
            </p>
          </div>
          <div className="flex items-center justify-between">
            <div>
              <Label htmlFor="indexation-alerts">
                {t("indexationAlerts.enabled")}
              </Label>
              <p className="text-sm text-muted-foreground">
                {t("indexationAlerts.enabledDescription")}
              </p>
            </div>
            <label className="relative inline-flex cursor-pointer items-center">
              <input
                id="indexation-alerts"
                type="checkbox"
                checked={indexationAlertsEnabled}
                onChange={(e) => setIndexationAlertsEnabled(e.target.checked)}
                className="peer sr-only"
              />
              <div className="h-6 w-11 rounded-full bg-muted after:absolute after:left-[2px] after:top-[2px] after:h-5 after:w-5 after:rounded-full after:bg-white after:transition-all peer-checked:bg-primary peer-checked:after:translate-x-full" />
            </label>
          </div>
        </CardContent>
      </Card>

      <div className="flex justify-end">
        <Button onClick={handleSave} disabled={saving}>
          <Save className="mr-2 h-4 w-4" />
          {saving ? t("saving") : t("saveSettings")}
        </Button>
      </div>
    </div>
  );
}

// The tabs a ?tab= deep link may open, in the order they are shown.
const SETTINGS_TABS = [
  "follow-up",
  "landlord-reports",
  "bank-accounts",
  "gocardless",
  "signing",
  "profile",
  "api-tokens",
  "billing",
];

export default function SettingsPage() {
  const t = useTranslations("settings");
  const queryClient = useQueryClient();
  const [activeTab, setActiveTab] = useState("follow-up");
  // The support path for pasting a signing key by hand. It is reached only by
  // typing the query string, so nothing on the page links to it.
  const [pasteSigningKey, setPasteSigningKey] = useState(false);
  // ?tab=gocardless (for example after the GoCardless connect flow) or
  // ?tab=billing (from an upgrade link) opens that tab. An unknown value falls
  // back to the first tab instead of leaving the page with no panel at all.
  useEffect(() => {
    const params = new URLSearchParams(window.location.search);
    const tab = params.get("tab");
    if (params.get("signing") === "paste") {
      setPasteSigningKey(true);
      setActiveTab("signing");
      return;
    }
    if (tab && SETTINGS_TABS.includes(tab)) setActiveTab(tab);
  }, []);
  const [templateLang, setTemplateLang] = useState<Lang>("nl");
  const [loading, setLoading] = useState(true);
  const [settings, setSettings] = useState<FollowUpSettings>(FOLLOW_UP_DEFAULTS);
  const [emailOverrides, setEmailOverrides] = useState<EmailOverrides>({});
  const [smsOverrides, setSmsOverrides] = useState<SmsOverrides>({});
  const [templateDefaults, setTemplateDefaults] = useState<TemplateDefaults | null>(null);
  // Only true once the follow-up GET came back ok. While it is false the tab
  // cannot be saved, so a failed load can never replace stored templates with
  // an empty document.
  const [followUpLoaded, setFollowUpLoaded] = useState(false);
  const [reportSettings, setReportSettings] = useState<LandlordReportSettings>(REPORT_DEFAULTS);
  const [previewLevel, setPreviewLevel] = useState<Level | null>(null);
  const [saving, setSaving] = useState(false);
  const [newDay, setNewDay] = useState<number | "">("");

  // Bank accounts state
  interface BankAccount {
    id: string;
    label: string;
    iban: string;
    bic: string;
    holderName: string;
    bankName: string;
    isDefault: boolean;
  }

  const [bankAccounts, setBankAccounts] = useState<BankAccount[]>([]);
  const [showAddBank, setShowAddBank] = useState(false);
  const [bankForm, setBankForm] = useState({
    label: "",
    iban: "",
    bic: "",
    holderName: "",
    bankName: "",
    isDefault: false,
  });
  const [bankLoading, setBankLoading] = useState(false);

  const apiUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";

  const fetchBankAccounts = useCallback(async () => {
    try {
      const res = await fetch(`${apiUrl}/api/v1/bank-accounts`, {
        credentials: "include",
      });
      if (res.ok) {
        const data = await res.json();
        setBankAccounts(data.data || []);
      }
    } catch {
      // silently fail
    }
  }, [apiUrl]);

  // Hydrates the follow-up tab from a GET or from a PUT response. Each piece is
  // applied only when the payload carries it, so a response that omits the
  // defaults or the override documents leaves what is on screen alone.
  const applyFollowUp = useCallback((raw: unknown) => {
    const data = asRecord(raw);
    setSettings((prev) => ({
      enabled: "enabled" in data ? Boolean(data.enabled) : prev.enabled,
      friendlyReminderDays: toNumber(data.friendlyReminderDays, prev.friendlyReminderDays),
      formalReminderDays: toNumber(data.formalReminderDays, prev.formalReminderDays),
      finalReminderDays: toNumber(data.finalReminderDays, prev.finalReminderDays),
      interestEnabled: "interestEnabled" in data ? Boolean(data.interestEnabled) : prev.interestEnabled,
      annualInterestRate: toNumber(data.annualInterestRate, prev.annualInterestRate),
    }));
    if ("templates" in data) setEmailOverrides(parseEmailOverrides(data.templates));
    if ("smsTemplates" in data) setSmsOverrides(parseSmsOverrides(data.smsTemplates));
    if ("defaults" in data) {
      const defaults = asRecord(data.defaults);
      setTemplateDefaults({
        email: parseEmailOverrides(defaults.email),
        sms: parseSmsOverrides(defaults.sms),
      });
    }
  }, []);

  const loadSettings = useCallback(async () => {
    try {
      const [followUpRes, reportRes] = await Promise.all([
        fetch(`${apiUrl}/api/v1/settings/payment-follow-up`, { credentials: "include" }),
        fetch(`${apiUrl}/api/v1/settings/landlord-report`, { credentials: "include" }),
      ]);
      if (followUpRes.ok) {
        const json = await followUpRes.json();
        applyFollowUp(json.data);
        setFollowUpLoaded(true);
      } else {
        toast.error(t("followUpLoadError"));
      }
      if (reportRes.ok) {
        const json = await reportRes.json();
        const data = asRecord(json.data);
        setReportSettings({
          enabled: Boolean(data.enabled),
          reportDays: Array.isArray(data.reportDays) && data.reportDays.length > 0
            ? data.reportDays.map((day: unknown) => toNumber(day, 1))
            : [...REPORT_DEFAULTS.reportDays],
          skipIfAllPaid: Boolean(data.skipIfAllPaid),
        });
      }
    } catch {
      toast.error(t("followUpLoadError"));
    } finally {
      setLoading(false);
    }
  }, [apiUrl, applyFollowUp, t]);

  useEffect(() => {
    loadSettings();
    fetchBankAccounts();
  }, [loadSettings, fetchBankAccounts]);

  const handleAddBankAccount = async () => {
    setBankLoading(true);
    try {
      const res = await fetch(`${apiUrl}/api/v1/bank-accounts`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(bankForm),
        credentials: "include",
      });
      if (res.ok) {
        setBankForm({ label: "", iban: "", bic: "", holderName: "", bankName: "", isDefault: false });
        setShowAddBank(false);
        await fetchBankAccounts();
        toast.success(t("bankAccountAdded"));
      } else {
        toast.error(t("bankAccountError"));
      }
    } catch {
      toast.error(t("bankAccountError"));
    } finally {
      setBankLoading(false);
    }
  };

  const handleSetDefaultBank = async (id: string) => {
    try {
      await fetch(`${apiUrl}/api/v1/bank-accounts/${id}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ isDefault: true }),
        credentials: "include",
      });
      await fetchBankAccounts();
      toast.success(t("bankDefaultSet"));
    } catch {
      toast.error(t("bankAccountError"));
    }
  };

  const handleArchiveBank = async (id: string) => {
    try {
      await fetch(`${apiUrl}/api/v1/bank-accounts/${id}/archive`, {
        method: "DELETE",
        credentials: "include",
      });
      await fetchBankAccounts();
      toast.success(t("bankAccountArchived"));
    } catch {
      toast.error(t("bankAccountError"));
    }
  };

  const update = (field: keyof FollowUpSettings, value: unknown) => {
    setSettings((prev) => ({ ...prev, [field]: value }));
  };

  // The built-in text for a slot, empty while the defaults have not loaded.
  const emailDefault = (lang: Lang, level: Level, field: "subject" | "body") =>
    templateDefaults?.email[lang]?.[level]?.[field] ?? "";
  const smsDefault = (lang: Lang, level: Level) => templateDefaults?.sms[lang]?.[level] ?? "";

  // What the field shows: the override when there is one, otherwise the default.
  const emailValue = (lang: Lang, level: Level, field: "subject" | "body") =>
    emailOverrides[lang]?.[level]?.[field] ?? emailDefault(lang, level, field);
  const smsValue = (lang: Lang, level: Level) =>
    smsOverrides[lang]?.[level] ?? smsDefault(lang, level);

  const levelLabel = (level: Level) =>
    level === "friendly"
      ? t("friendlyReminder")
      : level === "formal"
        ? t("formalReminder")
        : t("finalNotice");

  const hasEmailOverride = (lang: Lang, level: Level) =>
    Object.keys(emailOverrides[lang]?.[level] ?? {}).length > 0;
  const hasSmsOverride = (lang: Lang, level: Level) =>
    smsOverrides[lang]?.[level] !== undefined;

  // A blank field, or one typed back to the built-in text, is not an override.
  const updateTemplate = (lang: Lang, level: Level, field: "subject" | "body", value: string) => {
    setEmailOverrides((prev) => {
      const slot: LevelOverride = { ...prev[lang]?.[level] };
      if (!value.trim() || value === emailDefault(lang, level, field)) delete slot[field];
      else slot[field] = value;
      return withSlot(prev, lang, level, Object.keys(slot).length > 0 ? slot : undefined);
    });
  };

  const updateSmsTemplate = (lang: Lang, level: Level, value: string) => {
    const isOverride = Boolean(value.trim()) && value !== smsDefault(lang, level);
    setSmsOverrides((prev) => withSlot(prev, lang, level, isOverride ? value : undefined));
  };

  // Reset clears the override rather than storing a copy of the default text,
  // so the slot ends up in the same state as one that was never edited.
  const resetEmailTemplate = (lang: Lang, level: Level) => {
    setEmailOverrides((prev) => withSlot(prev, lang, level, undefined));
    toast.success(t("templatesReset"));
  };

  const resetSmsTemplate = (lang: Lang, level: Level) => {
    setSmsOverrides((prev) => withSlot(prev, lang, level, undefined));
    toast.success(t("templatesReset"));
  };

  const updateReport = (field: keyof LandlordReportSettings, value: unknown) => {
    setReportSettings((prev) => ({ ...prev, [field]: value }));
  };

  const addReportDay = (day: number) => {
    if (day >= 1 && day <= 28 && !reportSettings.reportDays.includes(day)) {
      updateReport(
        "reportDays",
        [...reportSettings.reportDays, day].sort((a, b) => a - b)
      );
    }
    setNewDay("");
  };

  const removeReportDay = (day: number) => {
    if (reportSettings.reportDays.length > 1) {
      updateReport(
        "reportDays",
        reportSettings.reportDays.filter((d) => d !== day)
      );
    }
  };

  const handleSave = async () => {
    setSaving(true);
    try {
      // The follow-up PUT carries the six scalars plus the two override
      // documents. It is skipped while the stored settings are unknown, because
      // an empty document would replace whatever is stored.
      const [followUpRes, reportRes] = await Promise.all([
        followUpLoaded
          ? fetch(`${apiUrl}/api/v1/settings/payment-follow-up`, {
              method: "PUT",
              headers: { "Content-Type": "application/json" },
              body: JSON.stringify({
                ...settings,
                templates: emailOverrides,
                smsTemplates: smsOverrides,
              }),
              credentials: "include",
            })
          : null,
        fetch(`${apiUrl}/api/v1/settings/landlord-report`, {
          method: "PUT",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(reportSettings),
          credentials: "include",
        }),
      ]);
      const failed = [followUpRes, reportRes].find((res) => res !== null && !res.ok);
      if (failed) {
        const json = await failed.json().catch(() => null);
        toast.error(typeof json?.error === "string" ? json.error : t("settingsSaveError"));
        return;
      }
      if (followUpRes) {
        const json = await followUpRes.json().catch(() => null);
        if (json?.data) applyFollowUp(json.data);
      }
      toast.success(t("settingsSaved"));
    } catch {
      toast.error(t("settingsSaveError"));
    } finally {
      setSaving(false);
    }
  };

  // Local only: it puts the editor back to the built-in behaviour, which for
  // templates means holding no overrides at all. Nothing is stored until Save.
  const handleReset = () => {
    setSettings(FOLLOW_UP_DEFAULTS);
    setEmailOverrides({});
    setSmsOverrides({});
    setReportSettings({ ...REPORT_DEFAULTS, reportDays: [...REPORT_DEFAULTS.reportDays] });
    toast.success(t("settingsReset"));
  };

  const resetTemplateLang = (lang: Lang) => {
    setEmailOverrides((prev) => withoutLang(prev, lang));
    setSmsOverrides((prev) => withoutLang(prev, lang));
    toast.success(t("templatesReset"));
  };

  if (loading) {
    return (
      <div>
        <div className="mb-8">
          <h1 className="text-2xl font-bold">{t("title")}</h1>
          <p className="mt-1 text-muted-foreground">{t("subtitle")}</p>
        </div>
        <div className="space-y-4">
          <Skeleton className="h-10 w-full max-w-md" />
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-48 w-full" />
          <Skeleton className="h-48 w-full" />
        </div>
      </div>
    );
  }

  return (
    <div>
      <div className="mb-8 flex items-center justify-between">
        <div>
          <h1 className="text-2xl font-bold">{t("title")}</h1>
          <p className="mt-1 text-muted-foreground">{t("subtitle")}</p>
        </div>
      </div>

      <Tabs value={activeTab} onValueChange={setActiveTab} className="w-full">
        <TabsList className="grid w-full grid-cols-2 md:grid-cols-8 mb-6">
          <TabsTrigger value="follow-up">{t("paymentFollowUp")}</TabsTrigger>
          <TabsTrigger value="landlord-reports">{t("landlordReports")}</TabsTrigger>
          <TabsTrigger value="bank-accounts">{t("bankAccounts")}</TabsTrigger>
          <TabsTrigger value="gocardless">{t("goCardless")}</TabsTrigger>
          <TabsTrigger value="signing">{t("signingTab")}</TabsTrigger>
          <TabsTrigger value="profile">{t("profileTab")}</TabsTrigger>
          <TabsTrigger value="api-tokens">{t("apiTokensTab")}</TabsTrigger>
          <TabsTrigger value="billing">{t("billingTab")}</TabsTrigger>
        </TabsList>

        {/* Payment Follow-up Tab */}
        <TabsContent value="follow-up">
          <div className="space-y-6">
            {/* Enable/disable */}
            <Card>
              <CardHeader>
                <CardTitle>{t("automatedFollowUp")}</CardTitle>
                <CardDescription>{t("automatedFollowUpDescription")}</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex items-center justify-between">
                  <Label htmlFor="followup-enabled">{t("automatedFollowUp")}</Label>
                  <label className="relative inline-flex cursor-pointer items-center">
                    <input
                      id="followup-enabled"
                      type="checkbox"
                      checked={settings.enabled}
                      onChange={(e) => update("enabled", e.target.checked)}
                      className="peer sr-only"
                    />
                    <div className="h-6 w-11 rounded-full bg-muted after:absolute after:left-[2px] after:top-[2px] after:h-5 after:w-5 after:rounded-full after:bg-white after:transition-all peer-checked:bg-primary peer-checked:after:translate-x-full" />
                  </label>
                </div>
              </CardContent>
            </Card>

            {/* SMS: provider status, due-date reminder, test */}
            <SmsSettingsCard apiUrl={apiUrl} />

            {/* Escalation timeline */}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Clock className="h-5 w-5" />
                  {t("escalationTimeline")}
                </CardTitle>
                <CardDescription>{t("escalationDescription")}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {([
                  { level: "friendly" as const, color: "green", num: 1, label: t("friendlyReminder"), field: "friendlyReminderDays" as const },
                  { level: "formal" as const, color: "yellow", num: 2, label: t("formalReminder"), field: "formalReminderDays" as const },
                  { level: "final" as const, color: "red", num: 3, label: t("finalNotice"), field: "finalReminderDays" as const, desc: t("finalNoticeDescription") },
                ]).map(({ color, num, label, field, desc }) => (
                  <div key={field} className="flex items-center gap-4">
                    <div className={`flex h-8 w-8 items-center justify-center rounded-full bg-${color}-100 text-${color}-700 text-sm font-bold`}>
                      {num}
                    </div>
                    <div className="flex-1">
                      <Label>{label}</Label>
                      {desc && <p className="text-xs text-muted-foreground">{desc}</p>}
                    </div>
                    <div className="flex items-center gap-2">
                      <Input
                        type="number"
                        min={0}
                        max={90}
                        value={settings[field]}
                        onChange={(e) => update(field, parseInt(e.target.value) || 0)}
                        className="w-20"
                      />
                      <span className="text-sm text-muted-foreground">
                        {t("daysAfterDue")}
                      </span>
                    </div>
                  </div>
                ))}
              </CardContent>
            </Card>

            {/* Interest settings */}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <Percent className="h-5 w-5" />
                  {t("interestCharges")}
                </CardTitle>
              </CardHeader>
              <CardContent className="space-y-4">
                <div className="flex items-center justify-between">
                  <div>
                    <Label htmlFor="interest-enabled">{t("chargeInterest")}</Label>
                    <p className="text-xs text-muted-foreground">
                      {t("chargeInterestDescription")}
                    </p>
                  </div>
                  <label className="relative inline-flex cursor-pointer items-center">
                    <input
                      id="interest-enabled"
                      type="checkbox"
                      checked={settings.interestEnabled}
                      onChange={(e) => update("interestEnabled", e.target.checked)}
                      className="peer sr-only"
                    />
                    <div className="h-6 w-11 rounded-full bg-muted after:absolute after:left-[2px] after:top-[2px] after:h-5 after:w-5 after:rounded-full after:bg-white after:transition-all peer-checked:bg-primary peer-checked:after:translate-x-full" />
                  </label>
                </div>

                {settings.interestEnabled && (
                  <div className="flex items-center gap-2">
                    <Label htmlFor="annual-rate">{t("annualRate")}</Label>
                    <Input
                      id="annual-rate"
                      type="number"
                      min={0}
                      max={100}
                      step={0.25}
                      value={settings.annualInterestRate}
                      onChange={(e) =>
                        update("annualInterestRate", parseFloat(e.target.value) || 0)
                      }
                      className="w-24"
                    />
                    <span className="text-sm text-muted-foreground">%</span>
                  </div>
                )}
              </CardContent>
            </Card>

            <Separator />

            {/* Email templates -- per language */}
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <CardTitle className="flex items-center gap-2">
                    <Mail className="h-5 w-5" />
                    {t("emailTemplates")}
                  </CardTitle>
                  <Button
                    variant="ghost"
                    size="sm"
                    onClick={() => resetTemplateLang(templateLang)}
                  >
                    <RotateCcw className="mr-1 h-3 w-3" />
                    {t("resetDefaults")} ({LANG_LABELS[templateLang]})
                  </Button>
                </div>
                <CardDescription>{t("templateLanguageDescription")}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {/* Language tabs */}
                <Tabs value={templateLang} onValueChange={(v) => setTemplateLang(v as Lang)}>
                  <TabsList className="w-fit">
                    {LANGS.map((lang) => (
                      <TabsTrigger key={lang} value={lang} className="gap-1.5">
                        <Globe className="h-3.5 w-3.5" />
                        {LANG_LABELS[lang]}
                      </TabsTrigger>
                    ))}
                  </TabsList>
                </Tabs>

                <p className="text-xs text-muted-foreground">
                  {t("placeholders")}: {PLACEHOLDER_HELP}
                </p>

                <div className="space-y-6">
                  {LEVELS.map((level) => (
                    <Card key={level} className="border">
                      <CardHeader className="pb-3">
                        <div className="flex flex-wrap items-center justify-between gap-2">
                          <div className="flex items-center gap-2">
                            <CardTitle className="text-sm">{levelLabel(level)}</CardTitle>
                            <Badge variant="secondary" className="font-normal">
                              {hasEmailOverride(templateLang, level)
                                ? t("customTemplate")
                                : t("usingDefaultTemplate")}
                            </Badge>
                          </div>
                          <div className="flex items-center gap-1">
                            {hasEmailOverride(templateLang, level) && (
                              <Button
                                variant="ghost"
                                size="sm"
                                onClick={() => resetEmailTemplate(templateLang, level)}
                              >
                                <RotateCcw className="mr-1 h-3 w-3" />
                                {t("resetTemplate")}
                              </Button>
                            )}
                            <Button
                              variant="ghost"
                              size="sm"
                              onClick={() =>
                                setPreviewLevel(previewLevel === level ? null : level)
                              }
                            >
                              <Eye className="mr-1 h-3 w-3" />
                              {t("preview")}
                            </Button>
                          </div>
                        </div>
                      </CardHeader>
                      <CardContent className="space-y-3">
                        <div>
                          <Label className="mb-1 block text-xs">{t("subject")}</Label>
                          <Input
                            value={emailValue(templateLang, level, "subject")}
                            onChange={(e) =>
                              updateTemplate(templateLang, level, "subject", e.target.value)
                            }
                          />
                        </div>
                        <div>
                          <Label className="mb-1 block text-xs">{t("body")}</Label>
                          <Textarea
                            value={emailValue(templateLang, level, "body")}
                            onChange={(e) =>
                              updateTemplate(templateLang, level, "body", e.target.value)
                            }
                            rows={8}
                            className="font-mono"
                          />
                        </div>
                      </CardContent>
                    </Card>
                  ))}
                </div>
              </CardContent>
            </Card>

            {/* SMS and WhatsApp text, driven by the language picked above */}
            <Card>
              <CardHeader>
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <CardTitle className="flex items-center gap-2">
                    <MessageSquare className="h-5 w-5" />
                    {t("smsTemplatesTitle")}
                  </CardTitle>
                  <Badge variant="outline" className="font-normal">
                    <Globe className="mr-1 h-3 w-3" />
                    {LANG_LABELS[templateLang]}
                  </Badge>
                </div>
                <CardDescription>{t("smsTemplatesDescription")}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {LEVELS.map((level) => (
                  <div key={level} className="space-y-2">
                    <div className="flex flex-wrap items-center justify-between gap-2">
                      <div className="flex items-center gap-2">
                        <Label className="text-sm">{levelLabel(level)}</Label>
                        <Badge variant="secondary" className="font-normal">
                          {hasSmsOverride(templateLang, level)
                            ? t("customTemplate")
                            : t("usingDefaultTemplate")}
                        </Badge>
                      </div>
                      {hasSmsOverride(templateLang, level) && (
                        <Button
                          variant="ghost"
                          size="sm"
                          onClick={() => resetSmsTemplate(templateLang, level)}
                        >
                          <RotateCcw className="mr-1 h-3 w-3" />
                          {t("resetTemplate")}
                        </Button>
                      )}
                    </div>
                    <Textarea
                      value={smsValue(templateLang, level)}
                      onChange={(e) => updateSmsTemplate(templateLang, level, e.target.value)}
                      rows={3}
                    />
                  </div>
                ))}
              </CardContent>
            </Card>

            {/* Actions */}
            <div className="flex items-center gap-3">
              {/* Disabled until the stored settings are known, so a failed load
                  cannot be followed by a save that wipes the templates. */}
              <Button onClick={handleSave} disabled={saving || !followUpLoaded}>
                <Save className="mr-2 h-4 w-4" />
                {saving ? t("saving") : t("saveSettings")}
              </Button>
              <Button variant="outline" onClick={handleReset}>
                <RotateCcw className="mr-2 h-4 w-4" />
                {t("resetDefaults")}
              </Button>
            </div>
          </div>
        </TabsContent>

        {/* Landlord Reports Tab */}
        <TabsContent value="landlord-reports">
          <div className="space-y-6">
            {/* Enable/disable */}
            <Card>
              <CardHeader>
                <CardTitle>{t("landlordReportTitle")}</CardTitle>
                <CardDescription>{t("landlordReportDescription")}</CardDescription>
              </CardHeader>
              <CardContent>
                <div className="flex items-center justify-between">
                  <Label htmlFor="report-enabled">{t("landlordReportTitle")}</Label>
                  <label className="relative inline-flex cursor-pointer items-center">
                    <input
                      id="report-enabled"
                      type="checkbox"
                      checked={reportSettings.enabled}
                      onChange={(e) => updateReport("enabled", e.target.checked)}
                      className="peer sr-only"
                    />
                    <div className="h-6 w-11 rounded-full bg-muted after:absolute after:left-[2px] after:top-[2px] after:h-5 after:w-5 after:rounded-full after:bg-white after:transition-all peer-checked:bg-primary peer-checked:after:translate-x-full" />
                  </label>
                </div>
              </CardContent>
            </Card>

            {/* Report days */}
            <Card>
              <CardHeader>
                <CardTitle className="flex items-center gap-2">
                  <FileBarChart className="h-5 w-5" />
                  {t("reportSchedule")}
                </CardTitle>
                <CardDescription>{t("reportScheduleDescription")}</CardDescription>
              </CardHeader>
              <CardContent className="space-y-4">
                {/* Current report days */}
                <div className="flex flex-wrap gap-2">
                  {reportSettings.reportDays.map((day) => (
                    <span
                      key={day}
                      className="inline-flex items-center gap-1 rounded-full bg-primary px-3 py-1 text-sm font-medium text-primary-foreground"
                    >
                      {t("dayOfMonth", { day })}
                      {reportSettings.reportDays.length > 1 && (
                        <button
                          onClick={() => removeReportDay(day)}
                          className="ml-1 rounded-full p-0.5 hover:bg-white/20"
                        >
                          <X className="h-3 w-3" />
                        </button>
                      )}
                    </span>
                  ))}
                </div>

                <Separator />

                {/* Add day */}
                <div className="flex items-center gap-2">
                  <Select
                    value={newDay === "" ? undefined : String(newDay)}
                    onValueChange={(val) => {
                      const num = parseInt(val);
                      if (num) addReportDay(num);
                    }}
                  >
                    <SelectTrigger className="w-48">
                      <SelectValue placeholder={t("addReportDay")} />
                    </SelectTrigger>
                    <SelectContent>
                      {ALL_DAYS.filter((d) => !reportSettings.reportDays.includes(d)).map(
                        (d) => (
                          <SelectItem key={d} value={String(d)}>
                            {t("dayOfMonth", { day: d })}
                          </SelectItem>
                        )
                      )}
                    </SelectContent>
                  </Select>
                </div>
              </CardContent>
            </Card>

            {/* Skip if all paid */}
            <Card>
              <CardContent className="pt-6">
                <div className="flex items-center justify-between">
                  <div>
                    <Label htmlFor="skip-all-paid">{t("skipIfAllPaid")}</Label>
                    <p className="text-sm text-muted-foreground">
                      {t("skipIfAllPaidDescription")}
                    </p>
                  </div>
                  <label className="relative inline-flex cursor-pointer items-center">
                    <input
                      id="skip-all-paid"
                      type="checkbox"
                      checked={reportSettings.skipIfAllPaid}
                      onChange={(e) =>
                        updateReport("skipIfAllPaid", e.target.checked)
                      }
                      className="peer sr-only"
                    />
                    <div className="h-6 w-11 rounded-full bg-muted after:absolute after:left-[2px] after:top-[2px] after:h-5 after:w-5 after:rounded-full after:bg-white after:transition-all peer-checked:bg-primary peer-checked:after:translate-x-full" />
                  </label>
                </div>
              </CardContent>
            </Card>

            {/* Actions */}
            <div className="flex items-center gap-3">
              <Button onClick={handleSave} disabled={saving}>
                <Save className="mr-2 h-4 w-4" />
                {saving ? t("saving") : t("saveSettings")}
              </Button>
              <Button variant="outline" onClick={handleReset}>
                <RotateCcw className="mr-2 h-4 w-4" />
                {t("resetDefaults")}
              </Button>
            </div>
          </div>
        </TabsContent>

        {/* Bank Accounts Tab */}
        <TabsContent value="bank-accounts">
          <div className="space-y-6">
            {/* Header */}
            <Card>
              <CardHeader>
                <div className="flex items-center justify-between">
                  <div>
                    <CardTitle className="flex items-center gap-2">
                      <Landmark className="h-5 w-5" />
                      {t("bankAccounts")}
                    </CardTitle>
                    <CardDescription>{t("bankAccountsDescription")}</CardDescription>
                  </div>
                  <Button onClick={() => setShowAddBank(!showAddBank)}>
                    {t("addBankAccount")}
                  </Button>
                </div>
              </CardHeader>
            </Card>

            {/* Add bank account form */}
            {showAddBank && (
              <Card>
                <CardHeader>
                  <CardTitle className="text-sm">{t("addBankAccount")}</CardTitle>
                </CardHeader>
                <CardContent className="space-y-4">
                  <div>
                    <Label className="mb-1 block text-xs">{t("bankLabel")}</Label>
                    <Input
                      value={bankForm.label}
                      onChange={(e) => setBankForm((f) => ({ ...f, label: e.target.value }))}
                    />
                  </div>
                  <div>
                    <Label className="mb-1 block text-xs">{t("bankIban")}</Label>
                    <IbanInput
                      value={bankForm.iban}
                      onChange={(iban) => setBankForm((f) => ({ ...f, iban }))}
                      onBankDetected={(bankName, bic) =>
                        setBankForm((f) => ({
                          ...f,
                          bankName: f.bankName || bankName,
                          bic: f.bic || bic,
                        }))
                      }
                    />
                  </div>
                  <div className="grid grid-cols-1 sm:grid-cols-2 gap-4">
                    <div>
                      <Label className="mb-1 block text-xs">{t("bankBic")}</Label>
                      <BicSelect
                        value={bankForm.bic}
                        onChange={(bic) => setBankForm((f) => ({ ...f, bic }))}
                      />
                    </div>
                    <div>
                      <Label className="mb-1 block text-xs">{t("bankBankName")}</Label>
                      <BankNameSelect
                        value={bankForm.bankName}
                        onChange={(bankName, bic) =>
                          setBankForm((f) => ({ ...f, bankName, bic: f.bic || bic }))
                        }
                      />
                    </div>
                  </div>
                  <div>
                    <Label className="mb-1 block text-xs">{t("bankHolderName")}</Label>
                    <Input
                      value={bankForm.holderName}
                      onChange={(e) => setBankForm((f) => ({ ...f, holderName: e.target.value }))}
                    />
                  </div>
                  <div className="flex items-center gap-2">
                    <label className="relative inline-flex cursor-pointer items-center">
                      <input
                        type="checkbox"
                        checked={bankForm.isDefault}
                        onChange={(e) => setBankForm((f) => ({ ...f, isDefault: e.target.checked }))}
                        className="peer sr-only"
                      />
                      <div className="h-6 w-11 rounded-full bg-muted after:absolute after:left-[2px] after:top-[2px] after:h-5 after:w-5 after:rounded-full after:bg-white after:transition-all peer-checked:bg-primary peer-checked:after:translate-x-full" />
                    </label>
                    <Label>{t("bankSetDefault")}</Label>
                  </div>
                </CardContent>
                <CardFooter className="gap-3">
                  <Button
                    onClick={handleAddBankAccount}
                    disabled={bankLoading || !bankForm.iban}
                  >
                    <Save className="mr-2 h-4 w-4" />
                    {bankLoading ? t("saving") : t("addBankAccount")}
                  </Button>
                  <Button
                    variant="outline"
                    onClick={() => {
                      setShowAddBank(false);
                      setBankForm({ label: "", iban: "", bic: "", holderName: "", bankName: "", isDefault: false });
                    }}
                  >
                    <X className="mr-2 h-4 w-4" />
                  </Button>
                </CardFooter>
              </Card>
            )}

            {/* Bank accounts list */}
            {bankAccounts.length === 0 ? (
              <Card>
                <CardContent className="pt-6">
                  <div className="flex flex-col items-center gap-3 text-muted-foreground">
                    <Landmark className="h-8 w-8" />
                    <p className="text-sm font-medium">{t("noBankAccounts")}</p>
                    <p className="text-xs">{t("noBankAccountsDescription")}</p>
                  </div>
                </CardContent>
              </Card>
            ) : (
              <div className="space-y-3">
                {bankAccounts.map((account) => (
                  <Card key={account.id}>
                    <CardContent className="pt-6">
                      <div className="flex items-start justify-between">
                        <div className="space-y-1">
                          <div className="flex items-center gap-2">
                            <h3 className="text-sm font-semibold">{account.label || account.iban}</h3>
                            {account.isDefault && (
                              <span className="rounded-full bg-primary px-2 py-0.5 text-xs font-medium text-primary-foreground">
                                {t("bankDefault")}
                              </span>
                            )}
                          </div>
                          <p className="text-sm font-mono text-muted-foreground">
                            {account.iban}
                          </p>
                          <div className="flex gap-4 text-xs text-muted-foreground">
                            {account.holderName && <span>{account.holderName}</span>}
                            {account.bankName && <span>{account.bankName}</span>}
                            {account.bic && <span>BIC: {account.bic}</span>}
                          </div>
                        </div>
                        <div className="flex items-center gap-2">
                          {!account.isDefault && (
                            <Button
                              variant="outline"
                              size="sm"
                              onClick={() => handleSetDefaultBank(account.id)}
                            >
                              {t("bankSetDefault")}
                            </Button>
                          )}
                          <AlertDialog>
                            <AlertDialogTrigger asChild>
                              <Button variant="outline" size="icon" className="text-muted-foreground hover:text-destructive">
                                <Trash2 className="h-4 w-4" />
                              </Button>
                            </AlertDialogTrigger>
                            <AlertDialogContent>
                              <AlertDialogHeader>
                                <AlertDialogTitle>{t("archiveBankTitle")}</AlertDialogTitle>
                                <AlertDialogDescription>
                                  {t("archiveBankDescription")}
                                </AlertDialogDescription>
                              </AlertDialogHeader>
                              <AlertDialogFooter>
                                <AlertDialogCancel>{t("cancel")}</AlertDialogCancel>
                                <AlertDialogAction
                                  onClick={() => handleArchiveBank(account.id)}
                                  className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
                                >
                                  {t("archiveConfirm")}
                                </AlertDialogAction>
                              </AlertDialogFooter>
                            </AlertDialogContent>
                          </AlertDialog>
                        </div>
                      </div>
                    </CardContent>
                  </Card>
                ))}
              </div>
            )}
          </div>
        </TabsContent>

        {/* GoCardless Tab */}
        <TabsContent value="gocardless">
          <GoCardlessSettingsTab apiUrl={apiUrl} />
        </TabsContent>

        {/* Signing Tab */}
        <TabsContent value="signing">
          <div className="space-y-6">
            <HolosignConnectionCard apiUrl={apiUrl} />
            {pasteSigningKey && (
              <HolosignPasteKeyCard
                apiUrl={apiUrl}
                onSaved={() =>
                  queryClient.invalidateQueries({ queryKey: ["holosign-connection"] })
                }
              />
            )}
          </div>
        </TabsContent>

        {/* Profile Tab */}
        <TabsContent value="profile">
          <ProfileTab apiUrl={apiUrl} />
        </TabsContent>

        {/* API Tokens Tab */}
        <TabsContent value="api-tokens">
          <ApiTokensCard apiUrl={apiUrl} />
        </TabsContent>

        {/* Subscription Tab */}
        <TabsContent value="billing">
          <BillingCard apiUrl={apiUrl} />
        </TabsContent>
      </Tabs>
    </div>
  );
}
