/**
 * Guard for the hand-written production DDL in
 * packages/db/sql/holosign-signing.sql.
 *
 * The live MariaDB only ever receives this file, applied by the operator, while
 * the application code only ever sees the Drizzle tables. Nothing else holds
 * the two together, so this test does:
 *  - parity on column names, in both directions and per table, so a column of
 *    one table cannot satisfy another,
 *  - the blob columns being LONGBLOB on both sides, which no other test in this
 *    repo checks because `longblob` is the only customType here,
 *  - the enum lists matching value for value and in order, because MariaDB
 *    stores ENUM values as ordinal indexes and reading a reordered list back
 *    labels rows as the wrong kind,
 *  - `lease_documents.open_slot` carrying its unique key, because that index is
 *    the only thing that refuses a second open document of one kind on one
 *    lease when two submits race,
 *  - additive, idempotent, no foreign key and no implicit ON UPDATE, because
 *    the file is applied by hand on a shared production box.
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { getTableConfig } from "drizzle-orm/mysql-core";
import {
  holosignConnections,
  holosignAccountRequests,
  leaseDocuments,
  webhookEvents,
} from "@rentular/db";

const here = dirname(fileURLToPath(import.meta.url));
// apps/api/src/__tests__ -> repo root
const ddlPath = resolve(here, "../../../../packages/db/sql/holosign-signing.sql");

const raw = readFileSync(ddlPath, "utf8");
/** The file without its comment lines, so prose cannot satisfy these checks. */
const sql = raw
  .split("\n")
  .filter((line) => !line.trim().startsWith("--"))
  .join("\n");

const tables = {
  holosign_connections: getTableConfig(holosignConnections),
  holosign_account_requests: getTableConfig(holosignAccountRequests),
  lease_documents: getTableConfig(leaseDocuments),
} as const;

type TableName = keyof typeof tables;
const tableNames = Object.keys(tables) as TableName[];

/** The text between the parentheses of one CREATE TABLE statement. */
function createTableBody(table: TableName): string {
  const header = `CREATE TABLE IF NOT EXISTS ${table}`;
  const headerAt = sql.indexOf(header);
  if (headerAt < 0) {
    throw new Error(`no CREATE TABLE IF NOT EXISTS ${table} in the DDL`);
  }
  const open = sql.indexOf("(", headerAt);
  if (open < 0) throw new Error(`no opening parenthesis after ${table}`);
  let depth = 0;
  for (let i = open; i < sql.length; i++) {
    if (sql[i] === "(") depth++;
    if (sql[i] === ")") {
      depth--;
      if (depth === 0) return sql.slice(open + 1, i);
    }
  }
  throw new Error(`unbalanced parentheses in the CREATE TABLE for ${table}`);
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

/** Top level entries of one CREATE TABLE body, one per line. */
function bodyEntries(table: TableName): string[] {
  return createTableBody(table)
    .split("\n")
    .map((line) => line.trim().replace(/,$/, ""))
    .filter((line) => line.length > 0 && !line.startsWith("("));
}

/** The column definitions of one table, keyed by the column name they declare. */
function ddlColumns(table: TableName): Map<string, string> {
  const columns = new Map<string, string>();
  for (const entry of bodyEntries(table)) {
    const first = entry.split(/\s+/)[0].toUpperCase();
    if (NON_COLUMN_KEYWORDS.includes(first)) continue;
    columns.set(entry.split(/\s+/)[0], entry);
  }
  return columns;
}

/** The named KEY and UNIQUE KEY entries of one table. */
function ddlIndexes(table: TableName): { name: string; unique: boolean }[] {
  return bodyEntries(table)
    .filter((entry) => /^(UNIQUE\s+)?KEY\b/i.test(entry))
    .map((entry) => {
      const match = /^(UNIQUE\s+)?KEY\s+([A-Za-z0-9_]+)/i.exec(entry);
      if (!match) throw new Error(`cannot read the index name from "${entry}"`);
      return { name: match[2], unique: Boolean(match[1]) };
    });
}

/**
 * The indexes the Drizzle table declares: its named indexes plus the unique
 * constraints that sit on single columns, which drizzle keeps on the column
 * rather than in `uniqueConstraints`.
 */
function drizzleIndexes(table: TableName): { name: string; unique: boolean }[] {
  const config = tables[table];
  const named = config.indexes.map((entry) => ({
    name: entry.config.name,
    unique: entry.config.unique === true,
  }));
  const columnUniques = config.columns
    .filter((column) => column.isUnique)
    .map((column) => ({ name: column.uniqueName as string, unique: true }));
  return [...named, ...columnUniques];
}

/** The quoted values of an ENUM(...) list, in file order. */
function enumValues(definition: string): string[] {
  const match = /\bENUM\s*\(([^)]*)\)/i.exec(definition);
  if (!match) throw new Error(`no ENUM(...) in "${definition}"`);
  return match[1]
    .split(",")
    .map((value) => value.trim().replace(/^'(.*)'$/, "$1"))
    .filter((value) => value.length > 0);
}

describe("packages/db/sql/holosign-signing.sql", () => {
  it("creates exactly the three tables, each guarded by IF NOT EXISTS", () => {
    const creates = sql.match(/CREATE\s+TABLE\s+IF\s+NOT\s+EXISTS\s+(\w+)/gi) ?? [];
    expect(creates).toHaveLength(3);
    for (const table of tableNames) {
      expect(sql).toMatch(
        new RegExp(`CREATE\\s+TABLE\\s+IF\\s+NOT\\s+EXISTS\\s+${table}\\b`, "i"),
      );
    }
  });

  for (const table of tableNames) {
    it(`declares exactly the columns the Drizzle ${table} table has`, () => {
      const drizzleNames = tables[table].columns.map((column) => column.name);
      const columns = ddlColumns(table);
      expect(columns.size).toBe(drizzleNames.length);
      // Both directions: every Drizzle column is in the DDL and nothing else is.
      for (const name of drizzleNames) {
        expect(columns.has(name), `${table}.${name} missing from the DDL`).toBe(true);
      }
      expect([...columns.keys()].sort()).toEqual([...drizzleNames].sort());
    });

    it(`carries the same named indexes on ${table}, with the same ones unique`, () => {
      const expected = drizzleIndexes(table);
      const actual = ddlIndexes(table);
      expect(actual.length).toBe(expected.length);
      for (const index of expected) {
        expect(actual, `${index.name} missing from the ${table} body`).toContainEqual(
          index,
        );
      }
    });

    it(`restates every ${table} enum in the Drizzle order`, () => {
      const columns = ddlColumns(table);
      const enums = tables[table].columns.filter(
        (column) => Array.isArray((column as { enumValues?: unknown }).enumValues),
      );
      expect(enums.length).toBeGreaterThan(0);
      for (const column of enums) {
        const definition = columns.get(column.name);
        expect(definition, `${table}.${column.name} missing`).toBeDefined();
        expect(enumValues(definition as string)).toEqual([
          ...((column as { enumValues: string[] }).enumValues),
        ]);
      }
    });

    it(`gives the first TIMESTAMP column of ${table} an explicit DEFAULT CURRENT_TIMESTAMP`, () => {
      const timestamps = [...ddlColumns(table).values()].filter((definition) =>
        /\bTIMESTAMP\b/i.test(definition),
      );
      expect(timestamps.length).toBeGreaterThan(0);
      for (const definition of timestamps) {
        expect(definition).toMatch(/\bDEFAULT\s+CURRENT_TIMESTAMP\b/i);
      }
    });
  }

  it("stores both PDF payloads as LONGBLOB on both sides", () => {
    const columns = ddlColumns("lease_documents");
    for (const name of ["source_pdf", "completed_pdf"]) {
      expect(columns.get(name)).toMatch(/\bLONGBLOB\b/i);
      expect(columns.get(name)).not.toMatch(/\bNOT\s+NULL\b/i);
    }
    for (const name of ["sourcePdf", "completedPdf"] as const) {
      expect(leaseDocuments[name].getSQLType().toLowerCase()).toBe("longblob");
    }
  });

  it("stores every digest column in char(64) on both sides", () => {
    const digests = tables.lease_documents.columns.filter(
      (column) => column.getSQLType().toLowerCase() === "char(64)",
    );
    // The PDF hashes: the bytes sent and the bytes that came back.
    expect(digests.map((column) => column.name).sort()).toEqual([
      "completed_pdf_sha256",
      "source_pdf_sha256",
    ]);
    const columns = ddlColumns("lease_documents");
    for (const column of digests) {
      expect(columns.get(column.name)).toMatch(/\bCHAR\s*\(\s*64\s*\)/i);
      expect(columns.get(column.name)).not.toMatch(/\bNOT\s+NULL\b/i);
    }
  });

  it("carries open_slot as a nullable varchar(80) under lease_documents_open_slot_uq", () => {
    const definition = ddlColumns("lease_documents").get("open_slot");
    expect(definition).toBeDefined();
    expect(definition).toMatch(/\bVARCHAR\s*\(\s*80\s*\)/i);
    expect(definition).not.toMatch(/\bNOT\s+NULL\b/i);
    expect(leaseDocuments.openSlot.getSQLType().toLowerCase()).toBe("varchar(80)");
    expect(leaseDocuments.openSlot.notNull).toBe(false);
    expect(leaseDocuments.openSlot.uniqueName).toBe("lease_documents_open_slot_uq");
    expect(ddlIndexes("lease_documents")).toContainEqual({
      name: "lease_documents_open_slot_uq",
      unique: true,
    });
  });

  it("carries page_count and send_requested_at as nullable columns on both sides", () => {
    const columns = ddlColumns("lease_documents");
    const pageCount = columns.get("page_count");
    expect(pageCount).toMatch(/\bINT\b/i);
    expect(pageCount).not.toMatch(/\bNOT\s+NULL\b/i);
    expect(leaseDocuments.pageCount.getSQLType().toLowerCase()).toBe("int");
    expect(leaseDocuments.pageCount.notNull).toBe(false);

    const sendRequestedAt = columns.get("send_requested_at");
    expect(sendRequestedAt).toMatch(/\bDATETIME\b/i);
    expect(sendRequestedAt).not.toMatch(/\bNOT\s+NULL\b/i);
    expect(leaseDocuments.sendRequestedAt.getSQLType().toLowerCase()).toBe("datetime");
    expect(leaseDocuments.sendRequestedAt.notNull).toBe(false);
  });

  it("restates the webhook_events status enum exactly as the Drizzle schema has it", () => {
    const match = /MODIFY\s+COLUMN\s+status\s+ENUM\s*\(([^)]*)\)/i.exec(sql);
    expect(match, "no MODIFY COLUMN status ENUM(...) in the DDL").not.toBeNull();
    const ddlValues = (match as RegExpExecArray)[1]
      .split(",")
      .map((value) => value.trim().replace(/^'(.*)'$/, "$1"))
      .filter((value) => value.length > 0);
    expect(ddlValues).toEqual([...webhookEvents.status.enumValues]);
  });

  it("appends rejected last and nowhere else, and keeps the column's nullability", () => {
    const values = [...webhookEvents.status.enumValues];
    expect(values[values.length - 1]).toBe("rejected");
    expect(values.filter((value) => value === "rejected")).toHaveLength(1);
    expect(sql.match(/'rejected'/g) ?? []).toHaveLength(1);

    const statement = /ALTER\s+TABLE\s+webhook_events[\s\S]*?;/i.exec(sql);
    expect(statement, "no ALTER TABLE webhook_events statement").not.toBeNull();
    // webhookEvents.ts declares .default("pending").notNull(), so the
    // restatement has to carry both or the MODIFY would silently drop them.
    expect(webhookEvents.status.notNull).toBe(true);
    expect((statement as RegExpExecArray)[0]).toMatch(/\bNOT\s+NULL\b/i);
    expect((statement as RegExpExecArray)[0]).toMatch(/\bDEFAULT\s+'pending'/i);
  });

  it("is additive only: no DROP, TRUNCATE, DELETE or RENAME", () => {
    expect(sql).not.toMatch(/\bDROP\b/i);
    expect(sql).not.toMatch(/\bTRUNCATE\b/i);
    expect(sql).not.toMatch(/\bDELETE\b/i);
    expect(sql).not.toMatch(/\bRENAME\b/i);
  });

  it("has one ALTER and it only modifies the webhook_events status column", () => {
    const alters = sql.match(/ALTER\s+TABLE\s+\w+/gi) ?? [];
    expect(alters).toHaveLength(1);
    expect(alters[0]).toMatch(/ALTER\s+TABLE\s+webhook_events/i);
    const modifies = sql.match(/MODIFY\s+COLUMN\s+\w+/gi) ?? [];
    expect(modifies).toHaveLength(1);
    expect(modifies[0]).toMatch(/MODIFY\s+COLUMN\s+status/i);
  });

  it("carries no foreign key and no ON UPDATE", () => {
    expect(sql).not.toMatch(/FOREIGN\s+KEY/i);
    expect(sql).not.toMatch(/ON\s+UPDATE/i);
  });

  it("tells the operator about the backup, idempotence, the packet size and the queue", () => {
    expect(raw).toMatch(/mysqldump/);
    expect(raw).toMatch(/Idempotent/);
    expect(raw).toMatch(/max_allowed_packet/);
    expect(raw).toMatch(/16777216/);
    for (const file of [
      "sepa-collection.sql",
      "phase-12-billing.sql",
      "app-handoff-codes.sql",
    ]) {
      expect(raw, `${file} not named in the header`).toContain(file);
    }
  });
});
