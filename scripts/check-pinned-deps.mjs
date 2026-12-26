#!/usr/bin/env node
// Reports upstream movement for dependencies this repo pins to an exact version.
//
// Why only exact pins: a caret range (^1.2.3) is refreshed by `pnpm update`, so it
// cannot rot unnoticed. An exact pin never moves on its own, which is the point of
// pinning but also means a security release can sit upstream for months without
// anyone here hearing about it. Those are the ones worth a weekly look.
//
// Reads every workspace package.json, asks the npm registry what the current
// version is, and prints a table. No dependencies, no network writes, no install.
//
// Usage:
//   node scripts/check-pinned-deps.mjs            human-readable table
//   node scripts/check-pinned-deps.mjs --json     machine-readable
//
// Exit codes:
//   0   every exact pin is on the registry's current version
//   10  at least one exact pin is behind (the weekly job should surface this)
//   1   the script itself failed (network, parse)

import { readFileSync, existsSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";

const REPO_ROOT = join(dirname(fileURLToPath(import.meta.url)), "..");
const REGISTRY = "https://registry.npmjs.org";
const JSON_OUTPUT = process.argv.includes("--json");

// Packages whose research disposition was [ASSUMED] (slopcheck could not run) or
// which are known-unmaintained. A newer upstream version for one of these is more
// interesting than for a package with a healthy release cadence, so the report
// calls them out by name. Keyed by package name, value is the reason.
const WATCH_CLOSELY = {
  "pdf-lib": "unmaintained since 2022-05-12, [ASSUMED] in phase 14 research; fork @cantoo/pdf-lib is the named swap-in",
};

const PACKAGE_FILES = [
  "package.json",
  "apps/api/package.json",
  "apps/web/package.json",
  "apps/mcp-server/package.json",
  "packages/db/package.json",
  "packages/shared/package.json",
];

const DEP_SECTIONS = ["dependencies", "devDependencies", "optionalDependencies"];

/** An exact pin is a bare semver: no range operator, no tag, no workspace protocol. */
function isExactPin(spec) {
  return /^\d+\.\d+\.\d+(?:-[0-9A-Za-z.-]+)?$/.test(spec);
}

function collectPins() {
  const pins = new Map(); // name -> { version, sources: [] }
  for (const rel of PACKAGE_FILES) {
    const abs = join(REPO_ROOT, rel);
    if (!existsSync(abs)) continue;
    const pkg = JSON.parse(readFileSync(abs, "utf8"));
    for (const section of DEP_SECTIONS) {
      for (const [name, spec] of Object.entries(pkg[section] ?? {})) {
        if (typeof spec !== "string" || !isExactPin(spec)) continue;
        const existing = pins.get(name);
        if (existing) {
          existing.sources.push(rel);
          if (existing.version !== spec) existing.conflict = true;
        } else {
          pins.set(name, { version: spec, sources: [rel] });
        }
      }
    }
  }
  return pins;
}

async function fetchRegistry(name) {
  // Full document, not the abbreviated form: the abbreviated metadata omits
  // `time`, and the publish dates are the most telling part of this report.
  const res = await fetch(`${REGISTRY}/${encodeURIComponent(name)}`, {
    headers: { accept: "application/json", "user-agent": "rentular-pinned-dep-check" },
    signal: AbortSignal.timeout(20000),
  });
  if (!res.ok) throw new Error(`registry returned ${res.status} for ${name}`);
  const doc = await res.json();
  const latest = doc["dist-tags"]?.latest;
  if (!latest) throw new Error(`no dist-tags.latest for ${name}`);
  return {
    latest,
    latestPublished: doc.time?.[latest] ?? null,
    deprecated: typeof doc.versions?.[latest]?.deprecated === "string",
    repository: doc.repository?.url ?? null,
    timeOf: (v) => doc.time?.[v] ?? null,
  };
}

function daysBetween(isoA, isoB) {
  if (!isoA || !isoB) return null;
  return Math.round((Date.parse(isoB) - Date.parse(isoA)) / 86400000);
}

const results = [];
let behind = 0;
let failed = 0;

for (const [name, pin] of [...collectPins()].sort(([a], [b]) => a.localeCompare(b))) {
  try {
    const reg = await fetchRegistry(name);
    const pinnedPublished = reg.timeOf(pin.version);
    const isBehind = reg.latest !== pin.version;
    if (isBehind) behind += 1;
    results.push({
      name,
      pinned: pin.version,
      latest: reg.latest,
      behind: isBehind,
      pinnedPublished,
      latestPublished: reg.latestPublished,
      ageDays: daysBetween(pinnedPublished, reg.latestPublished),
      deprecated: reg.deprecated,
      repository: reg.repository,
      sources: pin.sources,
      versionConflict: Boolean(pin.conflict),
      watchClosely: WATCH_CLOSELY[name] ?? null,
    });
  } catch (err) {
    failed += 1;
    results.push({ name, pinned: pin.version, error: String(err.message ?? err), sources: pin.sources });
  }
}

if (JSON_OUTPUT) {
  console.log(JSON.stringify({ checkedAt: new Date().toISOString(), behind, failed, results }, null, 2));
} else {
  console.log(`Rentular exact-pinned dependencies, checked ${new Date().toISOString()}`);
  console.log("");
  for (const r of results) {
    if (r.error) {
      console.log(`  ?  ${r.name} ${r.pinned} -> could not check: ${r.error}`);
      continue;
    }
    const mark = r.behind ? "!" : "ok";
    console.log(`  ${mark.padEnd(3)}${r.name} ${r.pinned}${r.behind ? ` -> ${r.latest}` : " (current)"}`);
    if (r.behind && r.ageDays !== null) {
      console.log(`       pinned published ${r.pinnedPublished?.slice(0, 10)}, current published ${r.latestPublished?.slice(0, 10)} (${r.ageDays} days apart)`);
    }
    if (r.deprecated) console.log(`       NOTE: the current version is marked deprecated on npm`);
    if (r.versionConflict) console.log(`       NOTE: pinned to different versions across workspaces`);
    if (r.watchClosely) console.log(`       WATCH: ${r.watchClosely}`);
    console.log(`       pinned in: ${r.sources.join(", ")}`);
  }
  console.log("");
  if (failed) console.log(`${failed} package(s) could not be checked.`);
  if (behind === 0 && failed === 0) {
    console.log("All exact pins are on the registry's current version. Nothing to do.");
  } else if (behind > 0) {
    console.log(`${behind} exact pin(s) behind upstream.`);
    console.log("An exact pin is deliberate: do not bump it from a cron job. Read the");
    console.log("changelog, then bump it through a GSD task so the decision is recorded.");
  }
}

if (failed && behind === 0) process.exit(1);
process.exit(behind > 0 ? 10 : 0);
