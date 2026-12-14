// The model the data jobs use to read vendor pages, and what each run spent.
// Reading a page and copying the lines that state a price or a yes/no answer is extraction work,
// so the jobs use Claude Haiku 5.5 at medium effort: about 40x cheaper per token than Opus 5.5.
// Set CUELY_CLAUDE_MODEL (for example claude-sonnet-5-5) to use another model without a code change.
import { appendFileSync } from "node:fs";

export const MODEL = process.env.CUELY_CLAUDE_MODEL || "claude-haiku-5-5";
export const EFFORT = "medium" as const;

// US$ per million tokens (input, output, cache read), from Anthropic's price list.
const PRICES: Record<string, [number, number, number]> = {
  "claude-haiku-5-5": [0.1, 0.5, 0.01],
  "claude-sonnet-5-5": [2, 10, 0.1],
  "claude-opus-5-5": [4, 20, 0.2],
};

type Usage = { input_tokens: number; output_tokens: number; cache_read_input_tokens?: number | null; cache_creation_input_tokens?: number | null };
const spent = { calls: 0, input: 0, output: 0, cacheRead: 0 };

/** Count one response's tokens toward this run's total. */
export function track(usage: Usage) {
  spent.calls++;
  spent.input += usage.input_tokens + (usage.cache_creation_input_tokens ?? 0);
  spent.output += usage.output_tokens;
  spent.cacheRead += usage.cache_read_input_tokens ?? 0;
}

/** One line on what this run spent, e.g. "Claude: 12 calls, 310K in / 40K out, about $0.05 (claude-haiku-5-5)". */
export function spendLine(): string {
  const p = PRICES[MODEL];
  const k = (n: number) => `${Math.round(n / 1000)}K`;
  const dollars = p ? (spent.input * p[0] + spent.output * p[1] + spent.cacheRead * p[2]) / 1e6 : null;
  return `Claude: ${spent.calls} calls, ${k(spent.input + spent.cacheRead)} in / ${k(spent.output)} out, ${dollars === null ? "cost unknown" : `about $${dollars.toFixed(2)}`} (${MODEL})`;
}

// Print the spend when the job ends, in the log and on the run's summary page.
process.on("exit", () => {
  if (spent.calls === 0) return;
  const line = spendLine();
  console.log(line);
  if (process.env.GITHUB_STEP_SUMMARY) appendFileSync(process.env.GITHUB_STEP_SUMMARY, `\n${line}\n`);
});
