/**
 * The Drizzle half of the app handoff store.
 *
 * Every algorithm lives in @rentular/shared/appHandoff behind the
 * AppHandoffStore interface; this file is the only place that turns those calls
 * into SQL. It is deliberately thin: one statement per method, no branching, no
 * read-then-write anywhere.
 *
 * Two rules the interface depends on, and which are the whole single-use and
 * single-claim story (D-11, D-31):
 *
 *  - releaseForClaim and armCode each carry an explicit code_hash guard in the
 *    WHERE clause, so the affected-row count is decided by what matched rather
 *    than by MySQL's changed-rows semantics. Without those guards a second
 *    confirmation or a second claim would report 0 only because the new values
 *    happen to equal the old ones, which is one connection flag
 *    (CLIENT_FOUND_ROWS) away from being wrong.
 *  - Every comparison against the clock uses the Date the caller passed in and
 *    never the database server's own clock, so the tests and the routes share
 *    one notion of time.
 *
 * Only SHA-256 digests, user ids and timestamps cross this boundary. A code and
 * a verifier never reach it, so no database error object raised here can carry
 * one.
 */
import { and, eq, gt, isNotNull, isNull, lt } from "drizzle-orm";
import { appHandoffCodes, getDb } from "@rentular/db";
import {
  affectedRowsOf,
  type AppHandoffRow,
  type AppHandoffStore,
} from "@rentular/shared/appHandoff";

export const appHandoffStore: AppHandoffStore = {
  async deleteByChallenge(challenge: string): Promise<void> {
    await getDb()
      .delete(appHandoffCodes)
      .where(eq(appHandoffCodes.challenge, challenge));
  },

  /**
   * challenge carries a UNIQUE key and the delete above is a separate
   * statement, so two starts racing on the same challenge can make this insert
   * fail with a duplicate key. That rejection is left to propagate on purpose:
   * mintLinkCode then rejects, no code is produced, and the route answers the
   * request as a failed start. It must never become a code no row backs.
   */
  async insertMinted(row: {
    id: string;
    challenge: string;
    codeHash: string;
    codeExpiresAt: Date;
    userId: string;
    provider: string;
    claimExpiresAt: Date;
  }): Promise<void> {
    await getDb().insert(appHandoffCodes).values({
      id: row.id,
      challenge: row.challenge,
      codeHash: row.codeHash,
      codeExpiresAt: row.codeExpiresAt,
      userId: row.userId,
      provider: row.provider,
      claimExpiresAt: row.claimExpiresAt,
    });
  },

  /**
   * The fallback confirmation. Clearing the hash kills the code that went out
   * through the App Link and makes the row claimable. The user id in the WHERE
   * clause is what keeps a confirmation from ever releasing somebody else's
   * handoff.
   */
  async releaseForClaim(input: {
    challenge: string;
    userId: string;
    now: Date;
  }): Promise<number> {
    const result = await getDb()
      .update(appHandoffCodes)
      .set({ codeHash: null, codeExpiresAt: null })
      .where(
        and(
          eq(appHandoffCodes.challenge, input.challenge),
          eq(appHandoffCodes.userId, input.userId),
          isNotNull(appHandoffCodes.codeHash),
          gt(appHandoffCodes.claimExpiresAt, input.now),
        ),
      );

    return affectedRowsOf(result);
  },

  async sweep(before: Date): Promise<void> {
    await getDb()
      .delete(appHandoffCodes)
      .where(lt(appHandoffCodes.claimExpiresAt, before));
  },

  /**
   * The single-claim gate. A row that was minted and never confirmed still
   * holds a code hash, so the IS NULL guard makes this match nothing until a
   * confirmation has run: that one invariant is the defence against the lure of
   * D-31, and the database, not this process, decides a race between two polls.
   */
  async armCode(input: {
    challenge: string;
    codeHash: string;
    codeExpiresAt: Date;
    now: Date;
  }): Promise<number> {
    const result = await getDb()
      .update(appHandoffCodes)
      .set({ codeHash: input.codeHash, codeExpiresAt: input.codeExpiresAt })
      .where(
        and(
          eq(appHandoffCodes.challenge, input.challenge),
          isNull(appHandoffCodes.codeHash),
          gt(appHandoffCodes.claimExpiresAt, input.now),
        ),
      );

    return affectedRowsOf(result);
  },

  async findByCodeHash(codeHash: string): Promise<AppHandoffRow | null> {
    const rows = await getDb()
      .select({
        id: appHandoffCodes.id,
        userId: appHandoffCodes.userId,
        challenge: appHandoffCodes.challenge,
        codeExpiresAt: appHandoffCodes.codeExpiresAt,
      })
      .from(appHandoffCodes)
      .where(eq(appHandoffCodes.codeHash, codeHash))
      .limit(1);

    return rows[0] ?? null;
  },

  /** The single-use gate: one DELETE, and the caller requires a count of 1. */
  async deleteByIdAndCodeHash(id: string, codeHash: string): Promise<number> {
    const result = await getDb()
      .delete(appHandoffCodes)
      .where(
        and(eq(appHandoffCodes.id, id), eq(appHandoffCodes.codeHash, codeHash)),
      );

    return affectedRowsOf(result);
  },
};
