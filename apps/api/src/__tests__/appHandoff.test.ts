/**
 * Unit tests for the pure app-handoff logic in packages/shared/src/appHandoff.ts.
 *
 * apps/web has no test runner (D-28), so everything that decides whether a
 * handoff code is honoured lives in packages/shared and is proven from here.
 * The store is faked in memory, recording the name and the arguments of every
 * call, so three things can be asserted that a real database would hide: the
 * order of the calls (the row is burned before any other check), the atomic row
 * counts that decide a race, and the absence of any plaintext code or verifier
 * in anything the store ever received.
 */

import { describe, it, expect, vi } from "vitest";
import {
  APP_HANDOFF_CLAIM_WINDOW_MS,
  APP_HANDOFF_CODE_TTL_MS,
  APP_HANDOFF_DONE_PATH,
  APP_HANDOFF_LINK_FRAGMENT_KEY,
  APP_HANDOFF_RETURN_PATH,
  APP_HANDOFF_SENTINEL_PATH,
  APP_HANDOFF_SWEEP_AFTER_MS,
  APP_HANDOFF_SOCIAL_PROVIDERS,
  APP_HANDOFF_UA_TOKEN,
  APP_UA_TOKEN,
  affectedRowsOf,
  claimHandoff,
  clientKeyFromHeaders,
  APP_HANDOFF_PAIRING_CODE_LENGTH,
  APP_HANDOFF_PAIRING_FIELD,
  pairingCodeFor,
  pairingCodeMatches,
  confirmHandoff,
  consumeHandoff,
  createRateLimiter,
  isAllowedSocialProvider,
  isHex64,
  mintLinkCode,
  randomHex32,
  sha256Hex,
  verifierMatchesChallenge,
  type AppHandoffRow,
  type AppHandoffStore,
} from "@rentular/shared/appHandoff";

/**
 * The cross-language test vector. Plan 13-03 asserts the same pair in Kotlin,
 * so the Android verifier and the server challenge cannot drift apart.
 */
const VECTOR_VERIFIER =
  "0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef";
const VECTOR_CHALLENGE =
  "a8ae6e6ee929abea3afcfc5258c8ccd6f85273e0d4626d26c7279f3250f77c8e";

const OTHER_VERIFIER =
  "fedcba9876543210fedcba9876543210fedcba9876543210fedcba9876543210";

const USER_ID = "user-1";
const T0 = new Date("2026-12-01T10:00:00.000Z");

interface FakeRow {
  id: string;
  userId: string;
  provider: string;
  challenge: string;
  codeHash: string | null;
  codeExpiresAt: Date | null;
  claimExpiresAt: Date;
}

interface FakeStore extends AppHandoffStore {
  rows: FakeRow[];
  calls: Array<{ name: string; args: unknown[] }>;
  names(): string[];
  received(needle: string): boolean;
}

/**
 * In-memory stand-in for the Drizzle store of plan 13-05. releaseForClaim and
 * armCode model the single atomic UPDATE each one is contracted to be,
 * including the "code hash is / is not already set" guard that makes the
 * database, not the caller, decide a race.
 */
function createFakeStore(): FakeStore {
  const rows: FakeRow[] = [];
  const calls: Array<{ name: string; args: unknown[] }> = [];

  return {
    rows,
    calls,
    names() {
      return calls.map((call) => call.name);
    },
    received(needle: string) {
      return JSON.stringify(calls).includes(needle);
    },

    async deleteByChallenge(challenge: string): Promise<void> {
      calls.push({ name: "deleteByChallenge", args: [challenge] });
      for (let i = rows.length - 1; i >= 0; i -= 1) {
        if (rows[i].challenge === challenge) rows.splice(i, 1);
      }
    },

    async insertMinted(row): Promise<void> {
      calls.push({ name: "insertMinted", args: [row] });
      rows.push({
        id: row.id,
        userId: row.userId,
        provider: row.provider,
        challenge: row.challenge,
        codeHash: row.codeHash,
        codeExpiresAt: row.codeExpiresAt,
        claimExpiresAt: row.claimExpiresAt,
      });
    },

    async releaseForClaim(input): Promise<number> {
      calls.push({ name: "releaseForClaim", args: [input] });
      const row = rows.find(
        (candidate) =>
          candidate.challenge === input.challenge &&
          candidate.userId === input.userId &&
          candidate.codeHash !== null &&
          candidate.claimExpiresAt.getTime() > input.now.getTime(),
      );
      if (!row) return 0;
      row.codeHash = null;
      row.codeExpiresAt = null;
      return 1;
    },

    async sweep(before: Date): Promise<void> {
      calls.push({ name: "sweep", args: [before] });
    },

    async armCode(input): Promise<number> {
      calls.push({ name: "armCode", args: [input] });
      const row = rows.find(
        (candidate) =>
          candidate.challenge === input.challenge &&
          candidate.codeHash === null &&
          candidate.claimExpiresAt.getTime() > input.now.getTime(),
      );
      if (!row) return 0;
      row.codeHash = input.codeHash;
      row.codeExpiresAt = input.codeExpiresAt;
      return 1;
    },

    async findByCodeHash(codeHash: string): Promise<AppHandoffRow | null> {
      calls.push({ name: "findByCodeHash", args: [codeHash] });
      const row = rows.find((candidate) => candidate.codeHash === codeHash);
      if (!row) return null;
      return {
        id: row.id,
        userId: row.userId,
        challenge: row.challenge,
        codeExpiresAt: row.codeExpiresAt,
      };
    },

    async deleteByIdAndCodeHash(id: string, codeHash: string): Promise<number> {
      calls.push({ name: "deleteByIdAndCodeHash", args: [id, codeHash] });
      const index = rows.findIndex(
        (candidate) => candidate.id === id && candidate.codeHash === codeHash,
      );
      if (index === -1) return 0;
      rows.splice(index, 1);
      return 1;
    },
  };
}

/** A store carrying one MINTED row for the vector challenge, as of T0. */
async function mintFixture(now: Date = T0): Promise<{
  store: FakeStore;
  code: string;
}> {
  const store = createFakeStore();
  const code = await mintLinkCode(
    store,
    { challenge: VECTOR_CHALLENGE, userId: USER_ID, provider: "google" },
    now,
  );
  return { store, code };
}

function at(base: Date, offsetMs: number): Date {
  return new Date(base.getTime() + offsetMs);
}

describe("appHandoff hashing", () => {
  it("hashes the documented SHA-256 test vector", () => {
    expect(sha256Hex("abc")).toBe(
      "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad",
    );
  });

  it("hashes the cross-language verifier to the cross-language challenge", () => {
    expect(sha256Hex(VECTOR_VERIFIER)).toBe(VECTOR_CHALLENGE);
  });

  it("accepts exactly 64 lowercase hex characters", () => {
    expect(isHex64(VECTOR_VERIFIER)).toBe(true);
    expect(isHex64("a".repeat(64))).toBe(true);
  });

  it("rejects anything that is not 64 lowercase hex characters", () => {
    expect(isHex64("a".repeat(63))).toBe(false);
    expect(isHex64("a".repeat(65))).toBe(false);
    expect(isHex64(VECTOR_VERIFIER.toUpperCase())).toBe(false);
    expect(isHex64("g".repeat(64))).toBe(false);
    expect(isHex64(12345)).toBe(false);
    expect(isHex64(null)).toBe(false);
    expect(isHex64(undefined)).toBe(false);
    expect(isHex64("")).toBe(false);
  });

  it("mints 64 lowercase hex characters that differ between calls", () => {
    const first = randomHex32();
    const second = randomHex32();
    expect(isHex64(first)).toBe(true);
    expect(isHex64(second)).toBe(true);
    expect(first).not.toBe(second);
  });

  it("emits lowercase hex from every producer, because Kotlin refuses uppercase", () => {
    // Handoff.kt (plan 13-03) rejects uppercase hex and has a test saying so,
    // so the casing of what crosses to the device is pinned here as well.
    for (let i = 0; i < 20; i += 1) {
      const minted = randomHex32();
      expect(minted).toBe(minted.toLowerCase());
    }
    expect(sha256Hex("abc")).toBe(sha256Hex("abc").toLowerCase());
    expect(sha256Hex(VECTOR_VERIFIER)).toBe(VECTOR_CHALLENGE.toLowerCase());
  });

  it("pins the paths and the fragment key the Android side matches on", () => {
    // Handoff.isReturnLink expects this exact path on www.rentular.com and
    // reads the code out of the "#c=" fragment.
    expect(APP_HANDOFF_RETURN_PATH).toBe("/app/auth/handoff");
    expect(APP_HANDOFF_LINK_FRAGMENT_KEY).toBe("c");
    expect(APP_HANDOFF_SENTINEL_PATH).toBe("/app/social-signin");
    expect(APP_HANDOFF_DONE_PATH).toBe("/app/handoff-done");
    expect(APP_UA_TOKEN).toBe("RentularApp/");
    expect(APP_HANDOFF_UA_TOKEN).toBe("RentularAppLinks/1");
  });

  it("pins the two timing windows the whole flow is built on", () => {
    expect(APP_HANDOFF_CODE_TTL_MS).toBe(60_000);
    expect(APP_HANDOFF_CLAIM_WINDOW_MS).toBe(600_000);
    expect(APP_HANDOFF_SWEEP_AFTER_MS).toBe(3_600_000);
  });

  it("matches a verifier against the challenge it hashes to", () => {
    expect(verifierMatchesChallenge(VECTOR_VERIFIER, VECTOR_CHALLENGE)).toBe(
      true,
    );
  });

  it("refuses a verifier that differs in one character", () => {
    const tampered = `${VECTOR_VERIFIER.slice(0, 63)}e`;
    expect(tampered).not.toBe(VECTOR_VERIFIER);
    expect(verifierMatchesChallenge(tampered, VECTOR_CHALLENGE)).toBe(false);
  });

  it("refuses a challenge of the wrong length instead of throwing", () => {
    expect(() =>
      verifierMatchesChallenge(VECTOR_VERIFIER, VECTOR_CHALLENGE.slice(0, 32)),
    ).not.toThrow();
    expect(
      verifierMatchesChallenge(VECTOR_VERIFIER, VECTOR_CHALLENGE.slice(0, 32)),
    ).toBe(false);
    expect(verifierMatchesChallenge(VECTOR_VERIFIER, "")).toBe(false);
    expect(verifierMatchesChallenge("", "")).toBe(false);
    expect(verifierMatchesChallenge("", VECTOR_CHALLENGE)).toBe(false);
  });

  it("reads the row count out of every driver result shape it knows", () => {
    expect(affectedRowsOf([{ affectedRows: 1 }, undefined])).toBe(1);
    expect(affectedRowsOf({ affectedRows: 1 })).toBe(1);
    expect(affectedRowsOf({ rowsAffected: 1 })).toBe(1);
    expect(affectedRowsOf([{ affectedRows: 0 }])).toBe(0);
  });

  it("returns zero for a result shape it does not recognise", () => {
    expect(affectedRowsOf(null)).toBe(0);
    expect(affectedRowsOf(undefined)).toBe(0);
    expect(affectedRowsOf("1")).toBe(0);
    expect(affectedRowsOf([])).toBe(0);
    expect(affectedRowsOf({})).toBe(0);
    expect(affectedRowsOf([{ affectedRows: "1" }])).toBe(0);
  });

  it("allows only the three social providers, as data", () => {
    expect(APP_HANDOFF_SOCIAL_PROVIDERS).toEqual([
      "google",
      "facebook",
      "twitter",
    ]);
    expect(isAllowedSocialProvider("google")).toBe(true);
    expect(isAllowedSocialProvider("facebook")).toBe(true);
    expect(isAllowedSocialProvider("twitter")).toBe(true);
  });

  it("refuses any other provider id", () => {
    expect(isAllowedSocialProvider("github")).toBe(false);
    expect(isAllowedSocialProvider("credentials")).toBe(false);
    expect(isAllowedSocialProvider("app-handoff")).toBe(false);
    expect(isAllowedSocialProvider("")).toBe(false);
    expect(isAllowedSocialProvider(1)).toBe(false);
    expect(isAllowedSocialProvider(null)).toBe(false);
  });
});

describe("appHandoff claim", () => {
  it("mints a link code, replaces any earlier row and sweeps", async () => {
    const { store, code } = await mintFixture();

    expect(store.names()).toEqual([
      "deleteByChallenge",
      "insertMinted",
      "sweep",
    ]);
    expect(store.calls[0].args[0]).toBe(VECTOR_CHALLENGE);

    const inserted = store.calls[1].args[0] as {
      id: string;
      challenge: string;
      codeHash: string;
      codeExpiresAt: Date;
      userId: string;
      provider: string;
      claimExpiresAt: Date;
    };
    expect(inserted.challenge).toBe(VECTOR_CHALLENGE);
    expect(inserted.userId).toBe(USER_ID);
    expect(inserted.provider).toBe("google");
    expect(inserted.codeHash).toBe(sha256Hex(code));
    expect(inserted.codeExpiresAt.getTime()).toBe(
      T0.getTime() + APP_HANDOFF_CODE_TTL_MS,
    );
    expect(inserted.claimExpiresAt.getTime()).toBe(
      T0.getTime() + APP_HANDOFF_CLAIM_WINDOW_MS,
    );
    expect(inserted.id.length).toBeGreaterThan(0);

    expect((store.calls[2].args[0] as Date).getTime()).toBe(
      T0.getTime() - APP_HANDOFF_SWEEP_AFTER_MS,
    );

    expect(isHex64(code)).toBe(true);
    expect(store.received(code)).toBe(false);
  });

  it("honours a link code with no confirmation and no claim in between", async () => {
    const { store, code } = await mintFixture();

    await expect(
      consumeHandoff(store, { code, verifier: VECTOR_VERIFIER }, T0),
    ).resolves.toBe(USER_ID);
  });

  it("returns nothing to a claim on a row that was never confirmed", async () => {
    const { store } = await mintFixture();

    await expect(claimHandoff(store, VECTOR_VERIFIER, T0)).resolves.toBeNull();
  });

  it("confirms once for the right user and never again", async () => {
    const { store } = await mintFixture();

    await expect(
      confirmHandoff(
        store,
        { challenge: VECTOR_CHALLENGE, userId: USER_ID },
        T0,
      ),
    ).resolves.toBe(true);
    await expect(
      confirmHandoff(
        store,
        { challenge: VECTOR_CHALLENGE, userId: USER_ID },
        T0,
      ),
    ).resolves.toBe(false);
  });

  it("refuses a confirmation by another user", async () => {
    const { store } = await mintFixture();

    await expect(
      confirmHandoff(
        store,
        { challenge: VECTOR_CHALLENGE, userId: "user-2" },
        T0,
      ),
    ).resolves.toBe(false);
  });

  it("refuses a confirmation after the claim window", async () => {
    const { store } = await mintFixture();

    await expect(
      confirmHandoff(
        store,
        { challenge: VECTOR_CHALLENGE, userId: USER_ID },
        at(T0, APP_HANDOFF_CLAIM_WINDOW_MS + 1),
      ),
    ).resolves.toBe(false);
  });

  it("refuses a confirmation for an unknown challenge", async () => {
    const { store } = await mintFixture();

    await expect(
      confirmHandoff(
        store,
        { challenge: sha256Hex(OTHER_VERIFIER), userId: USER_ID },
        T0,
      ),
    ).resolves.toBe(false);
  });

  it("kills the link code when the fallback is confirmed", async () => {
    const { store, code } = await mintFixture();

    await confirmHandoff(
      store,
      { challenge: VECTOR_CHALLENGE, userId: USER_ID },
      T0,
    );

    await expect(
      consumeHandoff(store, { code, verifier: VECTOR_VERIFIER }, T0),
    ).resolves.toBeNull();
  });

  it("returns nothing when no row matches the verifier, and arms no plaintext", async () => {
    const store = createFakeStore();

    await expect(claimHandoff(store, VECTOR_VERIFIER, T0)).resolves.toBeNull();

    expect(store.names()).toEqual(["armCode"]);
    const armed = store.calls[0].args[0] as Record<string, unknown>;
    expect(Object.keys(armed).sort()).toEqual([
      "challenge",
      "codeExpiresAt",
      "codeHash",
      "now",
    ]);
    expect(isHex64(armed.codeHash as string)).toBe(true);
    expect(armed.challenge).toBe(VECTOR_CHALLENGE);
  });

  it("arms a fresh code for a confirmed row and stores only its hash", async () => {
    const { store } = await mintFixture();
    await confirmHandoff(
      store,
      { challenge: VECTOR_CHALLENGE, userId: USER_ID },
      T0,
    );

    const code = await claimHandoff(store, VECTOR_VERIFIER, T0);
    expect(code).not.toBeNull();
    expect(isHex64(code as string)).toBe(true);

    const armed = store.calls[store.calls.length - 1].args[0] as {
      challenge: string;
      codeHash: string;
      codeExpiresAt: Date;
      now: Date;
    };
    expect(armed.codeHash).toBe(sha256Hex(code as string));
    expect(armed.codeExpiresAt.getTime()).toBe(
      T0.getTime() + APP_HANDOFF_CODE_TTL_MS,
    );
    expect(store.received(code as string)).toBe(false);
    expect(store.received(VECTOR_VERIFIER)).toBe(false);
  });

  it("returns nothing to a second claim with the same verifier", async () => {
    const { store } = await mintFixture();
    await confirmHandoff(
      store,
      { challenge: VECTOR_CHALLENGE, userId: USER_ID },
      T0,
    );

    await expect(
      claimHandoff(store, VECTOR_VERIFIER, T0),
    ).resolves.not.toBeNull();
    await expect(claimHandoff(store, VECTOR_VERIFIER, T0)).resolves.toBeNull();
  });

  it("returns nothing to a claim after the claim window", async () => {
    const { store } = await mintFixture();
    await confirmHandoff(
      store,
      { challenge: VECTOR_CHALLENGE, userId: USER_ID },
      T0,
    );

    await expect(
      claimHandoff(
        store,
        VECTOR_VERIFIER,
        at(T0, APP_HANDOFF_CLAIM_WINDOW_MS + 1),
      ),
    ).resolves.toBeNull();
  });

  it("refuses a malformed verifier without touching the store", async () => {
    const store = createFakeStore();

    await expect(claimHandoff(store, "nope", T0)).resolves.toBeNull();
    await expect(claimHandoff(store, null, T0)).resolves.toBeNull();
    await expect(
      claimHandoff(store, VECTOR_VERIFIER.toUpperCase(), T0),
    ).resolves.toBeNull();

    expect(store.calls).toHaveLength(0);
  });
});

describe("appHandoff consume", () => {
  async function armedFixture(now: Date = T0): Promise<{
    store: FakeStore;
    code: string;
  }> {
    const { store } = await mintFixture(now);
    await confirmHandoff(
      store,
      { challenge: VECTOR_CHALLENGE, userId: USER_ID },
      now,
    );
    const code = (await claimHandoff(store, VECTOR_VERIFIER, now)) as string;
    return { store, code };
  }

  it("returns the user id once and leaves no row behind", async () => {
    const { store, code } = await armedFixture();

    await expect(
      consumeHandoff(store, { code, verifier: VECTOR_VERIFIER }, T0),
    ).resolves.toBe(USER_ID);
    expect(store.rows).toHaveLength(0);
  });

  it("refuses the same code a second time", async () => {
    const { store, code } = await armedFixture();

    await consumeHandoff(store, { code, verifier: VECTOR_VERIFIER }, T0);
    await expect(
      consumeHandoff(store, { code, verifier: VECTOR_VERIFIER }, T0),
    ).resolves.toBeNull();
  });

  it("burns an expired code before it checks the expiry", async () => {
    const { store, code } = await armedFixture();
    store.calls.length = 0;

    await expect(
      consumeHandoff(
        store,
        { code, verifier: VECTOR_VERIFIER },
        at(T0, APP_HANDOFF_CODE_TTL_MS + 1),
      ),
    ).resolves.toBeNull();

    expect(store.names()).toEqual(["findByCodeHash", "deleteByIdAndCodeHash"]);
    expect(store.rows).toHaveLength(0);
  });

  it("burns the code when the verifier is wrong", async () => {
    const { store, code } = await armedFixture();

    await expect(
      consumeHandoff(store, { code, verifier: OTHER_VERIFIER }, T0),
    ).resolves.toBeNull();
    expect(store.rows).toHaveLength(0);
    await expect(
      consumeHandoff(store, { code, verifier: VECTOR_VERIFIER }, T0),
    ).resolves.toBeNull();
  });

  it("refuses when a concurrent exchange won the delete race", async () => {
    const { store, code } = await armedFixture();
    store.deleteByIdAndCodeHash = async () => 0;

    await expect(
      consumeHandoff(store, { code, verifier: VECTOR_VERIFIER }, T0),
    ).resolves.toBeNull();
  });

  it("refuses a malformed code or verifier without touching the store", async () => {
    const store = createFakeStore();

    await expect(
      consumeHandoff(store, { code: "nope", verifier: VECTOR_VERIFIER }, T0),
    ).resolves.toBeNull();
    await expect(
      consumeHandoff(store, { code: VECTOR_VERIFIER, verifier: "nope" }, T0),
    ).resolves.toBeNull();
    await expect(
      consumeHandoff(store, { code: null, verifier: null }, T0),
    ).resolves.toBeNull();

    expect(store.calls).toHaveLength(0);
  });
});

describe("appHandoff rate limiter", () => {
  it("allows the limit and refuses the next call", () => {
    const limiter = createRateLimiter({ limit: 3, windowMs: 60_000 });

    expect(limiter.hit("a", T0.getTime())).toBe(false);
    expect(limiter.hit("a", T0.getTime())).toBe(false);
    expect(limiter.hit("a", T0.getTime())).toBe(false);
    expect(limiter.hit("a", T0.getTime())).toBe(true);
  });

  it("counts each key on its own", () => {
    const limiter = createRateLimiter({ limit: 3, windowMs: 60_000 });

    for (let i = 0; i < 4; i += 1) limiter.hit("a", T0.getTime());
    expect(limiter.hit("b", T0.getTime())).toBe(false);
  });

  it("starts a new window once the old one has passed", () => {
    const limiter = createRateLimiter({ limit: 3, windowMs: 60_000 });

    for (let i = 0; i < 4; i += 1) limiter.hit("a", T0.getTime());
    expect(limiter.hit("a", T0.getTime() + 60_000)).toBe(false);
  });

  it("forgets everything on reset", () => {
    const limiter = createRateLimiter({ limit: 3, windowMs: 60_000 });

    for (let i = 0; i < 4; i += 1) limiter.hit("a", T0.getTime());
    limiter.reset();
    expect(limiter.hit("a", T0.getTime())).toBe(false);
  });

  it("keys only on the hop our own proxy appended", () => {
    const headers = (values: Record<string, string>) => (name: string) =>
      values[name] ?? null;

    // Caddy appends the peer, so the rightmost entry is ours and the rest is
    // whatever the caller sent. 4.4.4.4 is the real one here.
    expect(
      clientKeyFromHeaders(headers({ "x-forwarded-for": "3.3.3.3, 4.4.4.4" })),
    ).toBe("4.4.4.4");

    // A single entry behind one proxy is that proxy's view of the peer.
    expect(clientKeyFromHeaders(headers({ "x-forwarded-for": "3.3.3.3" }))).toBe(
      "3.3.3.3",
    );

    // Two trusted hops, for example Cloudflare in front of Caddy.
    expect(
      clientKeyFromHeaders(
        headers({ "x-forwarded-for": "9.9.9.9, 3.3.3.3, 4.4.4.4" }),
        2,
      ),
    ).toBe("3.3.3.3");

    expect(clientKeyFromHeaders(headers({}))).toBe("unknown");
  });

  it("ignores the headers a caller can set for itself", () => {
    const headers = (values: Record<string, string>) => (name: string) =>
      values[name] ?? null;

    // The whole point of WR-04: a caller supplying these picks its own bucket.
    // Nothing in front of the web app writes either, so neither is evidence.
    expect(
      clientKeyFromHeaders(
        headers({
          "cf-connecting-ip": "1.1.1.1",
          "x-real-ip": "2.2.2.2",
          "x-forwarded-for": "3.3.3.3",
        }),
      ),
    ).toBe("3.3.3.3");

    // With no forwarded chain at all they buy nothing either.
    expect(
      clientKeyFromHeaders(
        headers({ "cf-connecting-ip": "1.1.1.1", "x-real-ip": "2.2.2.2" }),
      ),
    ).toBe("unknown");
  });

  it("refuses to guess when the chain is shorter than the trusted depth", () => {
    const headers = (values: Record<string, string>) => (name: string) =>
      values[name] ?? null;

    // Misconfiguration or a request that bypassed the proxy. One shared bucket
    // is a visible failure; trusting hops[0] would be an invisible one.
    expect(
      clientKeyFromHeaders(headers({ "x-forwarded-for": "3.3.3.3" }), 2),
    ).toBe("unknown");

    // A caller cannot shorten its way out of the limiter by padding either.
    expect(
      clientKeyFromHeaders(headers({ "x-forwarded-for": " , , " }), 1),
    ).toBe("unknown");
  });
});

describe("appHandoff logging", () => {
  it("writes nothing to the console on any path, success or refusal", async () => {
    const spies = [
      vi.spyOn(console, "log").mockImplementation(() => {}),
      vi.spyOn(console, "error").mockImplementation(() => {}),
      vi.spyOn(console, "warn").mockImplementation(() => {}),
      vi.spyOn(console, "info").mockImplementation(() => {}),
    ];

    try {
      // The refusal paths, on their own row.
      const burned = createFakeStore();
      const burnedCode = await mintLinkCode(
        burned,
        { challenge: VECTOR_CHALLENGE, userId: USER_ID, provider: "google" },
        T0,
      );
      await claimHandoff(burned, VECTOR_VERIFIER, T0);
      await consumeHandoff(
        burned,
        { code: burnedCode, verifier: OTHER_VERIFIER },
        T0,
      );
      await consumeHandoff(
        burned,
        { code: burnedCode, verifier: VECTOR_VERIFIER },
        T0,
      );
      await consumeHandoff(burned, { code: "nope", verifier: "nope" }, T0);

      // The full fallback path, end to end, on a second row.
      const store = createFakeStore();
      const linkCode = await mintLinkCode(
        store,
        { challenge: VECTOR_CHALLENGE, userId: USER_ID, provider: "google" },
        T0,
      );
      await confirmHandoff(
        store,
        { challenge: VECTOR_CHALLENGE, userId: USER_ID },
        T0,
      );
      const claimed = (await claimHandoff(
        store,
        VECTOR_VERIFIER,
        T0,
      )) as string;
      await consumeHandoff(
        store,
        { code: claimed, verifier: VECTOR_VERIFIER },
        T0,
      );
      await consumeHandoff(
        store,
        { code: claimed, verifier: VECTOR_VERIFIER },
        T0,
      );

      const args = spies.flatMap((spy) =>
        spy.mock.calls.flat().map((value) => String(value)),
      );
      for (const secret of [
        burnedCode,
        linkCode,
        claimed,
        VECTOR_VERIFIER,
        OTHER_VERIFIER,
      ]) {
        expect(secret).toBeTruthy();
        expect(args.some((value) => value.includes(secret))).toBe(false);
      }
      expect(args).toHaveLength(0);
    } finally {
      for (const spy of spies) spy.mockRestore();
    }
  });
});

describe("appHandoff pairing code", () => {
  // Pinned against Handoff.pairingCodeFor in the Android app. HandoffTest
  // asserts these same three values, so a change to the domain separator or
  // the length on either side fails on both.
  const vectorVerifier = "0123456789abcdef".repeat(4);
  const vectorChallenge =
    "a8ae6e6ee929abea3afcfc5258c8ccd6f85273e0d4626d26c7279f3250f77c8e";

  it("matches the cross language vector", () => {
    expect(sha256Hex(vectorVerifier)).toBe(vectorChallenge);
    expect(pairingCodeFor(vectorChallenge)).toBe("8D02");
    expect(APP_HANDOFF_PAIRING_CODE_LENGTH).toBe(4);
    expect(APP_HANDOFF_PAIRING_FIELD).toBe("pairing");
  });

  it("is uppercase hex and not a slice of the challenge", () => {
    const challenge = sha256Hex(randomHex32());
    const code = pairingCodeFor(challenge);
    expect(code).toHaveLength(APP_HANDOFF_PAIRING_CODE_LENGTH);
    expect(code).toMatch(/^[0-9A-F]{4}$/);
    // Domain separated, so showing the code reveals nothing about the challenge.
    expect(challenge.startsWith(code.toLowerCase())).toBe(false);
  });

  it("tracks the challenge, which is the whole mechanism", () => {
    // Not a uniqueness claim: four hex characters cannot carry one. What this
    // pins is that two different challenges usually disagree, so the code the
    // victim's app shows and the code a lured page expects are not the same.
    const codes = new Set(
      Array.from({ length: 64 }, () => pairingCodeFor(sha256Hex(randomHex32()))),
    );
    expect(codes.size).toBeGreaterThan(1);
  });

  it("forgives case and surrounding space, because people type what they read", () => {
    const challenge = sha256Hex(randomHex32());
    const code = pairingCodeFor(challenge);
    expect(pairingCodeMatches(challenge, code)).toBe(true);
    expect(pairingCodeMatches(challenge, code.toLowerCase())).toBe(true);
    expect(pairingCodeMatches(challenge, `  ${code}  `)).toBe(true);
    expect(pairingCodeMatches(challenge, `\t${code.toLowerCase()}\n`)).toBe(true);
  });

  it("refuses everything else a form can hand it", () => {
    const challenge = sha256Hex(randomHex32());
    const code = pairingCodeFor(challenge);

    expect(pairingCodeMatches(challenge, undefined)).toBe(false);
    expect(pairingCodeMatches(challenge, null)).toBe(false);
    expect(pairingCodeMatches(challenge, "")).toBe(false);
    expect(pairingCodeMatches(challenge, 8_002)).toBe(false);
    expect(pairingCodeMatches(challenge, [code])).toBe(false);
    expect(pairingCodeMatches(challenge, { code })).toBe(false);

    // Length is checked before the comparison, so neither padding nor
    // truncation can pass.
    expect(pairingCodeMatches(challenge, code.slice(0, 3))).toBe(false);
    expect(pairingCodeMatches(challenge, `${code}0`)).toBe(false);

    // A code for a different challenge, which is the lure (CR-01).
    const other = sha256Hex(randomHex32());
    if (pairingCodeFor(other) !== code) {
      expect(pairingCodeMatches(challenge, pairingCodeFor(other))).toBe(false);
    }
  });
});
