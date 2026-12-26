/**
 * The clause wording, combined from the three region modules.
 *
 * This module is pure: no database, no PDF renderer, no filesystem, no clock.
 * It holds no sentence of its own. Each region's wording lives in its own
 * module because the three regions are three statutes, and a sentence drafted
 * for one of them is not a translation away from the next.
 */

import type { LetterLanguage } from "../lib/belgianFormat";
import type { ClauseId } from "./leaseClauses";
import type { LeaseRegion } from "./leaseDocumentTypes";
import { BRUSSELS_CLAUSE_TEXT } from "./leaseClauseTextBrussels";
import { FLANDERS_CLAUSE_TEXT } from "./leaseClauseTextFlanders";
import { WALLONIA_CLAUSE_TEXT } from "./leaseClauseTextWallonia";

/** One clause as it prints: a heading and the paragraphs under it. */
export type ClauseTextEntry = { title: string; paragraphs: string[] };

/** Every clause of one region, in four languages. A gap is a compile error. */
export type RegionClauseText = Record<
  ClauseId,
  Record<LetterLanguage, ClauseTextEntry>
>;

/** The whole catalogue, region first. A missing region is a compile error. */
export const CLAUSE_TEXT: Record<LeaseRegion, RegionClauseText> = {
  flanders: FLANDERS_CLAUSE_TEXT,
  wallonia: WALLONIA_CLAUSE_TEXT,
  brussels: BRUSSELS_CLAUSE_TEXT,
};

/** The free-text values a clause's wording expects. */
export interface ClauseTextInputs {
  inventoryExpertName?: string;
}

/**
 * The wording of one clause, with its placeholders filled in.
 *
 * Only ever called for an id `selectPrintableClauses` returned as printable, so
 * a void clause never reaches this function.
 */
export function clauseText(
  clauseId: ClauseId,
  region: LeaseRegion,
  language: LetterLanguage,
  inputs: ClauseTextInputs,
): ClauseTextEntry {
  const entry = CLAUSE_TEXT[region][clauseId][language];
  const expert = inputs.inventoryExpertName ?? "";
  const fill = (value: string): string => value.split("{expert}").join(expert);
  return {
    title: fill(entry.title),
    paragraphs: entry.paragraphs.map(fill),
  };
}
