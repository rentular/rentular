/**
 * The landlord's own Holosign connection, mounted at /api/v1/holosign.
 *
 *   GET  /connection        this landlord's connection state, never a key
 *   POST /connect           ask the landlord (or another address) to connect
 *   POST /disconnect        delete everything Rentular holds for them
 *   POST /paste-key         store a key the landlord pasted, after it is proved
 *   GET  /webhook-endpoint  the receiver URL to paste into Holosign
 *
 * There is no redirect target here and no state token: the account-request
 * flow has no redirect carrying anything back, and correlation is the request
 * id on our own row.
 *
 * Every route acts on the session user and takes no owner, request or
 * connection id from the client, so one landlord's connection cannot be named
 * by another. Each mutating route ends by returning a freshly read
 * `getConnectionStatus`, so the browser always renders the stored projection
 * and never a locally mutated copy.
 */

import { Hono } from "hono";
import { zValidator } from "@hono/zod-validator";
import { z } from "zod";
import { eq } from "drizzle-orm";
import { getDb, users } from "@rentular/db";
import { safeErrorMessage } from "../lib/holosign";
import {
  getConnectionStatus,
  disconnectConnection,
  webhookEndpointFor,
} from "../lib/holosignConnections";
import { startConnect, pasteKey } from "../services/holosignConnect";
import { getRequiredUserId, requireAuth } from "../lib/routeAuth";

export const holosignRouter = new Hono();

// index.ts already applies requireAuth across /api/v1, and it is applied again
// here so the router carries its own guarantee wherever it is mounted. There is
// nothing public in this file.
holosignRouter.use("*", requireAuth);

/** The address Holosign knows the landlord by, which is their Rentular login. */
async function accountEmail(userId: string): Promise<string> {
  const rows = await getDb()
    .select({ email: users.email })
    .from(users)
    .where(eq(users.id, userId))
    .limit(1);
  return rows[0]?.email ?? "";
}

/** Where Holosign should deliver this landlord's events. */
function webhookBase(): string {
  return (process.env.API_URL || process.env.NEXT_PUBLIC_API_URL || "http://localhost:4000").replace(
    /\/$/,
    "",
  );
}

// The bounds are the column widths, so an oversized value is a 400 and never a
// truncated row. The address is checked no more strictly than a tenant's is:
// Holosign is the only party that can say whether an address can receive the
// approval, and it will not say.
const connectSchema = z.object({
  email: z.string().trim().email().max(254).optional(),
});

// A Holosign key is one token with a fixed prefix. Anything with whitespace in
// it is a paste accident, and anything longer than this is not a key, so both
// are refused before the provider is asked about them.
const pasteKeySchema = z.object({
  apiKey: z
    .string()
    .min(12)
    .max(300)
    .regex(/^hsk_live_\S+$/),
  webhookSecret: z.string().min(8).max(300).regex(/^\S+$/).optional(),
});

holosignRouter.get("/connection", async (c) => {
  const userId = getRequiredUserId(c);
  return c.json({ data: await getConnectionStatus(userId) });
});

holosignRouter.post("/connect", zValidator("json", connectSchema), async (c) => {
  const userId = getRequiredUserId(c);
  const { email } = c.req.valid("json");

  try {
    const result = await startConnect({
      ownerId: userId,
      accountEmail: await accountEmail(userId),
      requestedEmail: email ?? null,
    });

    if (!result.ok) {
      if (result.code === "FORBIDDEN") {
        // Rentular's own Holosign account, not the landlord's: nothing they can
        // do about it, so it is a 503 and not a 4xx aimed at them.
        return c.json({ error: "Signing is not available right now.", code: result.code }, 503);
      }
      return c.json({ error: "This address cannot be asked right now.", code: result.code }, 409);
    }

    return c.json({ data: await getConnectionStatus(userId) });
  } catch (err) {
    console.error(`[Holosign] Connect failed for owner ${userId}: ${safeErrorMessage(err)}`);
    return c.json({ error: "Failed to start the connection" }, 500);
  }
});

holosignRouter.post("/disconnect", async (c) => {
  const userId = getRequiredUserId(c);
  try {
    await disconnectConnection(userId);
  } catch (err) {
    console.error(`[Holosign] Disconnect failed for owner ${userId}: ${safeErrorMessage(err)}`);
    return c.json({ error: "Failed to disconnect" }, 500);
  }
  return c.json({ data: await getConnectionStatus(userId) });
});

holosignRouter.post("/paste-key", zValidator("json", pasteKeySchema), async (c) => {
  const userId = getRequiredUserId(c);
  const body = c.req.valid("json");

  try {
    const result = await pasteKey({
      ownerId: userId,
      accountEmail: await accountEmail(userId),
      apiKey: body.apiKey,
      webhookSecret: body.webhookSecret ?? null,
    });

    if (!result.ok) {
      return c.json({ error: "Holosign did not accept that key.", code: result.code }, 400);
    }

    return c.json({ data: await getConnectionStatus(userId) });
  } catch (err) {
    console.error(`[Holosign] Storing a pasted credential failed for owner ${userId}: ${safeErrorMessage(err)}`);
    return c.json({ error: "Failed to store the key" }, 500);
  }
});

holosignRouter.get("/webhook-endpoint", async (c) => {
  const userId = getRequiredUserId(c);
  const endpoint = await webhookEndpointFor(userId);
  if (!endpoint) return c.json({ data: null });
  return c.json({
    data: {
      url: `${webhookBase()}/api/v1/webhooks/holosign/${endpoint.token}`,
      configured: endpoint.configured,
    },
  });
});
