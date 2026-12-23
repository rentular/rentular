"use client";

import { useCallback, useEffect, useState } from "react";

/**
 * The plan state the API reports for the signed-in landlord. Every number here
 * is authoritative: the browser never derives plan state from a query string or
 * from local storage, because that would be a free upgrade for anyone who can
 * edit a URL.
 */
export interface BillingStatus {
  /** False on a self-hosted install with no Stripe environment: no limits, no charges. */
  enabled: boolean;
  /** An account the operator exempted from every limit and charge. */
  exempt: boolean;
  /** No property limit applies, whether through the plan, an exemption or a disabled setup. */
  unlimited: boolean;
  plan: "free" | "onbeperkt";
  /** The raw Stripe subscription status, or null when there is none. */
  status: string | null;
  hasLiveSubscription: boolean;
  cancelAtPeriodEnd: boolean;
  currentPeriodEnd: string | null;
  propertyCount: number;
  propertyLimit: number | null;
  smsAllowed: boolean;
  smsReason: "plan" | "limit" | null;
  smsUsed: number;
  smsLimit: number | null;
  bankTrackingQuantity: number;
  hasCustomer: boolean;
  prices: {
    onbeperktEur: number;
    bankTrackingEur: number;
    vatPercent: number;
  };
}

export interface UseBillingStatus {
  status: BillingStatus | null;
  loading: boolean;
  error: boolean;
  refresh: () => Promise<void>;
}

/**
 * True when payment actions are worth showing at all. A self-hosted install and
 * an exempt account have nothing to buy, so the UI shows plan information
 * without a single dead button (BILL-06).
 */
export function isBillingActive(status: BillingStatus | null): boolean {
  return status !== null && status.enabled && !status.exempt;
}

/**
 * Reads GET /api/v1/billing/status. A failed load sets `error` and leaves
 * `status` null; it never throws, so a billing outage cannot take down the page
 * that renders it.
 */
export function useBillingStatus(apiUrl: string): UseBillingStatus {
  const [status, setStatus] = useState<BillingStatus | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState(false);

  const refresh = useCallback(async () => {
    try {
      const res = await fetch(`${apiUrl}/api/v1/billing/status`, {
        credentials: "include",
      });
      if (!res.ok) {
        setError(true);
        return;
      }
      const body = (await res.json()) as { data?: BillingStatus };
      if (!body?.data) {
        setError(true);
        return;
      }
      setStatus(body.data);
      setError(false);
    } catch {
      setError(true);
    } finally {
      setLoading(false);
    }
  }, [apiUrl]);

  useEffect(() => {
    refresh();
  }, [refresh]);

  return { status, loading, error, refresh };
}
