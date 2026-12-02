/**
 * Catch freshness: the warnings shown on recipes and answers ("Vercel functions stop
 * at 300 seconds on Hobby") each cite a page. The daily job (scripts/check-catches.ts)
 * re-reads that page and keeps data/catches.json in step with it, so a catch's date
 * moves on its own and a catch the page no longer supports is caught.
 *
 * For each catch the job keeps the page lines that look relevant to it (they share a
 * number or several words with the catch). When those lines are the same as the last
 * time the catch was confirmed, the catch is confirmed again with today's date. When
 * they changed, Claude reads the page and says whether the catch still holds; this
 * file decides what is published.
 *
 * Pure functions only, so they can be tested without the network.
 */
import { createHash } from "node:crypto";

/** What the job knows about one catch. Absent fields keep the hand-written catch. */
export interface CatchUpdate {
  /** Date the catch was last confirmed against its page (YYYY-MM-DD). */
  verifiedOn: string;
  /** Replacement wording, when the page changed a number the catch quotes. */
  text?: string;
  /** Hash of the relevant page lines when the catch was last confirmed. */
  lines?: string;
  /** Date Claude was last asked about this catch; spaces out re-asks after one is held. */
  askedOn?: string;
  /** What it was asked with (wording and pages); a change there means it is asked again at once. */
  askedWith?: string;
}

/** Fingerprint of what a catch is checked with: its current wording and the pages it cites. */
export function askInput(text: string, urls: string[]): string {
  return createHash("sha256").update([text, ...urls].join("\n")).digest("hex").slice(0, 12);
}

/** After Claude's answer on a catch is held for a person, it is asked again after this many days. */
export const REASK_AFTER_DAYS = 7;

/**
 * Whether a catch whose page lines changed should go to Claude today. A catch whose
 * wording or cited pages changed since it was last asked always goes.
 */
export function dueToAsk(entry: CatchUpdate | undefined, today: string, input?: string): boolean {
  if (!entry?.askedOn) return true;
  if (input && entry.askedWith !== input) return true;
  if (entry.askedOn >= today) return false;
  if (entry.verifiedOn >= entry.askedOn) return true;
  return (Date.parse(today) - Date.parse(entry.askedOn)) / 86_400_000 >= REASK_AFTER_DAYS;
}

export interface CatchesFile {
  catches: Record<string, CatchUpdate>;
}

/**
 * Stable key for a catch: its id when it has one, else where it is shown plus a hash
 * of its hand-written text. Editing a catch by hand gives it a new key, so the new
 * wording starts from the date the person wrote.
 */
export function catchKey(scope: string, text: string, id?: string): string {
  return id ?? `${scope}#${createHash("sha256").update(text).digest("hex").slice(0, 10)}`;
}

/** Lays the job's update over a hand-written catch. */
export function applyCatch<T extends { text: string; verifiedOn: string }>(c: T, update: CatchUpdate | undefined): T {
  if (!update || update.verifiedOn < c.verifiedOn) return c;
  return { ...c, verifiedOn: update.verifiedOn, ...(update.text ? { text: update.text } : {}) };
}

const STOP = new Set(
  "about above after again against because before being below between both cannot could doesn does each every from have having into itself more most once only other over same should some such than that their them then there these they this those through under until very were what when where which while with would your".split(" "),
);

const norm = (s: string) => s.toLowerCase().replace(/[’‘]/g, "'").replace(/[“”]/g, '"').replace(/\s+/g, " ").trim();

/** Numbers in a text, without thousands separators: "$1,000" and "1000" match. */
export function numbersIn(text: string): string[] {
  return [...new Set((text.match(/\d[\d,]*(?:\.\d+)?/g) ?? []).map((n) => n.replace(/,/g, "")).filter((n) => n.length > 0))];
}

function wordsIn(text: string): string[] {
  return [...new Set(norm(text).match(/[a-z][a-z0-9-]{4,}/g) ?? [])].filter((w) => !STOP.has(w));
}

/**
 * The page lines that look like they're about this catch: a line that quotes one of
 * the catch's numbers (2 or more digits), or shares at least 3 of its words.
 */
export function relevantLines(catchText: string, lines: string[]): string[] {
  const nums = numbersIn(catchText).filter((n) => n.replace(/\D/g, "").length >= 2);
  const words = wordsIn(catchText);
  return lines.filter((line) => {
    const l = norm(line);
    const lineNums = numbersIn(l);
    if (nums.some((n) => lineNums.includes(n))) return true;
    let shared = 0;
    for (const w of words) if (l.includes(w) && ++shared >= 3) return true;
    return false;
  });
}

export function linesHash(lines: string[]): string {
  return createHash("sha256").update(lines.join("\n")).digest("hex").slice(0, 16);
}

/** What the model answered for one catch. */
export interface CatchProposal {
  /** "holds": the page still supports the catch as written. "update": a number or limit changed. "unsure": can't tell. */
  verdict: "holds" | "update" | "unsure";
  /** The page's own sentence that supports the catch (or the new wording), word for word. */
  quote: string;
  /** Full new wording when verdict is "update"; otherwise empty. */
  text: string;
  note: string;
}

export type CatchDecision =
  | { action: "confirm"; update: CatchUpdate }
  | { action: "publish"; update: CatchUpdate }
  | { action: "hold"; why: string };

/** A quote shorter than this proves nothing. */
export const MIN_CATCH_QUOTE = 12;

/**
 * Publishes a "holds" when its quote is on the page as read today, and an "update"
 * when, on top of that, every number the new wording adds is on the page too.
 * Everything else waits for a person.
 */
export function decideCatch(current: string, proposal: CatchProposal, pageLines: string[], hash: string, today: string): CatchDecision {
  if (proposal.verdict === "unsure") return { action: "hold", why: proposal.note || "The model couldn't tell from the page." };
  const page = norm(pageLines.join("\n"));
  const quote = norm(proposal.quote);
  // A number with its unit ("0.7%", "$125 / ea") proves as much as a sentence; plain words need a sentence.
  const longEnough = quote.length >= MIN_CATCH_QUOTE || (/\d/.test(quote) && quote.length >= 3);
  if (!longEnough) return { action: "hold", why: `The supporting quote is too short to prove anything: "${proposal.quote}"` };
  // Pages differ in spacing ("$125 / ea" vs "$125/ea" across tags), so spaces don't count.
  const squash = (t: string) => t.replace(/\s+/g, "");
  if (!squash(page).includes(squash(quote))) {
    return { action: "hold", why: `The supporting quote isn't on the page as read today: "${proposal.quote.slice(0, 160)}"` };
  }
  if (proposal.verdict === "holds") return { action: "confirm", update: { verifiedOn: today, lines: hash } };

  const text = proposal.text.trim();
  if (!text || text === current) return { action: "hold", why: "The model said the catch changed but gave no new wording." };
  const pageNums = new Set(numbersIn(page));
  const before = new Set(numbersIn(current));
  const unseen = numbersIn(text).filter((n) => !before.has(n) && !pageNums.has(n));
  if (unseen.length) return { action: "hold", why: `New wording quotes numbers that aren't on the page: ${unseen.join(", ")}. Proposed: ${text}` };
  return { action: "publish", update: { verifiedOn: today, text, lines: hash } };
}

/** The checked date of a recipe: no newer than the oldest fact it shows, and never older than its hand check. */
export function checkedOn(handChecked: string, partDates: string[]): string {
  if (partDates.length === 0) return handChecked;
  const oldest = [...partDates].sort()[0];
  return oldest > handChecked ? oldest : handChecked;
}
