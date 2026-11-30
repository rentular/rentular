/**
 * Guard for the hand-written production DDL of phase 11.1, in
 * packages/db/sql/payment-follow-up-templates.sql, sepa-collection.sql and
 * payments-gc-unique-index.sql.
 *
 * These files are pasted into the live `rentular` MariaDB by hand, so three
 * things have to hold and none of them is visible from the Drizzle schema
 * alone:
 *  - they stay additive and idempotent: no DROP, no MODIFY COLUMN, no enum
 *    restatement, no RENAME, no CREATE TABLE, and every ADD COLUMN guarded
 *    with IF NOT EXISTS;
 *  - every column they add is spelled exactly the way the Drizzle schema
 *    spells it, otherwise the app reads a column the database does not have;
 *  - the unique index keeps its own file with the zero-duplicates query first
 *    in the header, because applying it while duplicates exist fails the
 *    ALTER and leaves the operator mid-rollout.
 *
 * Comment lines are stripped before the structural checks so prose in a
 * header cannot satisfy an assertion.
 */

import { describe, it, expect } from "vitest";
import { readFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const here = dirname(fileURLToPath(import.meta.url));
// apps/api/src/__tests__ -> repo root
const sqlDir = resolve(here, "../../../../packages/db/sql");

function readDdl(name: string): { raw: string; sql: string } {
  const raw = readFileSync(resolve(sqlDir, name), "utf8");
  const sql = raw
    .split("\n")
    .filter((line) => !line.trim().startsWith("--"))
    .join("\n");
  return { raw, sql };
}

function readSchema(name: string): string {
  return readFileSync(resolve(sqlDir, "../src/schema", name), "utf8");
}

const templates = readDdl("payment-follow-up-templates.sql");
const sepa = readDdl("sepa-collection.sql");
const gcIndex = readDdl("payments-gc-unique-index.sql");

const allFiles = [
  ["payment-follow-up-templates.sql", templates],
  ["sepa-collection.sql", sepa],
  ["payments-gc-unique-index.sql", gcIndex],
] as const;

/** Statements left after the comment lines are stripped. */
function statements(sql: string): string[] {
  return sql
    .split(";")
    .map((s) => s.trim())
    .filter((s) => s.length > 0);
}

/** Column names added by an ADD COLUMN IF NOT EXISTS clause. */
function addedColumns(sql: string): string[] {
  return [...sql.matchAll(/ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+(\w+)/gi)].map((m) => m[1]);
}

describe("phase 11.1 hand-written DDL", () => {
  for (const [name, file] of allFiles) {
    describe(name, () => {
      it("contains only ALTER TABLE statements", () => {
        const found = statements(file.sql);
        expect(found.length).toBeGreaterThan(0);
        for (const statement of found) {
          expect(statement).toMatch(/^ALTER\s+TABLE\b/i);
        }
      });

      it("is additive: no DROP, MODIFY, ENUM, RENAME, CREATE TABLE, DELETE or TRUNCATE", () => {
        expect(file.sql).not.toMatch(/\bDROP\b/i);
        expect(file.sql).not.toMatch(/\bMODIFY\b/i);
        expect(file.sql).not.toMatch(/\bENUM\b/i);
        expect(file.sql).not.toMatch(/\bRENAME\b/i);
        expect(file.sql).not.toMatch(/\bCREATE\s+TABLE\b/i);
        expect(file.sql).not.toMatch(/\bDELETE\b/i);
        expect(file.sql).not.toMatch(/\bTRUNCATE\b/i);
      });

      it("tells the operator it is idempotent and why it is hand-written", () => {
        expect(file.raw).toContain("Idempotent: safe to run more than once.");
        expect(file.raw).toContain("Hand-written on purpose");
        expect(file.raw).toContain("mysqldump rentular");
      });

      it("uses plain hyphens only, no em-dash or en-dash", () => {
        expect(file.raw).not.toMatch(/[–—]/);
      });

      it("guards every column add with IF NOT EXISTS", () => {
        const adds = file.sql.match(/ADD\s+COLUMN/gi) ?? [];
        const guarded = file.sql.match(/ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS/gi) ?? [];
        expect(guarded.length).toBe(adds.length);
      });
    });
  }

  describe("payment-follow-up-templates.sql", () => {
    it("adds the two JSON template columns to payment_follow_up_settings and nothing else", () => {
      expect(statements(templates.sql)).toHaveLength(1);
      expect(templates.sql).toMatch(/ALTER\s+TABLE\s+payment_follow_up_settings/i);
      expect(templates.sql).toMatch(
        /ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+email_templates\s+JSON\s+NULL/i,
      );
      expect(templates.sql).toMatch(
        /ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+sms_templates\s+JSON\s+NULL/i,
      );
      expect(addedColumns(templates.sql)).toEqual(["email_templates", "sms_templates"]);
    });

    it("documents the fallback, the reset and the surviving flat columns", () => {
      expect(templates.raw).toMatch(/SHOW\s+COLUMNS\s+FROM\s+payment_follow_up_settings/i);
      expect(templates.raw).toMatch(/no override/i);
      expect(templates.raw).toMatch(/no enum is touched/i);
    });
  });

  describe("sepa-collection.sql", () => {
    it("adds the lead-days column to leases", () => {
      expect(sepa.sql).toMatch(/ALTER\s+TABLE\s+leases/i);
      expect(sepa.sql).toMatch(
        /ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+sepa_lead_days\s+INT\s+NOT\s+NULL\s+DEFAULT\s+5/i,
      );
    });

    it("adds the three collection stamps to payments", () => {
      expect(sepa.sql).toMatch(/ALTER\s+TABLE\s+payments/i);
      expect(sepa.sql).toMatch(
        /ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+sepa_auto_retried_at\s+TIMESTAMP\s+NULL/i,
      );
      expect(sepa.sql).toMatch(
        /ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+landlord_mandate_notified_at\s+TIMESTAMP\s+NULL/i,
      );
      expect(sepa.sql).toMatch(
        /ADD\s+COLUMN\s+IF\s+NOT\s+EXISTS\s+sepa_attempt\s+INT\s+NOT\s+NULL\s+DEFAULT\s+0/i,
      );
    });

    it("adds exactly those four columns, in two statements", () => {
      expect(statements(sepa.sql)).toHaveLength(2);
      expect(addedColumns(sepa.sql).sort()).toEqual([
        "landlord_mandate_notified_at",
        "sepa_attempt",
        "sepa_auto_retried_at",
        "sepa_lead_days",
      ]);
    });

    it("documents the charge-date clamp, the one retry and the one notice", () => {
      expect(sepa.raw).toMatch(/next_possible_charge_date/);
      expect(sepa.raw).toMatch(/SHOW\s+COLUMNS\s+FROM\s+leases\s+LIKE\s+'sepa_lead_days'/i);
      expect(sepa.raw).toMatch(/SHOW\s+COLUMNS\s+FROM\s+payments\s+LIKE\s+'%notified_at'/i);
      expect(sepa.raw).toMatch(/no enum is touched/i);
    });
  });

  describe("payments-gc-unique-index.sql", () => {
    it("adds the unique index and nothing else", () => {
      expect(statements(gcIndex.sql)).toHaveLength(1);
      expect(gcIndex.sql).toMatch(
        /ALTER\s+TABLE\s+payments\s+ADD\s+UNIQUE\s+INDEX\s+IF\s+NOT\s+EXISTS\s+payments_gc_payment_id_uniq\s*\(gocardless_payment_id\)/i,
      );
      expect(gcIndex.sql).not.toMatch(/\bCOLUMN\b/i);
    });

    it("puts the zero-duplicates precondition first in the header", () => {
      expect(gcIndex.raw).toContain("Run this FIRST");
      expect(gcIndex.raw).toMatch(/mergeCollectDuplicates\.ts/);
      const precondition = gcIndex.raw.indexOf("Run this FIRST");
      const query = gcIndex.raw.indexOf("HAVING c > 1");
      const body = gcIndex.raw.indexOf("ADD UNIQUE INDEX");
      expect(precondition).toBeGreaterThanOrEqual(0);
      expect(query).toBeGreaterThan(precondition);
      expect(body).toBeGreaterThan(query);
    });

    it("explains the NULL behaviour and the IF NOT EXISTS fallback", () => {
      expect(gcIndex.raw).toMatch(/NULL/);
      expect(gcIndex.raw).toMatch(
        /SHOW\s+INDEX\s+FROM\s+payments\s+WHERE\s+Key_name\s*=\s*'payments_gc_payment_id_uniq'/i,
      );
    });
  });

  describe("parity with the Drizzle schema", () => {
    it("spells every payment_follow_up_settings column the way payments.ts does", () => {
      const schema = readSchema("payments.ts");
      for (const column of addedColumns(templates.sql)) {
        expect(schema).toContain(`"${column}"`);
      }
    });

    it("spells every leases and payments column the way the schema files do", () => {
      const leasesSchema = readSchema("leases.ts");
      const paymentsSchema = readSchema("payments.ts");
      for (const column of addedColumns(sepa.sql)) {
        const schema = column === "sepa_lead_days" ? leasesSchema : paymentsSchema;
        expect(schema).toContain(`"${column}"`);
      }
    });

    it("declares the unique index under the same name in payments.ts", () => {
      expect(readSchema("payments.ts")).toContain("payments_gc_payment_id_uniq");
    });
  });
});
