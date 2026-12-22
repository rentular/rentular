/**
 * Quick task 261222-iad: the emitted SQL of the lease read, against the real
 * schema rather than a stand-in.
 *
 * leases.sepa_lead_days is declared in packages/db/src/schema/leases.ts and is
 * absent from the production database until the operator applies
 * packages/db/sql/sepa-collection.sql. A bare db.select().from(leases) makes
 * Drizzle name every declared column, so the query dies on m1 with an unknown
 * column. The explicit column map is what keeps that out, and that is the only
 * thing standing between the script and a failed run, so it is pinned here
 * with the real table and the control case right next to it.
 */

import { describe, it, expect, vi } from "vitest";

// The script imports sendEmailLogged, which pulls in nodemailer and the
// encryption module at import time. @rentular/db and drizzle-orm stay real.
vi.mock("../../lib/communicationLog", () => ({
  sendEmailLogged: vi.fn(),
}));

import { QueryBuilder } from "drizzle-orm/mysql-core";
import { leases } from "@rentular/db";

import { LEASE_COLUMNS } from "../fireAlarmReminder";

describe("fireAlarmReminder lease read", () => {
  it("Test 19: the explicit column map never names sepa_lead_days", () => {
    const qb = new QueryBuilder();
    const { sql } = qb.select(LEASE_COLUMNS).from(leases).toSQL();
    expect(sql).not.toContain("sepa_lead_days");
    expect(sql).toContain("owner_id");
    expect(sql).toContain("property_id");
  });

  it("Test 20: control, a bare select does name sepa_lead_days", () => {
    const qb = new QueryBuilder();
    const { sql } = qb.select().from(leases).toSQL();
    expect(sql).toContain("sepa_lead_days");
  });
});
