import { serve } from "@hono/node-server";
import { sql } from "drizzle-orm";
import { Hono } from "hono";
import { cors } from "hono/cors";
import { csrf } from "hono/csrf";
import { logger } from "hono/logger";
import { prettyJSON } from "hono/pretty-json";
import Redis from "ioredis";
import { getDb } from "@rentular/db";
import { RENTULAR_VERSION } from "@rentular/shared";
import { propertiesRouter } from "./routes/properties";
import { tenantsRouter } from "./routes/tenants";
import { leasesRouter } from "./routes/leases";
import { paymentsRouter } from "./routes/payments";
import { reminderMuteRouter } from "./routes/reminderMute";
import { indexationRouter } from "./routes/indexation";
import { webhooksRouter } from "./routes/webhooks";
import { settingsRouter } from "./routes/settings";
import { authRouter } from "./routes/auth";
import { costsRouter } from "./routes/costs";
import { rentAdjustmentsRouter } from "./routes/rentAdjustments";
import { bankAccountsRouter } from "./routes/bankAccounts";
import { bankConnectionsRouter } from "./routes/bankConnections";
import { bankTransactionsRouter } from "./routes/bankTransactions";
import { propertyManagersRouter } from "./routes/propertyManagers";
import { communicationsRouter } from "./routes/communications";
import { gocardlessRouter } from "./routes/gocardless";
import { supportRouter } from "./routes/support";
import { maintenanceRouter } from "./routes/maintenance";
import { stripeRouter } from "./routes/stripe";
import { importRouter } from "./routes/import";
import { landlordActionsRouter } from "./routes/landlordActions";
import { smsRouter } from "./routes/sms";
import { ledgerRouter } from "./routes/ledger";
import { apiTokensRouter } from "./routes/apiTokens";
import { billingRouter } from "./routes/billing";
import { appVersionRouter } from "./routes/appVersion";
import { inboundRouter } from "./routes/inbound";
import { holosignRouter } from "./routes/holosign";
import { leaseSigningRouter } from "./routes/leaseSigning";
import { holosignWebhookRouter } from "./routes/holosignWebhook";
import { setupPaymentCheckSchedule } from "./jobs/paymentCheckWorker";
import { setupLandlordReportSchedule } from "./jobs/landlordReportWorker";
import { setupWebhookCleanupSchedule } from "./services/webhookCleanup";
import { setupBankStatementRetentionSchedule } from "./jobs/bankStatementRetentionWorker";
import { setupHealthIndexSchedule } from "./jobs/healthIndexWorker";
import { setupIndexationAlertSchedule } from "./jobs/indexationAlertWorker";
import { setupSepaCollectionSchedule } from "./jobs/sepaCollectionWorker";
import { setupBillingReconcileSchedule } from "./jobs/billingReconcileWorker";
import { setupHolosignConnectPollSchedule } from "./jobs/holosignConnectPollWorker";
import { setupHolosignReconcileSchedule } from "./jobs/holosignReconcileWorker";
import { emailQueue } from "./jobs/emailQueueWorker";
import { smsQueue } from "./jobs/smsQueueWorker";
import { importDiscoveryQueue } from "./jobs/importDiscoveryWorker";
import { importWriteQueue } from "./jobs/importWriteWorker";
import { authMiddleware } from "./lib/authMiddleware";
import { requireAuth, requireWriteScope } from "./lib/routeAuth";
import { shouldSkipCsrf } from "./lib/csrfPolicy";
import { logBillingBootState } from "./lib/billing";
import { safeErrorMessage } from "./lib/holosign";
import { bearerRateLimit, bearerAuditLog } from "./lib/apiTokenGuards";

const app = new Hono().basePath("/api/v1");

// Parse ALLOWED_ORIGINS env var (comma-separated) for both CORS and CSRF
const allowedOrigins = (process.env.ALLOWED_ORIGINS || process.env.WEB_URL || "http://localhost:3000")
  .split(",")
  .map((o) => o.trim())
  .filter(Boolean);

const protectedPrefixes = [
  "/properties",
  "/tenants",
  "/leases",
  "/payments",
  "/indexation",
  "/settings",
  "/costs",
  "/rent-adjustments",
  "/bank-accounts",
  "/bank-connections",
  "/bank-transactions",
  "/property-managers",
  "/communications",
  "/gocardless",
  // The lease signing routes need no entry of their own: they are mounted on
  // /leases, which is already here.
  "/holosign",
  "/maintenance",
  "/import",
  "/ledger",
  "/sms",
  "/api-tokens",
  "/billing",
];

// Middleware
app.use("*", logger());
app.use("*", prettyJSON());
// Live data must never be served from a stale client cache (e.g. the Android
// WebView). Mark every API response no-store unless a handler sets its own
// caching policy.
app.use("*", async (c, next) => {
  await next();
  if (!c.res.headers.has("Cache-Control")) {
    c.res.headers.set("Cache-Control", "no-store");
  }
});
app.use(
  "*",
  cors({
    origin: (origin) => (allowedOrigins.includes(origin) ? origin : allowedOrigins[0]),
    credentials: true,
  })
);
// CSRF protection for all state-changing requests (per D-01)
// Webhooks use provider signature verification instead, and Bearer PATs are not
// cookie credentials, so both are exempt (see shouldSkipCsrf).
app.use("*", async (c, next) => {
  if (shouldSkipCsrf(c)) return next();
  return csrf({ origin: (origin) => allowedOrigins.includes(origin) })(c, next);
});
app.use("*", authMiddleware);
// Rate limit before audit so a flood is rejected without flooding the audit
// table; audit then wraps everything after it, including 401s from requireAuth,
// so denied PAT calls are still recorded.
app.use("*", bearerRateLimit);
app.use("*", bearerAuditLog);
for (const prefix of protectedPrefixes) {
  app.use(prefix, requireAuth);
  app.use(`${prefix}/*`, async (c, next) => {
    // /bank-connections/callback uses the OAuth state JWT instead of the
    // session cookie — the user is returning from Ponto's redirect and has
    // no session-Cookie context. The state JWT signature gate (T-09-03-01)
    // replaces requireAuth on this single path.
    if (c.req.path.endsWith("/bank-connections/callback")) return next();
    // Same for the Enable Banking callback (state JWT bound to the landlord).
    if (c.req.path.endsWith("/bank-connections/enable-banking/callback")) return next();
    // Same for the GoCardless partner connect callback.
    if (c.req.path.endsWith("/gocardless/connect/callback")) return next();
    return requireAuth(c, next);
  });
  // A read-scoped PAT gets 403 on any state-changing method under a protected
  // prefix; cookie sessions (tokenScope null) and write PATs are unaffected.
  app.use(prefix, requireWriteScope);
  app.use(`${prefix}/*`, requireWriteScope);
}
// These write endpoints live outside protectedPrefixes but still change state,
// so a read-scoped PAT must get 403 here too (cookie sessions, tokenScope null,
// pass unchanged).
app.use("/support/chat", requireAuth, requireWriteScope);
app.use("/support/chat/*", requireAuth, requireWriteScope);

// Health check -- verifies DB + Redis connectivity (per D-12, not SMTP)
app.get("/health", async (c) => {
  const checks: Record<string, string> = {};

  // Database check
  try {
    const db = getDb();
    await db.execute(sql`SELECT 1`);
    checks.database = "ok";
  } catch {
    checks.database = "error";
  }

  // Redis check
  try {
    const redis = new Redis(process.env.REDIS_URL || "redis://localhost:6379", {
      connectTimeout: 3000,
      lazyConnect: true,
    });
    await redis.connect();
    await redis.ping();
    await redis.quit();
    checks.redis = "ok";
  } catch {
    checks.redis = "error";
  }

  const allOk = Object.values(checks).every((v) => v === "ok");
  return c.json(
    { status: allOk ? "healthy" : "degraded", checks, version: RENTULAR_VERSION },
    allOk ? 200 : 503
  );
});

// Public on purpose: the Android app calls this before login, also against
// self-hosted servers, to check that app and server versions match. Keep "/app"
// out of protectedPrefixes.
app.route("/app", appVersionRouter);

// Routes
app.route("/properties", propertiesRouter);
app.route("/tenants", tenantsRouter);
app.route("/leases", reminderMuteRouter);
app.route("/leases", leaseSigningRouter);
app.route("/leases", leasesRouter);
app.route("/payments", paymentsRouter);
app.route("/indexation", indexationRouter);
// Before the generic /webhooks mount, so the more specific path wins whatever
// the generic router comes to define. Public on purpose: a Holosign delivery
// carries no session cookie, it is authenticated by the signature over its raw
// body, and /api/v1/webhooks/ is already outside the CSRF check.
app.route("/webhooks/holosign", holosignWebhookRouter);
app.route("/webhooks", webhooksRouter);
app.route("/settings", settingsRouter);
app.route("/auth", authRouter);
app.route("/costs", costsRouter);
app.route("/rent-adjustments", rentAdjustmentsRouter);
app.route("/bank-accounts", bankAccountsRouter);
app.route("/bank-connections", bankConnectionsRouter);
app.route("/bank-transactions", bankTransactionsRouter);
app.route("/property-managers", propertyManagersRouter);
app.route("/communications", communicationsRouter);
app.route("/gocardless", gocardlessRouter);
app.route("/holosign", holosignRouter);
app.route("/support", supportRouter);
app.route("/maintenance", maintenanceRouter);
app.route("/stripe", stripeRouter);
app.route("/import", importRouter);
// Public: magic-link actions from the late-payment landlord email (token-authed).
app.route("/landlord-action", landlordActionsRouter);
// Public: tenant replies from the Cloudflare Email Worker (shared-secret authed).
app.route("/inbound", inboundRouter);
app.route("/sms", smsRouter);
app.route("/ledger", ledgerRouter);
app.route("/api-tokens", apiTokensRouter);
app.route("/billing", billingRouter);

// Start background job schedules
setupPaymentCheckSchedule().catch((err) =>
  console.error("Failed to setup payment check schedule:", err)
);
setupLandlordReportSchedule().catch((err) =>
  console.error("Failed to setup landlord report schedule:", err)
);
setupWebhookCleanupSchedule().catch((err) =>
  console.error("Failed to setup webhook cleanup schedule:", err)
);
setupBankStatementRetentionSchedule().catch((err) =>
  console.error("Failed to setup bank statement retention schedule:", err)
);
setupHealthIndexSchedule().catch((err) =>
  console.error("Failed to setup health index schedule:", err)
);
setupIndexationAlertSchedule().catch((err) =>
  console.error("Failed to setup indexation alert schedule:", err)
);
// Scheduling the daily SEPA run does not enable it: no debit is submitted
// unless SEPA_AUTO_COLLECT is set.
setupSepaCollectionSchedule().catch((err) =>
  console.error("[SepaCollection] schedule setup failed:", err)
);
// Daily convergence of the bank tracking quantity at Stripe. Harmless when
// billing is off: syncBankTrackingQuantity returns at once without a key.
setupBillingReconcileSchedule().catch((err) =>
  console.error("[BillingReconcile] schedule setup failed:", err)
);
// Both Holosign schedules talk to Redis to register their repeat job. A Redis
// outage at boot must not take the whole API down with it, and only the text of
// the error is logged: an error object can carry a bearer key on a nested
// request-options property.
setupHolosignConnectPollSchedule().catch((err) =>
  console.error("[Holosign] schedule setup failed:", safeErrorMessage(err))
);
setupHolosignReconcileSchedule().catch((err) =>
  console.error("[Holosign] schedule setup failed:", safeErrorMessage(err))
);

// Email queue is auto-started by importing the worker module
console.log(`[EmailQueue] Worker started (rate limit: ${process.env.EMAIL_RATE_LIMIT || 30}/min)`);
console.log(`[SmsQueue] Worker started (rate limit: ${process.env.SMS_RATE_LIMIT || 10}/min, provider: ${process.env.SMS_PROVIDER || "console"})`);
console.log("[ImportDiscovery] Worker started");
console.log("[ImportWrite] Worker started");
// One line saying which side of the billing switch this install is on.
logBillingBootState();

// 404 handler
app.notFound((c) => c.json({ error: "Not found" }, 404));

// Error handler
app.onError((err, c) => {
  console.error("Unhandled error:", err);
  return c.json({ error: "Internal server error" }, 500);
});

const port = Number(process.env.API_PORT) || 4000;
console.log(`Rentular API running on http://localhost:${port}`);

serve({ fetch: app.fetch, port });

export default app;
export type AppType = typeof app;
