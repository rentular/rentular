/**
 * What two starts racing on one challenge do.
 *
 * app_handoff_codes gives `challenge` a UNIQUE key, and mintLinkCode gets to
 * the row in two statements: a delete, then an insert. Interleave two mints and
 * the loser's insert hits that unique index for real. The contract documented
 * on AppHandoffStore.insertMinted is that the rejection propagates, so no code
 * is produced and the caller answers the request as a failed handoff rather
 * than handing out a value no row backs.
 *
 * The shapes asserted below are not invented. They were observed by driving the
 * real Drizzle store in apps/web/lib/appHandoffStore.ts against MariaDB 11
 * carrying packages/db/sql/app-handoff-codes.sql, with both deletes forced to
 * land before either insert:
 *
 *   name     "Error"
 *   code     "ER_DUP_ENTRY"
 *   errno    1062
 *   sqlState "23000"
 *   message  "Duplicate entry '<challenge>' for key
 *             'app_handoff_codes_challenge_unique'"
 *
 * That last line is the reason the route handlers log `err.name` and never the
 * error itself: the driver puts the challenge in the message. The challenge is
 * not a secret, but a log line that prints whatever a driver chose to put in a
 * message is one schema change away from printing something that is.
 *
 * The store cannot be imported here: apps/api sets rootDir to src, so a file in
 * apps/web is outside this program. The end-to-end proof against a live driver
 * belongs to the e2e harness.
 */

import { describe, it, expect, vi } from "vitest";
import {
  APP_HANDOFF_CLAIM_WINDOW_MS,
  mintLinkCode,
  randomHex32,
  sha256Hex,
  type AppHandoffRow,
  type AppHandoffStore,
} from "@rentular/shared/appHandoff";

/** A mysql2 duplicate-key rejection, in the shape MariaDB 11 actually raised. */
function duplicateChallenge(challenge: string): Error {
  return Object.assign(
    new Error(
      `Duplicate entry '${challenge}' for key 'app_handoff_codes_challenge_unique'`,
    ),
    { code: "ER_DUP_ENTRY", errno: 1062, sqlState: "23000" },
  );
}

/**
 * A store that behaves like the loser of the race: the delete found nothing to
 * remove because the winner had already deleted, and the insert then collided
 * with the winner's row.
 */
function losingStore(challenge: string) {
  const calls: string[] = [];
  const store: AppHandoffStore = {
    async deleteByChallenge() {
      calls.push("deleteByChallenge");
    },
    async insertMinted() {
      calls.push("insertMinted");
      throw duplicateChallenge(challenge);
    },
    async releaseForClaim() {
      calls.push("releaseForClaim");
      return 0;
    },
    async sweep() {
      calls.push("sweep");
    },
    async armCode() {
      calls.push("armCode");
      return 0;
    },
    async findByCodeHash(): Promise<AppHandoffRow | null> {
      calls.push("findByCodeHash");
      return null;
    },
    async deleteByIdAndCodeHash() {
      calls.push("deleteByIdAndCodeHash");
      return 0;
    },
  };
  return { store, calls };
}

describe("mintLinkCode under a duplicate challenge", () => {
  const challenge = sha256Hex(randomHex32());
  const now = new Date("2026-12-23T12:00:00.000Z");
  const input = { challenge, userId: "user-1", provider: "google" };

  it("rejects instead of returning a code", async () => {
    const { store } = losingStore(challenge);

    await expect(mintLinkCode(store, input, now)).rejects.toThrow(
      /Duplicate entry/,
    );
  });

  it("propagates the driver's own rejection, so the caller can tell what happened", async () => {
    const { store } = losingStore(challenge);

    const reason = await mintLinkCode(store, input, now).catch(
      (err: unknown) => err,
    );

    expect(reason).toBeInstanceOf(Error);
    expect((reason as { code?: string }).code).toBe("ER_DUP_ENTRY");
    expect((reason as { errno?: number }).errno).toBe(1062);
    expect((reason as { sqlState?: string }).sqlState).toBe("23000");
  });

  it("stops at the insert, so nothing is swept on a failed mint", async () => {
    const { store, calls } = losingStore(challenge);

    await mintLinkCode(store, input, now).catch(() => undefined);

    expect(calls).toEqual(["deleteByChallenge", "insertMinted"]);
    expect(calls).not.toContain("sweep");
  });

  it("never resolves, so a caller awaiting it cannot mistake the failure for a code", async () => {
    const { store } = losingStore(challenge);
    const settled = await Promise.allSettled([mintLinkCode(store, input, now)]);

    expect(settled[0]?.status).toBe("rejected");
    expect(settled).toHaveLength(1);
  });

  it("carries nothing loggable in the error name, and the challenge in the message", () => {
    const err = duplicateChallenge(challenge);

    // The routes log err.name and nothing else. This is why.
    expect(err.name).toBe("Error");
    expect(err.name).not.toContain(challenge);
    expect(err.message).toContain(challenge);
  });

  it("writes nothing to the console: the route decides what is logged, not the algorithm", async () => {
    const spy = vi.spyOn(console, "error").mockImplementation(() => undefined);
    const log = vi.spyOn(console, "log").mockImplementation(() => undefined);
    const { store } = losingStore(challenge);

    await mintLinkCode(store, input, now).catch(() => undefined);

    expect(spy).not.toHaveBeenCalled();
    expect(log).not.toHaveBeenCalled();
    spy.mockRestore();
    log.mockRestore();
  });

  it("a mint that does not collide still returns one lowercase hex code", async () => {
    const inserted: Array<Record<string, unknown>> = [];
    const store: AppHandoffStore = {
      ...losingStore(challenge).store,
      async insertMinted(row) {
        inserted.push(row);
      },
      async sweep() {},
    };

    const code = await mintLinkCode(store, input, now);

    expect(code).toMatch(/^[0-9a-f]{64}$/);
    expect(inserted).toHaveLength(1);
    // The plaintext is never handed to the store, only its digest.
    expect(JSON.stringify(inserted[0])).not.toContain(code);
    expect(inserted[0]?.codeHash).toBe(sha256Hex(code));
    expect(inserted[0]?.claimExpiresAt).toEqual(
      new Date(now.getTime() + APP_HANDOFF_CLAIM_WINDOW_MS),
    );
  });
});
