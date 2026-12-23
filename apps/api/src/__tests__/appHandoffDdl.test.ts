/**
 * Guard for the hand-written production DDL in
 * packages/db/sql/app-handoff-codes.sql.
 *
 * The live MariaDB only ever receives this file, applied by the operator, while
 * the application code only ever sees the Drizzle table. Nothing else holds the
 * two together, so this test does:
 *  - parity on column names, widths and index names, because a drift makes the
 *    e2e database and production disagree about the same table,
 *  - the absence of an implicit ON UPDATE CURRENT_TIMESTAMP on the first
 *    TIMESTAMP column, which would quietly extend the claim window on every
 *    UPDATE the confirm and claim steps run,
 *  - additive and idempotent only, because the file is applied by hand on a
 *    shared production box.
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getTableConfig } from "drizzle-orm/mysql-core";
import { appHandoffCodes } from "@rentular/db";

const here = dirname(fileURLToPath(import.meta.url));
// apps/api/src/__tests__ -> repo root
const ddlPath = resolve(here, "../../../../packages/db/sql/app-handoff-codes.sql");

const raw = readFileSync(ddlPath, "utf8");
/** The file without its comment lines, so prose cannot satisfy these checks. */
const sql = raw
  .split("\n")
  .filter((line) => !line.trim().startsWith("--"))
  .join("\n");

const tableConfig = getTableConfig(appHandoffCodes);

/** The text between the parentheses of the CREATE TABLE statement. */
function createTableBody(): string {
  const header = "CREATE TABLE IF NOT EXISTS app_handoff_codes";
  const headerAt = sql.indexOf(header);
  if (headerAt < 0) {
    throw new Error("no CREATE TABLE IF NOT EXISTS app_handoff_codes in the DDL");
  }
  const open = sql.indexOf("(", headerAt);
  if (open < 0) throw new Error("no opening parenthesis after the table name");
  let depth = 0;
  for (let i = open; i < sql.length; i++) {
    if (sql[i] === "(") depth++;
    if (sql[i] === ")") {
      depth--;
      if (depth === 0) return sql.slice(open + 1, i);
    }
  }
  throw new Error("unbalanced parentheses in the CREATE TABLE statement");
}

const NON_COLUMN_KEYWORDS = [
  "PRIMARY",
  "UNIQUE",
  "KEY",
  "INDEX",
  "CONSTRAINT",
  "FOREIGN",
  "CHECK",
  "FULLTEXT",
];

/** Top level entries of the CREATE TABLE body, one per line. */
function bodyEntries(): string[] {
  return createTableBody()
    .split("\n")
    .map((line) => line.trim().replace(/,$/, ""))
    .filter((line) => line.length > 0 && !line.startsWith("("));
}

/** The column definitions only, keyed by the column name they declare. */
function ddlColumns(): Map<string, string> {
  const columns = new Map<string, string>();
  for (const entry of bodyEntries()) {
    const first = entry.split(/\s+/)[0].toUpperCase();
    if (NON_COLUMN_KEYWORDS.includes(first)) continue;
    columns.set(entry.split(/\s+/)[0], entry);
  }
  return columns;
}

describe("packages/db/sql/app-handoff-codes.sql", () => {
  it("declares exactly the eight columns the Drizzle table has", () => {
    const drizzleNames = tableConfig.columns.map((column) => column.name);
    expect([...drizzleNames].sort()).toEqual(
      [
        "challenge",
        "claim_expires_at",
        "code_expires_at",
        "code_hash",
        "created_at",
        "id",
        "provider",
        "user_id",
      ].sort(),
    );

    const columns = ddlColumns();
    expect(columns.size).toBe(8);
    for (const name of drizzleNames) {
      expect(columns.has(name)).toBe(true);
    }
    expect([...columns.keys()].sort()).toEqual([...drizzleNames].sort());
  });

  it("stores both digests in char(64)", () => {
    const columns = ddlColumns();
    for (const name of ["challenge", "code_hash"]) {
      expect(columns.get(name)).toMatch(/\bCHAR\s*\(\s*64\s*\)/i);
    }
    for (const name of ["challenge", "codeHash"] as const) {
      const column = appHandoffCodes[name];
      expect(column.getSQLType().toLowerCase()).toBe("char(64)");
    }
  });

  it("carries the same three indexes as the Drizzle table, with the same two unique", () => {
    const expected = [
      { name: "app_handoff_codes_challenge_unique", unique: true },
      { name: "app_handoff_codes_hash_unique", unique: true },
      { name: "app_handoff_codes_claim_expires_idx", unique: false },
    ];

    const drizzleIndexes = tableConfig.indexes.map((entry) => ({
      name: entry.config.name,
      unique: entry.config.unique === true,
    }));
    expect(drizzleIndexes.length).toBe(3);

    for (const index of expected) {
      expect(drizzleIndexes).toContainEqual(index);

      const entry = bodyEntries().find((line) =>
        new RegExp(`\\b${index.name}\\b`).test(line),
      );
      expect(entry, `${index.name} missing from the CREATE TABLE body`).toBeDefined();
      expect(/^UNIQUE\s+KEY\b/i.test(entry as string)).toBe(index.unique);
      expect(/^(UNIQUE\s+)?KEY\b/i.test(entry as string)).toBe(true);
    }
  });

  it("is additive only: no DROP, TRUNCATE, DELETE, RENAME or ALTER", () => {
    expect(sql).not.toMatch(/\bDROP\b/i);
    expect(sql).not.toMatch(/\bTRUNCATE\b/i);
    expect(sql).not.toMatch(/\bDELETE\b/i);
    expect(sql).not.toMatch(/\bRENAME\b/i);
    expect(sql).not.toMatch(/\bALTER\b/i);
  });

  it("is idempotent and carries no ON UPDATE, no foreign key and no enum", () => {
    expect(sql).toMatch(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+app_handoff_codes/i);
    expect(sql).not.toMatch(/ON\s+UPDATE/i);
    expect(sql).not.toMatch(/FOREIGN\s+KEY/i);
    expect(sql).not.toMatch(/\bENUM\b/i);
  });

  it("gives claim_expires_at an explicit DEFAULT CURRENT_TIMESTAMP", () => {
    const definition = ddlColumns().get("claim_expires_at");
    expect(definition).toBeDefined();
    expect(definition).toMatch(/\bDEFAULT\s+CURRENT_TIMESTAMP\b/i);
    expect(definition).toMatch(/\bTIMESTAMP\b/i);
  });

  it("tells the operator to take a backup and that the file is idempotent", () => {
    expect(raw).toMatch(/mysqldump/);
    expect(raw).toMatch(/Idempotent/);
  });
});
