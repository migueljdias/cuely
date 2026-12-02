/**
 * Reads every tool's pricing page and compares its price and limit lines with the
 * last read (data/pricing/<slug>.json). Rewrites a snapshot only when its lines
 * changed, and prints a report of what changed and which amounts quoted in the
 * catalog are no longer on the page.
 *
 * It never changes the catalog's facts: scripts/update-facts.ts does that for the pages
 * this reports as changed. It does move a tool's "verified" date in data/facts.json to
 * today when the page still has exactly the lines its facts were last checked against
 * and every amount the catalog quotes is still on it, so a page that hasn't changed
 * doesn't look stale.
 *
 * Usage: npx tsx scripts/check-pricing.ts [--report <file>] [--changes <file>] [--only <slug,slug>] [--dry-run] [--html-dir <dir>]
 *
 * --changes writes the tools Claude should re-read as JSON ([{ slug, added, removed, fetch? }]) for
 * scripts/update-facts.ts: every page that changed, plus the ones whose
 * facts the diff can't confirm: first read, quoting an amount the page lacks, saved after the facts
 * were last checked, or not readable here at all (fetch: true, so Claude reads the page itself).
 *
 * --html-dir reads <dir>/<slug>.html when it exists instead of fetching, for pages
 * that only render in a browser (save the page there by hand or from a browser run).
 */
import { appendFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import { tools } from "@/catalog";
import { dueForRecheck, type FactsFile } from "@/freshness/facts";
import { LINES_FORMAT, MIN_READABLE_LINES, diffLines, missingAmounts, priceLines, sameAmounts, type PricingSnapshot } from "@/freshness/pricing";
import { closeBrowser, renderPage } from "./browser";

const DIR = path.resolve(import.meta.dirname, "..", "data", "pricing");
const FACTS = path.resolve(import.meta.dirname, "..", "data", "facts.json");
const USER_AGENT = "Mozilla/5.0 (compatible; CuelyFreshness/1.0; +https://cuely.dev)";
const TIMEOUT_MS = 25_000;
const CONCURRENCY = 6;

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? null : process.argv[i + 1] ?? null;
};
const reportPath = arg("--report");
const changesPath = arg("--changes");
const only = arg("--only")?.split(",").map((s) => s.trim()).filter(Boolean) ?? null;
const dryRun = process.argv.includes("--dry-run");
const htmlDir = arg("--html-dir");
const today = new Date().toISOString().slice(0, 10);

const factsAtStart = JSON.parse(readFileSync(FACTS, "utf8")) as FactsFile;

type Page = { ok: true; html: string } | { ok: false; error: string };

const pages = new Map<string, Promise<Page>>();
/** One fetch per URL, even when several tools share a pricing page. */
function fetchPage(url: string): Promise<Page> {
  let page = pages.get(url);
  if (!page) {
    page = (async (): Promise<Page> => {
      try {
        const res = await fetch(url, {
          redirect: "follow",
          signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: { "user-agent": USER_AGENT, accept: "text/html,application/xhtml+xml", "accept-language": "en-US,en" },
        });
        if (!res.ok) return { ok: false, error: `HTTP ${res.status}` };
        return { ok: true, html: await res.text() };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    })();
    pages.set(url, page);
  }
  return page;
}

function readSnapshot(slug: string): PricingSnapshot | null {
  const file = path.join(DIR, `${slug}.json`);
  return existsSync(file) ? (JSON.parse(readFileSync(file, "utf8")) as PricingSnapshot) : null;
}

interface Result {
  slug: string;
  name: string;
  url: string;
  verifiedOn: string;
  status: "unchanged" | "changed" | "new" | "unreadable" | "error";
  detail?: string;
  added: string[];
  removed: string[];
  missing: string[];
  /** The page is as it was when the facts were last checked, and every quoted amount is on it. */
  confirmed?: boolean;
}

/** Pages that were read in a browser because the plain HTML lacked the numbers. */
const rendered_: string[] = [];
/** Snapshots rewritten because their lines were laid out differently, with the same amounts. */
const relaid: string[] = [];

async function check(tool: (typeof tools)[number]): Promise<Result> {
  const base = { slug: tool.slug, name: tool.name, url: tool.pricingUrl, verifiedOn: tool.verifiedOn, added: [], removed: [], missing: [] };
  const saved = htmlDir ? path.join(htmlDir, `${tool.slug}.html`) : null;
  const page: Page = saved && existsSync(saved) ? { ok: true, html: readFileSync(saved, "utf8") } : await fetchPage(tool.pricingUrl);
  let html = page.ok ? page.html : null;
  let lines = html ? priceLines(html) : [];
  let missing = html ? missingAmounts([tool.freeTier, tool.paidStartsAt], html) : [];
  // Prices filled in by scripts (a country picker, a calculator) aren't in the plain HTML: render the page.
  if (!saved && (lines.length < MIN_READABLE_LINES || missing.length > 0)) {
    const rendered = await renderPage(tool.pricingUrl);
    if (rendered) {
      const rLines = priceLines(rendered);
      const rMissing = missingAmounts([tool.freeTier, tool.paidStartsAt], rendered);
      if (rLines.length >= MIN_READABLE_LINES && (lines.length < MIN_READABLE_LINES || rMissing.length < missing.length)) {
        html = rendered;
        lines = rLines;
        missing = rMissing;
        rendered_.push(`${tool.slug} (${rLines.length} price lines${rMissing.length ? `, still missing ${rMissing.join(", ")}` : ", every quoted amount found"})`);
      }
    }
  }
  if (!html) return { ...base, status: "error", detail: page.ok ? "no page" : page.error };
  if (lines.length < MIN_READABLE_LINES) {
    return { ...base, status: "unreadable", detail: `${lines.length} price lines, even rendered in a browser` };
  }
  const before = readSnapshot(tool.slug);
  let { added, removed } = diffLines(before?.lines ?? [], lines);
  const moved = before?.url !== tool.pricingUrl;
  // Same amounts, only laid out differently (rows joined, a section moved): keep the new lines, but it isn't a price change.
  // The first read after the lines are cut differently (LINES_FORMAT) compares prices only: row labels and limits
  // that used to be dropped now show up, and that alone isn't a change.
  const reformat = before?.format !== LINES_FORMAT;
  if (before && !moved && (added.length || removed.length || reformat) && sameAmounts(before.lines, lines, { dollarsOnly: reformat })) {
    if (!dryRun) writeFileSync(path.join(DIR, `${tool.slug}.json`), `${JSON.stringify({ ...before, lines, format: LINES_FORMAT }, null, 2)}\n`);
    relaid.push(tool.slug);
    added = [];
    removed = [];
  }
  if (before && !moved && added.length === 0 && removed.length === 0) {
    // Only when the facts were checked on or after the day these lines were first read: a change held for a person stays unconfirmed.
    // An amount the quick check can't find on the page is fine once Claude last read these same lines and kept the facts
    // (its latest ask ended in a confirm, so the verified date is on or after it).
    const askedOn = factsAtStart.tools[tool.slug]?.askedOn;
    const confirmed = before.readOn <= tool.verifiedOn && (missing.length === 0 || (!!askedOn && askedOn >= before.readOn && tool.verifiedOn >= askedOn));
    return { ...base, status: "unchanged", missing, confirmed };
  }
  if (!dryRun) {
    const snapshot: PricingSnapshot = { slug: tool.slug, url: tool.pricingUrl, readOn: today, lines, format: LINES_FORMAT };
    writeFileSync(path.join(DIR, `${tool.slug}.json`), `${JSON.stringify(snapshot, null, 2)}\n`);
  }
  return before ? { ...base, status: "changed", added, removed, missing } : { ...base, status: "new", missing };
}

async function pool<T, R>(items: T[], size: number, fn: (item: T) => Promise<R>): Promise<R[]> {
  const out: R[] = new Array(items.length);
  let next = 0;
  await Promise.all(Array.from({ length: Math.min(size, items.length) }, async () => {
    while (next < items.length) {
      const i = next++;
      out[i] = await fn(items[i]);
    }
  }));
  return out;
}

const quote = (lines: string[], mark: string) => lines.map((l) => `${mark} ${l}`).join("\n");

function render(results: Result[]): string {
  const by = (s: Result["status"]) => results.filter((r) => r.status === s);
  const changed = by("changed");
  const fresh = by("new");
  const stale = results.filter((r) => r.missing.length > 0);
  const unread = [...by("unreadable"), ...by("error")];
  const out: string[] = [];
  out.push(`Pricing pages read on ${today}: ${results.length} tools, ${changed.length} changed, ${fresh.length} read for the first time, ${by("unchanged").length} unchanged, ${unread.length} could not be read.`);

  if (changed.length) {
    out.push("", "## Pages that changed");
    for (const r of changed) {
      out.push("", `### ${r.name} (\`${r.slug}\`)`, `${r.url}, catalog last verified ${r.verifiedOn}`, "", "```diff");
      if (r.removed.length) out.push(quote(r.removed, "-"));
      if (r.added.length) out.push(quote(r.added, "+"));
      out.push("```");
    }
  }
  if (stale.length) {
    out.push("", "## Amounts the catalog quotes that are not on the page", "", "| Tool | Not found on the page | Catalog verified | Page |", "| --- | --- | --- | --- |");
    for (const r of stale) out.push(`| ${r.name} | ${r.missing.join(", ")} | ${r.verifiedOn} | ${r.url} |`);
  }
  if (fresh.length) {
    out.push("", "## Read for the first time", "", fresh.map((r) => `\`${r.slug}\``).join(", "));
  }
  if (unread.length) {
    out.push("", "## Could not be read (check these by hand)", "", "| Tool | Why | Page |", "| --- | --- | --- |");
    for (const r of unread) out.push(`| ${r.name} | ${r.detail ?? r.status} | ${r.url} |`);
  }
  return `${out.join("\n")}\n`;
}

const selected = only ? tools.filter((t) => only.includes(t.slug)) : tools;
if (only && selected.length !== only.length) {
  const known = new Set(selected.map((t) => t.slug));
  console.error(`Unknown tool slug: ${only.filter((s) => !known.has(s)).join(", ")}`);
  process.exit(2);
}
if (!dryRun) mkdirSync(DIR, { recursive: true });

const results = await pool(selected, CONCURRENCY, check);
await closeBrowser();
const report = render(results);
console.log(report);
if (reportPath) writeFileSync(reportPath, report);
// Facts the diff can't confirm would otherwise keep their old date forever: send them to Claude.
const asked = factsAtStart.tools;
// Daily while Claude keeps confirming them, weekly after one is held (src/freshness/facts.ts, dueForRecheck).
const recheck = results.filter((r) =>
  (r.status === "new" || (r.status === "unchanged" && !r.confirmed) || r.status === "unreadable" || r.status === "error") &&
  r.verifiedOn < today && dueForRecheck(asked[r.slug], today));
if (changesPath) {
  const changed = [
    ...results.filter((r) => r.status === "changed").map(({ slug, added, removed }) => ({ slug, added, removed })),
    ...recheck.map(({ slug, status }) => ({ slug, added: [], removed: [], ...(status === "unreadable" || status === "error" ? { fetch: true } : {}) })),
  ];
  writeFileSync(changesPath, `${JSON.stringify(changed, null, 2)}\n`);
}
if (recheck.length) console.log(`${recheck.length} tools whose facts the page diff can't confirm go to Claude for a re-check: ${recheck.map((r) => r.slug).join(", ")}.`);

// Pages that still say what the facts say: the facts are verified as of today.
let reconfirmed = false;
const confirmedSlugs = results.filter((r) => r.confirmed).map((r) => r.slug);
if (confirmedSlugs.length && !dryRun) {
  const file = JSON.parse(readFileSync(FACTS, "utf8")) as FactsFile;
  for (const slug of confirmedSlugs) {
    const current = file.tools[slug];
    if (!current || current.verifiedOn < today) file.tools[slug] = { ...current, verifiedOn: today };
  }
  const sorted: FactsFile = { tools: Object.fromEntries(Object.entries(file.tools).sort(([a], [b]) => a.localeCompare(b))) };
  const body = `${JSON.stringify(sorted, null, 2)}\n`;
  reconfirmed = body !== readFileSync(FACTS, "utf8");
  if (reconfirmed) writeFileSync(FACTS, body);
}
console.log(`${confirmedSlugs.length} unchanged pages still match the catalog's facts; their verified date is ${dryRun ? "left as it is (dry run)" : "now " + today}.`);

if (rendered_.length) console.log(`Read in a headless browser: ${rendered_.join("; ")}.`);
if (relaid.length) console.log(`${relaid.length} pages kept their amounts but were laid out differently; their saved lines were updated: ${relaid.join(", ")}.`);
const wrote = results.some((r) => r.status === "changed" || r.status === "new") || relaid.length > 0;
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${wrote && !dryRun}\nconfirmed=${reconfirmed}\nrecheck=${recheck.length > 0 && !dryRun}\n`);
