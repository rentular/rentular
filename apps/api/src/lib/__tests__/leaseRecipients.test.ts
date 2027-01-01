import { describe, it, expect, vi } from "vitest";

vi.mock("@rentular/db", () => ({
  getDb: vi.fn(),
  leaseTenants: {},
  tenants: {},
}));

import { pickLeaseRecipients, mergeCc, type LeaseRecipientTenant } from "../leaseRecipients";

function tenant(overrides: Partial<LeaseRecipientTenant>): LeaseRecipientTenant {
  return {
    tenantId: "t",
    firstName: "First",
    lastName: "Last",
    email: null,
    phone: null,
    language: null,
    preferredChannel: null,
    isPrimary: false,
    ...overrides,
  };
}

describe("pickLeaseRecipients", () => {
  it("sends to the primary and copies the other linked tenant", () => {
    const rec = pickLeaseRecipients([
      tenant({ tenantId: "1", lastName: "Brouwers", email: "a@x.be", isPrimary: true, language: "nl" }),
      tenant({ tenantId: "2", lastName: "Wauters", email: "r@law.be" }),
    ]);
    expect(rec.primary?.lastName).toBe("Brouwers");
    expect(rec.to).toBe("a@x.be");
    expect(rec.ccEmails).toEqual(["r@law.be"]);
    expect(rec.cc).toBe("r@law.be");
  });

  it("dedupes cc case-insensitively, trims, and leaves out the primary address", () => {
    const rec = pickLeaseRecipients([
      tenant({ tenantId: "1", email: "a@x.be", isPrimary: true }),
      tenant({ tenantId: "2", email: "A@X.BE" }),
      tenant({ tenantId: "3", email: " r@law.be " }),
      tenant({ tenantId: "4", email: "r@law.be" }),
      tenant({ tenantId: "5", email: "" }),
      tenant({ tenantId: "6", email: null }),
    ]);
    expect(rec.to).toBe("a@x.be");
    expect(rec.ccEmails).toEqual(["r@law.be"]);
    expect(rec.cc).toBe("r@law.be");
  });

  it("uses the first row as primary when no row is flagged primary", () => {
    const rec = pickLeaseRecipients([
      tenant({ tenantId: "1", lastName: "First", email: "f@x.be", language: "fr" }),
      tenant({ tenantId: "2", lastName: "Second", email: "s@x.be" }),
    ]);
    expect(rec.primary?.lastName).toBe("First");
    expect(rec.primary?.language).toBe("fr");
    expect(rec.to).toBe("f@x.be");
    expect(rec.ccEmails).toEqual(["s@x.be"]);
  });

  it("falls back to another tenant's address when the primary has none", () => {
    const rec = pickLeaseRecipients([
      tenant({ tenantId: "1", lastName: "Brouwers", email: null, isPrimary: true, language: "nl" }),
      tenant({ tenantId: "2", lastName: "Wauters", email: "r@law.be" }),
      tenant({ tenantId: "3", lastName: "Other", email: "o@x.be" }),
    ]);
    expect(rec.primary?.lastName).toBe("Brouwers");
    expect(rec.primary?.language).toBe("nl");
    expect(rec.to).toBe("r@law.be");
    expect(rec.ccEmails).toEqual(["o@x.be"]);
  });

  it("returns no recipient when nobody has an email", () => {
    const rec = pickLeaseRecipients([
      tenant({ tenantId: "1", isPrimary: true }),
      tenant({ tenantId: "2", email: "  " }),
    ]);
    expect(rec.to).toBeNull();
    expect(rec.ccEmails).toEqual([]);
    expect(rec.cc).toBeUndefined();
  });

  it("handles a lease without tenants", () => {
    const rec = pickLeaseRecipients([]);
    expect(rec.primary).toBeNull();
    expect(rec.to).toBeNull();
    expect(rec.ccEmails).toEqual([]);
  });
});

describe("mergeCc", () => {
  it("merges comma lists, keeps the first spelling, and drops duplicates", () => {
    expect(mergeCc("x@a.be, y@b.be", undefined, "Y@B.BE, z@c.be")).toBe("x@a.be, y@b.be, z@c.be");
  });

  it("returns undefined when nothing usable remains", () => {
    expect(mergeCc()).toBeUndefined();
    expect(mergeCc(null, "", " , ")).toBeUndefined();
  });
});

describe("pickLeaseRecipients copy address", () => {
  it("copies the administrator next to the tenant's own address", () => {
    const rec = pickLeaseRecipients([
      tenant({ tenantId: "1", email: "a@x.be", ccEmail: "admin@law.be", isPrimary: true }),
    ]);
    expect(rec.to).toBe("a@x.be");
    expect(rec.toIsCopy).toBe(false);
    expect(rec.ccEmails).toEqual(["admin@law.be"]);
    expect(rec.cc).toBe("admin@law.be");
    expect(rec.copyEmails).toEqual(["admin@law.be"]);
    expect(rec.copyOnly).toEqual({ to: "admin@law.be", cc: undefined });
  });

  it("lists co-tenant addresses before copy addresses in cc", () => {
    const rec = pickLeaseRecipients([
      tenant({ tenantId: "1", email: "a@x.be", ccEmail: "admin@law.be", isPrimary: true }),
      tenant({ tenantId: "2", email: "co@x.be" }),
    ]);
    expect(rec.to).toBe("a@x.be");
    expect(rec.ccEmails).toEqual(["co@x.be", "admin@law.be"]);
    expect(rec.copyEmails).toEqual(["admin@law.be"]);
  });

  it("splits two copy addresses over copyOnly to and cc", () => {
    const rec = pickLeaseRecipients([
      tenant({ tenantId: "1", email: "a@x.be", ccEmail: "first@law.be", isPrimary: true }),
      tenant({ tenantId: "2", email: "b@x.be", ccEmail: "second@law.be" }),
    ]);
    expect(rec.copyEmails).toEqual(["first@law.be", "second@law.be"]);
    expect(rec.copyOnly).toEqual({ to: "first@law.be", cc: "second@law.be" });
  });

  it("includes a copy address stored on a non-primary tenant", () => {
    const rec = pickLeaseRecipients([
      tenant({ tenantId: "1", email: "a@x.be", isPrimary: true }),
      tenant({ tenantId: "2", email: "b@x.be", ccEmail: "admin@law.be" }),
    ]);
    expect(rec.copyEmails).toEqual(["admin@law.be"]);
    expect(rec.ccEmails).toEqual(["b@x.be", "admin@law.be"]);
  });

  it("never repeats an address a tenant already holds", () => {
    const rec = pickLeaseRecipients([
      tenant({ tenantId: "1", email: "a@x.be", ccEmail: "A@X.BE", isPrimary: true }),
      tenant({ tenantId: "2", email: "b@x.be", ccEmail: "B@X.BE" }),
    ]);
    expect(rec.to).toBe("a@x.be");
    expect(rec.ccEmails).toEqual(["b@x.be"]);
    expect(rec.copyEmails).toEqual([]);
    expect(rec.copyOnly).toBeNull();
  });

  it("dedupes one copy address shared by two tenants", () => {
    const rec = pickLeaseRecipients([
      tenant({ tenantId: "1", email: "a@x.be", ccEmail: " admin@law.be ", isPrimary: true }),
      tenant({ tenantId: "2", email: "b@x.be", ccEmail: "ADMIN@LAW.BE" }),
    ]);
    expect(rec.copyEmails).toEqual(["admin@law.be"]);
    expect(rec.copyOnly).toEqual({ to: "admin@law.be", cc: undefined });
  });

  it("treats null, undefined and empty copy addresses as absent", () => {
    const rec = pickLeaseRecipients([
      tenant({ tenantId: "1", email: "a@x.be", ccEmail: null, isPrimary: true }),
      tenant({ tenantId: "2", email: "b@x.be", ccEmail: "" }),
      tenant({ tenantId: "3", email: "c@x.be", ccEmail: "   " }),
      tenant({ tenantId: "4", email: "d@x.be" }),
    ]);
    expect(rec.copyEmails).toEqual([]);
    expect(rec.copyOnly).toBeNull();
    expect(rec.toIsCopy).toBe(false);
  });

  it.each([
    ["a@x.be, b@y.be"],
    ["a@x.be;b@y.be"],
    ["Name <a@x.be>"],
    ["not-an-address"],
    ["a @x.be"],
  ])("drops a stored copy address that is not one plain address: %s", (stored) => {
    const rec = pickLeaseRecipients([
      tenant({ tenantId: "1", email: "a@x.be", ccEmail: stored, isPrimary: true }),
    ]);
    expect(rec.copyEmails).toEqual([]);
    expect(rec.copyOnly).toBeNull();
    expect(rec.ccEmails).toEqual([]);
    expect(rec.cc).toBeUndefined();
  });

  it("promotes the copy address to the sole recipient when no tenant has an email", () => {
    const rec = pickLeaseRecipients([
      tenant({ tenantId: "1", email: null, ccEmail: "admin@law.be", isPrimary: true }),
    ]);
    expect(rec.to).toBe("admin@law.be");
    expect(rec.toIsCopy).toBe(true);
    expect(rec.ccEmails).toEqual([]);
    expect(rec.cc).toBeUndefined();
    expect(rec.copyOnly).toEqual({ to: "admin@law.be", cc: undefined });
  });

  it("copies the second copy address when the first is promoted", () => {
    const rec = pickLeaseRecipients([
      tenant({ tenantId: "1", email: null, ccEmail: "admin@law.be", isPrimary: true }),
      tenant({ tenantId: "2", email: null, ccEmail: "second@law.be" }),
    ]);
    expect(rec.to).toBe("admin@law.be");
    expect(rec.toIsCopy).toBe(true);
    expect(rec.ccEmails).toEqual(["second@law.be"]);
    expect(rec.copyOnly).toEqual({ to: "admin@law.be", cc: "second@law.be" });
  });

  it("does not promote while a linked tenant has an address of their own", () => {
    const rec = pickLeaseRecipients([
      tenant({ tenantId: "1", email: null, ccEmail: "admin@law.be", isPrimary: true }),
      tenant({ tenantId: "2", email: "co@x.be" }),
    ]);
    expect(rec.to).toBe("co@x.be");
    expect(rec.toIsCopy).toBe(false);
    expect(rec.ccEmails).toEqual(["admin@law.be"]);
  });

  it("still has no recipient without emails and without a copy address", () => {
    const rec = pickLeaseRecipients([tenant({ tenantId: "1", isPrimary: true })]);
    expect(rec.to).toBeNull();
    expect(rec.toIsCopy).toBe(false);
    expect(rec.copyEmails).toEqual([]);
    expect(rec.copyOnly).toBeNull();
  });
});
