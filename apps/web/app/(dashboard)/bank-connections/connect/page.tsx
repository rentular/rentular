"use client";

import { useEffect, useRef, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import { useTranslations } from "next-intl";
import { Loader2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
  CardFooter,
} from "@/components/ui/card";
import { Skeleton } from "@/components/ui/skeleton";
import { InstitutionPicker } from "@/components/InstitutionPicker";
import { useBillingStatus } from "@/lib/useBillingStatus";

/** How long the page keeps asking the API whether the payment landed. */
const BILLING_POLL_ATTEMPTS = 10;
const BILLING_POLL_INTERVAL_MS = 2000;

type Step = "loading" | "choose" | "none" | "info" | "select" | "redirecting" | "error";

interface ProviderOptions {
  providers: Array<"enable_banking" | "ponto">;
  defaultProvider: "enable_banking" | "ponto" | null;
}

export default function ConnectBankPage() {
  const t = useTranslations("bankConnections");
  const tb = useTranslations("billing");
  const router = useRouter();
  const apiUrl = process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000";

  const [step, setStep] = useState<Step>("loading");
  const [options, setOptions] = useState<ProviderOptions | null>(null);

  const { status: billing, refresh: refreshBilling } = useBillingStatus(apiUrl);

  // Bank tracking is a paid extra on both plans, so a landlord with no live
  // subscription pays before the first connection. The API decides this; the
  // notice below only explains it in advance.
  const needsBilling =
    !!billing && billing.enabled && !billing.exempt && !billing.hasLiveSubscription;

  // Where Stripe Checkout sends the landlord back to.
  const [billingReturn, setBillingReturn] = useState<"ok" | "cancelled" | null>(null);
  const [billingWaiting, setBillingWaiting] = useState(false);
  const billingReturnRead = useRef(false);
  const billingPolls = useRef(0);

  // Read once from the location rather than useSearchParams, matching the
  // pattern elsewhere in the app and keeping this route free of a Suspense
  // boundary requirement.
  useEffect(() => {
    if (billingReturnRead.current) return;
    billingReturnRead.current = true;
    const returned = new URLSearchParams(window.location.search).get("billing");
    if (returned === "ok") {
      setBillingReturn("ok");
      setBillingWaiting(true);
    } else if (returned === "cancelled") {
      setBillingReturn("cancelled");
    }
  }, []);

  // The webhook flips the subscription, never this query string, so the page
  // waits for the API to confirm instead of unlocking anything locally.
  useEffect(() => {
    if (!billingWaiting) return;
    if (billing?.hasLiveSubscription) {
      setBillingWaiting(false);
      return;
    }
    if (billingPolls.current >= BILLING_POLL_ATTEMPTS) {
      setBillingWaiting(false);
      return;
    }
    const timer = setTimeout(() => {
      billingPolls.current += 1;
      refreshBilling();
    }, BILLING_POLL_INTERVAL_MS);
    return () => clearTimeout(timer);
  }, [billingWaiting, billing, refreshBilling]);

  // Which providers this landlord may use decides the first screen: a choice
  // when there are two, straight into the only one otherwise.
  useEffect(() => {
    let cancelled = false;
    (async () => {
      try {
        const res = await fetch(`${apiUrl}/api/v1/bank-connections/options`, {
          credentials: "include",
        });
        const o: ProviderOptions | null = res.ok ? (await res.json()).data : null;
        if (cancelled) return;
        setOptions(o);
        const providers = o?.providers ?? ["ponto"];
        // ?provider=ponto comes from the Enable Banking setup ("rather use Ponto").
        const wanted = new URLSearchParams(window.location.search).get("provider");
        if (wanted === "ponto" && providers.includes("ponto")) setStep("info");
        else if (providers.length === 0) setStep("none");
        else if (providers.length > 1) setStep("choose");
        else if (providers[0] === "enable_banking") router.replace("/bank-connections/enable-banking");
        else setStep("info");
      } catch {
        if (!cancelled) setStep("info");
      }
    })();
    return () => {
      cancelled = true;
    };
  }, [apiUrl, router]);
  const [selectedInstitutionId, setSelectedInstitutionId] = useState("");
  const [submitting, setSubmitting] = useState(false);
  // Set when the API required payment but handed back no Checkout URL.
  const [paywallBlocked, setPaywallBlocked] = useState(false);

  const handleConnect = async () => {
    if (!selectedInstitutionId) return;
    setSubmitting(true);
    setPaywallBlocked(false);
    try {
      const res = await fetch(`${apiUrl}/api/v1/bank-connections`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({ institutionId: selectedInstitutionId }),
      });
      if (res.ok) {
        const data = await res.json();
        const consentLink = data?.data?.consentLink;
        if (consentLink) {
          setStep("redirecting");
          window.location.href = consentLink;
          return;
        }
        setStep("error");
        return;
      }
      if (res.status === 402) {
        // Bank tracking has to be paid for first. Branch on the code, never on
        // the message: the body's error text is English and is never shown.
        const data = await res.json().catch(() => null);
        if (data?.code === "BANK_TRACKING_CHECKOUT") {
          if (typeof data?.url === "string" && data.url) {
            // The Checkout page opens in the landlord's own language; the API
            // passes that through, so nothing past this redirect needs copy.
            setStep("redirecting");
            window.location.href = data.url;
            return;
          }
          // Payment is required but no Checkout URL came back. Explain the
          // paywall in the landlord's language rather than falling back to a
          // generic connection error.
          setPaywallBlocked(true);
          setStep("error");
          return;
        }
      }
      setStep("error");
    } catch {
      setStep("error");
    } finally {
      setSubmitting(false);
    }
  };

  return (
    <div className="max-w-2xl mx-auto">
      {/* Back from Checkout. The connect button stays gated by the API either
          way; this only reports what the status endpoint says. */}
      {billingReturn === "ok" &&
        (billing?.hasLiveSubscription ? (
          <Card className="mb-4 border-green-300 bg-green-50">
            <CardContent className="pt-6">
              <p className="text-sm font-medium text-green-800">{tb("bankTrackingReady")}</p>
            </CardContent>
          </Card>
        ) : (
          <Card className="mb-4">
            <CardContent className="pt-6">
              <p className="flex items-center gap-2 text-sm text-muted-foreground">
                {billingWaiting && <Loader2 className="h-4 w-4 animate-spin" />}
                {tb("bankTrackingWaiting")}
              </p>
            </CardContent>
          </Card>
        ))}

      {step === "loading" && <Skeleton className="h-48 w-full" />}

      {step === "none" && (
        <Card>
          <CardContent className="pt-6 text-sm text-muted-foreground">{t("choose.none")}</CardContent>
        </Card>
      )}

      {step === "choose" && options && (
        <div className="space-y-4">
          <h1 className="text-2xl font-semibold">{t("choose.title")}</h1>
          {options.providers.map((p) =>
            p === "enable_banking" ? (
              <Card key={p}>
                <CardHeader>
                  <CardTitle className="flex items-center gap-2 text-base">
                    {t("choose.ebTitle")}
                    <span className="rounded-full bg-green-100 px-2 py-0.5 text-xs font-medium text-green-800">
                      {t("choose.free")}
                    </span>
                  </CardTitle>
                </CardHeader>
                <CardContent className="space-y-1 text-sm text-muted-foreground">
                  <p>{t("choose.ebLine1")}</p>
                  <p>{t("choose.ebLine2")}</p>
                </CardContent>
                <CardFooter>
                  <Button onClick={() => router.push("/bank-connections/enable-banking")}>
                    {t("continue")}
                  </Button>
                </CardFooter>
              </Card>
            ) : (
              <Card key={p}>
                <CardHeader>
                  <CardTitle className="text-base">{t("choose.pontoTitle")}</CardTitle>
                </CardHeader>
                <CardContent className="space-y-1 text-sm text-muted-foreground">
                  <p>{t("choose.pontoLine1")}</p>
                  <p>{t("choose.pontoLine2")}</p>
                </CardContent>
                <CardFooter>
                  <Button variant="outline" onClick={() => setStep("info")}>
                    {t("continue")}
                  </Button>
                </CardFooter>
              </Card>
            ),
          )}
          <Button variant="ghost" onClick={() => router.push("/bank-connections")}>
            {t("cancel")}
          </Button>
        </div>
      )}

      {step === "info" && (
        <Card>
          <CardHeader>
            <CardTitle>{t("aboutToConnect")}</CardTitle>
          </CardHeader>
          <CardContent className="space-y-3">
            <p className="text-sm text-muted-foreground">
              {t("pricingDisclosure")}
            </p>
            {needsBilling && (
              <div className="rounded-lg border border-amber-300 bg-amber-50 px-4 py-3">
                <p className="text-sm font-medium">{tb("bankTrackingPaywallTitle")}</p>
                <p className="mt-1 text-sm text-muted-foreground">
                  {tb("bankTrackingPaywallBody")}
                </p>
              </div>
            )}
            <p className="text-sm text-muted-foreground">{t("tosNotice")}</p>
            <Link
              href="/terms"
              className="text-sm text-primary underline underline-offset-4"
            >
              {t("viewTerms")}
            </Link>
          </CardContent>
          <CardFooter className="gap-3">
            <Button onClick={() => setStep("select")}>
              {needsBilling ? tb("bankTrackingContinue") : t("continue")}
            </Button>
            <Button
              variant="outline"
              onClick={() => router.push("/bank-connections")}
            >
              {t("cancel")}
            </Button>
          </CardFooter>
        </Card>
      )}

      {step === "select" && (
        <Card>
          <CardHeader>
            <CardTitle>{t("selectInstitution")}</CardTitle>
            <CardDescription>{t("subtitle")}</CardDescription>
          </CardHeader>
          <CardContent>
            <InstitutionPicker
              country="BE"
              value={selectedInstitutionId}
              onChange={setSelectedInstitutionId}
              disabled={submitting}
            />
          </CardContent>
          <CardFooter className="gap-3">
            <Button
              onClick={handleConnect}
              disabled={!selectedInstitutionId || submitting}
            >
              {t("connect")}
            </Button>
            <Button
              variant="outline"
              onClick={() => setStep("info")}
              disabled={submitting}
            >
              {t("back")}
            </Button>
          </CardFooter>
        </Card>
      )}

      {step === "redirecting" && (
        <Card>
          <CardContent className="pt-6 space-y-4">
            <Skeleton className="h-10 w-full" />
            <p className="text-sm text-muted-foreground text-center">
              {t("redirecting")}
            </p>
          </CardContent>
        </Card>
      )}

      {step === "error" && (
        <Card>
          <CardContent className="pt-6 space-y-4 text-center">
            {paywallBlocked ? (
              <>
                <p className="text-sm font-medium">{tb("bankTrackingPaywallTitle")}</p>
                <p className="text-sm text-muted-foreground">{tb("bankTrackingPaywallBody")}</p>
              </>
            ) : (
              <p className="text-sm text-destructive">{t("connectError")}</p>
            )}
            <Button variant="outline" onClick={() => setStep("select")}>
              {t("retry")}
            </Button>
          </CardContent>
        </Card>
      )}
    </div>
  );
}
