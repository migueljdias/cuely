/**
 * Re-reads the page each catch cites (src/catalog/catches.ts and every recipe's
 * catches) and keeps data/catches.json in step with it. Runs daily
 * (.github/workflows/catches.yml).
 *
 * For each catch, the page lines that look relevant to it are hashed. Same lines as
 * when the catch was last confirmed: confirmed again with today's date, no model
 * call. Different lines (or never confirmed): Claude reads the page and says whether
 * the catch still holds, quoting the page; src/freshness/catches.ts decides what is
 * published. What it holds back goes to the report for a person.
 *
 * Needs ANTHROPIC_API_KEY for catches whose pages changed. Without it those are
 * reported and left as they were; unchanged ones are still confirmed.
 *
 * Usage: npx tsx scripts/check-catches.ts [--report <file>] [--dry-run] [--no-model] [--html-dir <dir>]
 *   --html-dir  read <dir>/<sha of url>.html instead of fetching, when it exists
 */
import { appendFileSync, existsSync, readFileSync, writeFileSync } from "node:fs";
import { createHash } from "node:crypto";
import path from "node:path";
import Anthropic from "@anthropic-ai/sdk";
import { zodOutputFormat } from "@anthropic-ai/sdk/helpers/zod";
import { z } from "zod";
import { handCatches } from "@/catalog";
import { askInput, decideCatch, dueToAsk, linesHash, relevantLines, type CatchesFile, type CatchProposal } from "@/freshness/catches";
import { htmlToLines } from "@/freshness/pricing";
import { closeBrowser, renderPage } from "./browser";

const ROOT = path.resolve(import.meta.dirname, "..");
const FILE = path.join(ROOT, "data", "catches.json");
const MODEL = "claude-opus-5-5";
const USER_AGENT = "Mozilla/5.0 (compatible; CuelyFreshness/1.0; +https://cuely.dev)";
const TIMEOUT_MS = 25_000;
const FETCHES = 6;
const MODEL_CALLS = 4;
/** Pages longer than this are sent as the relevant lines with some context around them. */
const MAX_PAGE_CHARS = 300_000;

const arg = (name: string) => {
  const i = process.argv.indexOf(name);
  return i === -1 ? null : process.argv[i + 1] ?? null;
};
const reportPath = arg("--report");
const dryRun = process.argv.includes("--dry-run");
const noModel = process.argv.includes("--no-model");
const htmlDir = arg("--html-dir");
const today = new Date().toISOString().slice(0, 10);

type Page = { ok: true; lines: string[] } | { ok: false; error: string };

const fetched = new Map<string, Promise<Page>>();
/** One fetch per URL, even when several catches cite the same page. */
function readPage(url: string): Promise<Page> {
  let page = fetched.get(url);
  if (!page) {
    page = (async (): Promise<Page> => {
      const saved = htmlDir ? path.join(htmlDir, `${createHash("sha256").update(url).digest("hex").slice(0, 16)}.html`) : null;
      if (saved && existsSync(saved)) return { ok: true, lines: htmlToLines(readFileSync(saved, "utf8")) };
      try {
        const res = await fetch(url, {
          redirect: "follow",
          signal: AbortSignal.timeout(TIMEOUT_MS),
          headers: { "user-agent": USER_AGENT, accept: "text/html,application/xhtml+xml", "accept-language": "en-US,en" },
        });
        const lines = res.ok ? htmlToLines(await res.text()) : [];
        if (lines.length >= 5) return { ok: true, lines };
        // Blocked or filled in by scripts: try the page in a headless browser.
        const rendered = await renderPage(url);
        const rLines = rendered ? htmlToLines(rendered) : [];
        if (rLines.length >= 5) return { ok: true, lines: rLines };
        return { ok: false, error: res.ok ? "loaded, but almost no text, even in a browser" : `HTTP ${res.status}` };
      } catch (e) {
        return { ok: false, error: e instanceof Error ? e.message : String(e) };
      }
    })();
    fetched.set(url, page);
  }
  return page;
}

const urlsOf = (c: { source: string; alsoFrom?: string[] }) => [c.source, ...(c.alsoFrom ?? [])];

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

/** The whole page when it fits, else the relevant lines with three lines either side. */
function pageForModel(lines: string[], relevant: string[]): string[] {
  if (lines.join("\n").length <= MAX_PAGE_CHARS) return lines;
  const want = new Set(relevant);
  const keep = new Set<number>();
  lines.forEach((l, i) => {
    if (want.has(l)) for (let j = Math.max(0, i - 3); j <= Math.min(lines.length - 1, i + 3); j++) keep.add(j);
  });
  return [...keep].sort((a, b) => a - b).map((i) => lines[i]);
}

const ProposalSchema = z.object({
  verdict: z.enum(["holds", "update", "unsure"]),
  quote: z.string(),
  text: z.string(),
  note: z.string(),
});

const SYSTEM = `You keep the warnings ("catches") in a developer-tool catalog in step with the pages they cite.

You are given one catch, as the catalog shows it to people choosing tools, and the text of the page it cites, read today. Decide one of:
- "holds": the page still supports everything the catch states (numbers, limits, rules, names). Wording can differ.
- "update": the page now states a different number, limit or rule for something the catch states. Return the full new wording in "text", changing only what the page changed and keeping the catch's style and length.
- "unsure": the page doesn't let you tell (the part the catch is about is missing, or the page looks only partly read). Say in "note" what a person should check.

For "holds" and "update", "quote" is one sentence or line from the page that supports the catch (or the new wording), copied character for character. Never quote text that isn't on the page. Quote only amounts and limits that appear on the page; never estimate or carry over a number you can't see. For "holds" and "unsure", "text" is empty. "note" is one sentence.`;

const client = new Anthropic();

const FETCH_NOTE = `The page text is not given: a page couldn't be read without a browser. Read the source pages yourself with the web_fetch tool, then answer as usual, quoting the page. If it can't be fetched, answer "unsure".`;

/** lines: the page as read here, or null when it couldn't be read and Claude fetches it itself. */
async function ask(c: (typeof handCatches)[number], current: string, lines: string[] | null): Promise<CatchProposal | { refused: string }> {
  const prompt = [
    `Shown in: ${c.where}. Source page${c.alsoFrom?.length ? "s" : ""}: ${urlsOf(c).join(", ")}`,
    "",
    "<catch>",
    current,
    "</catch>",
    "",
    ...(lines ? ["<page_text>", ...lines, "</page_text>"] : [FETCH_NOTE]),
  ].join("\n");
  const messages: Anthropic.Beta.BetaMessageParam[] = [{ role: "user", content: prompt }];
  // A server-tool turn can pause; send it back so the server continues it.
  for (let turn = 0; turn < 4; turn++) {
    const response = await client.beta.messages.parse({
      model: MODEL,
      max_tokens: 16000,
      betas: ["server-side-fallback-2026-07-01"],
      fallbacks: "default",
      ...(lines ? {} : { tools: [{ type: "web_fetch_20260209" as const, name: "web_fetch" as const, max_uses: 3, allowed_domains: [...new Set(urlsOf(c).map((u) => new URL(u).hostname))] }] }),
      output_config: { effort: "high", format: zodOutputFormat(ProposalSchema) },
      system: SYSTEM,
      messages,
    });
    if (response.stop_reason === "pause_turn") {
      messages.push({ role: "assistant", content: response.content });
      continue;
    }
    if (response.stop_reason === "refusal") return { refused: "The model declined to read this page." };
    if (response.stop_reason === "max_tokens" || !response.parsed_output) return { refused: "The model's answer was cut off or unreadable." };
    return response.parsed_output;
  }
  return { refused: "The page fetch kept pausing; tried again on the next run." };
}

const file = JSON.parse(readFileSync(FILE, "utf8")) as CatchesFile;
const hasKey = !!(process.env.ANTHROPIC_API_KEY || process.env.ANTHROPIC_AUTH_TOKEN) && !noModel;

const confirmedSame: string[] = [];
const confirmedByModel: string[] = [];
const published: string[] = [];
const held: string[] = [];
const unread: string[] = [];
/** Held recently; asked again once REASK_AFTER_DAYS have passed. */
const waiting: string[] = [];
let stopModel: string | null = null;

const pages = await pool([...new Set(handCatches.flatMap(urlsOf))], FETCHES, async (url) => [url, await readPage(url)] as const);
await closeBrowser();
const pageBy = new Map(pages);

// Catches whose relevant lines are unchanged are confirmed with no model call; the rest go to Claude.
const toAsk: { c: (typeof handCatches)[number]; lines: string[] | null; relevant: string[]; hash: string }[] = [];
for (const c of handCatches) {
  const read = urlsOf(c).map((url) => ({ url, page: pageBy.get(url)! }));
  const failed = read.find((r) => !r.page.ok);
  // Several pages are read as one text, each under its address, so the quote can come from any of them.
  const page: Page = failed
    ? failed.page
    : { ok: true, lines: read.length === 1 ? (read[0].page as { lines: string[] }).lines : read.flatMap((r) => [`=== ${r.url} ===`, ...(r.page as { lines: string[] }).lines]) };
  if (!page.ok) {
    // Claude reads it with its own fetch tool; until that confirms it, the date stays as it was.
    if (dueToAsk(file.catches[c.key], today, askInput(file.catches[c.key]?.text ?? c.text, urlsOf(c)))) toAsk.push({ c, lines: null, relevant: [], hash: "" });
    unread.push(`- ${c.where}: ${failed!.url} (${page.error})`);
    continue;
  }
  const relevant = relevantLines(file.catches[c.key]?.text ?? c.text, page.lines);
  const hash = linesHash(relevant);
  const before = file.catches[c.key];
  if (before?.lines === hash) {
    if (before.verifiedOn < today) file.catches[c.key] = { ...before, verifiedOn: today };
    confirmedSame.push(c.where);
  } else if (dueToAsk(before, today, askInput(before?.text ?? c.text, urlsOf(c)))) {
    toAsk.push({ c, lines: page.lines, relevant, hash });
  } else {
    waiting.push(`- ${c.where} (${c.source}), asked ${before!.askedOn}`);
  }
}

if (toAsk.length && !hasKey) {
  held.push(...toAsk.map(({ c }) => `- ${c.where} (${c.source}): page changed or never confirmed, and no ANTHROPIC_API_KEY reached the job.`));
} else {
  await pool(toAsk, MODEL_CALLS, async ({ c, lines, relevant, hash }) => {
    if (stopModel) {
      held.push(`- ${c.where} (${c.source}): not checked, ${stopModel}`);
      return;
    }
    const before = file.catches[c.key];
    const current = before?.text ?? c.text;
    file.catches[c.key] = { ...(before ?? { verifiedOn: c.verifiedOn }), askedOn: today, askedWith: askInput(current, urlsOf(c)) };
    try {
      const answer = await ask(c, current, lines ? pageForModel(lines, relevant) : null);
      if ("refused" in answer) {
        held.push(`- ${c.where} (${c.source}): ${answer.refused}`);
        return;
      }
      // A page read by Claude's own fetch can't be checked here: a "holds" is taken, a rewrite waits for a person.
      const decision = lines
        ? decideCatch(current, answer, lines, hash, today)
        : answer.verdict === "holds" && answer.quote.trim().length >= 12
          ? ({ action: "confirm", update: { verifiedOn: today } } as const)
          : ({ action: "hold", why: `Read with Claude's fetch tool: ${answer.verdict}. ${answer.note}${answer.text ? ` Proposed: ${answer.text}` : ""}` } as const);
      if (decision.action === "hold") {
        held.push(`- ${c.where} (${c.source}): ${decision.why}`);
        return;
      }
      file.catches[c.key] = { ...file.catches[c.key], ...decision.update };
      if (decision.action === "publish") published.push(`- ${c.where}: ${answer.note}\n  Now: ${decision.update.text}`);
      else confirmedByModel.push(c.where);
    } catch (error) {
      // The API failed, so the catch wasn't really asked: it goes again on the next run.
      if (before) file.catches[c.key] = before;
      else delete file.catches[c.key];
      if (error instanceof Anthropic.AuthenticationError || error instanceof Anthropic.PermissionDeniedError || error instanceof Anthropic.BadRequestError) {
        stopModel = `because the Claude API refused the request (${error.status}): ${error.message}`;
        held.push(`- ${c.where} (${c.source}): not checked, ${stopModel}`);
        return;
      }
      if (error instanceof Anthropic.APIError) held.push(`- ${c.where} (${c.source}): the Claude API failed (${error.status ?? "connection"}); retried tomorrow.`);
      else throw error;
    }
  });
}

// Keys of catches that were edited or removed by hand are dropped, so the file holds only live catches.
const live = new Set(handCatches.map((c) => c.key));
const kept = Object.entries(file.catches).filter(([k]) => live.has(k)).sort(([a], [b]) => a.localeCompare(b));
const body = `${JSON.stringify({ catches: Object.fromEntries(kept) }, null, 2)}\n`;
const changed = body !== readFileSync(FILE, "utf8");
if (changed && !dryRun) writeFileSync(FILE, body);

const L = [
  `Catches checked on ${today}: ${handCatches.length} catches on ${pages.length} pages. ${confirmedSame.length} confirmed (page unchanged), ${confirmedByModel.length} confirmed by reading the page, ${published.length} updated, ${held.length} held for a person, ${unread.length} on pages that couldn't be read.`,
];
if (published.length) L.push("", "## Updated", "", ...published);
if (held.length) L.push("", "## Needs a person", "", ...held);
if (waiting.length) L.push("", "## Held earlier, asked again within a week", "", ...waiting);
if (unread.length) L.push("", "## Pages a plain fetch couldn't read (sent to Claude's fetch tool instead)", "", ...unread);
const report = `${L.join("\n")}\n`;
console.log(report);
if (reportPath) writeFileSync(reportPath, report);
if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `changed=${changed && !dryRun}\nheld=${held.length > 0}\n`);
if (stopModel) process.exitCode = 1;
