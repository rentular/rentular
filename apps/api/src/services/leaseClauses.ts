/**
 * The optional clause catalogue: which clauses exist, and what each one is
 * worth in a given region and lease type.
 *
 * This module is pure: no database, no PDF renderer, no filesystem, no clock. The
 * signing date arrives as a parameter because one of the verdicts turns on it.
 *
 * The catalogue order below is the order the landlord sees, and the ids are
 * stable: they are stored on the document row and read back when a document is
 * regenerated.
 */

/** Every optional clause, in catalogue order. */
export const CLAUSE_IDS = [
  "pets_banned",
  "pets_conditional",
  "tenant_year_one_no_indemnity",
  "landlord_year_one_exit",
  "inventory_fixed_expert",
  "subletting_banned",
  "tenant_insurance",
  "smoking_banned",
  "garden_maintenance",
  "inventory_deadline",
  "tenant_works",
  "house_rules",
  "student_tacit_renewal",
  "student_separate_charges",
] as const;
export type ClauseId = (typeof CLAUSE_IDS)[number];

/**
 * What a clause is worth in one configuration.
 *
 * - `enforceable`: the statute permits it and a court would apply it.
 * - `permitted_unenforceable`: it may be printed and often is, but it will not
 *   be upheld against the tenant.
 * - `void`: the regional statute forbids the deviation, so the generator
 *   refuses to print it in that configuration.
 */
export type ClauseVerdict = "enforceable" | "permitted_unenforceable" | "void";
