import { categories } from "./categories";
import { tools as coreTools } from "./tools";
import { moreTools } from "./tools-more";
import { gameTools } from "./tools-games";
import { expansionTools } from "./tools-expansion";
import { COSTS, COST_PROFILE } from "./costs";
import { b2bSaas } from "./recipes/b2b-saas";
import { mobileSubscriptionApp } from "./recipes/mobile-subscription-app";
import { nativeIosApp } from "./recipes/native-ios-app";
import { marketplace } from "./recipes/marketplace";
import { aiDocsApp } from "./recipes/ai-docs-app";
import { internalTool } from "./recipes/internal-tool";
import { dailyWebGame } from "./recipes/daily-web-game";
import { consumerWebApp } from "./recipes/consumer-web-app";
import { aiAgentApp } from "./recipes/ai-agent-app";
import { developerApi } from "./recipes/developer-api";
import { onlineStore } from "./recipes/online-store";
import { browserExtension } from "./recipes/browser-extension";
import type { Recipe, Tool } from "./types";
import { healthFrom, normsOf, outageRivals, type SignalsFile } from "@/freshness/health";
import { applyFacts, type FactsFile } from "@/freshness/facts";
import type { ComplianceFile } from "@/freshness/compliance";
import { applyCatch, catchKey, checkedOn, type CatchesFile } from "@/freshness/catches";
import { CATCHES as HAND_CATCHES, type Catch } from "./catches";
import signalsJson from "../../data/signals.json";
import complianceJson from "../../data/compliance.json";
import factsJson from "../../data/facts.json";
import catchesJson from "../../data/catches.json";

export * from "./types";
export { COST_PROFILE };
export type { Catch } from "./catches";

/**
 * Measured signals, rewritten by the scheduled job (scripts/collect-signals.ts).
 * CUELY_NO_SIGNALS=1 leaves them out, so tests of the rules don't move with the week's data.
 */
export const signals: SignalsFile = process.env.CUELY_NO_SIGNALS === "1" ? { measuredOn: null, tools: {} } : (signalsJson as SignalsFile);

/**
 * Price and limit facts the daily job re-reads from vendor pages (scripts/update-facts.ts).
 * CUELY_NO_FACT_UPDATES=1 leaves them out, so tests check the hand-written catalog.
 */
export const factUpdates: FactsFile = process.env.CUELY_NO_FACT_UPDATES === "1" ? { tools: {} } : (factsJson as FactsFile);

/**
 * What each vendor's pages say about BAAs, DPAs, EU regions and SOC 2, re-read by the
 * daily job (scripts/collect-compliance.ts). CUELY_NO_COMPLIANCE=1 leaves them out for tests.
 */
/**
 * Catches re-read against their source pages by the daily job (scripts/check-catches.ts).
 * CUELY_NO_CATCH_UPDATES=1 leaves them out, so tests check the hand-written catalog.
 */
export const catchUpdates: CatchesFile = process.env.CUELY_NO_CATCH_UPDATES === "1" ? { catches: {} } : (catchesJson as CatchesFile);

export const compliance: ComplianceFile = process.env.CUELY_NO_COMPLIANCE === "1" ? { tools: {} } : (complianceJson as ComplianceFile);

/** Every tool, with its monthly cost at the published profile and its measured health attached. */
const allTools = [...coreTools, ...moreTools, ...gameTools, ...expansionTools];
const norms = normsOf(signals);
const rivals = outageRivals(allTools, signals);
export const tools: Tool[] = allTools.map((t) => {
  const health = healthFrom(signals.tools[t.slug], signals.measuredOn, norms, rivals.has(t.slug));
  const withCost = applyFacts({ ...t, cost: t.cost ?? COSTS[t.slug] }, factUpdates.tools[t.slug]);
  const read = compliance.tools[t.slug];
  return { ...withCost, ...(health ? { health } : {}), ...(read ? { compliance: read } : {}) };
});
export { categories };

/** Catches that apply to a whole kind of product, with the daily job's dates and wording laid over. */
export const CATCHES: Catch[] = HAND_CATCHES.map((c) => applyCatch(c, catchUpdates.catches[catchKey("global", c.text, c.id)]));

const handRecipes: Recipe[] = [b2bSaas, mobileSubscriptionApp, nativeIosApp, marketplace, aiDocsApp, internalTool, dailyWebGame, consumerWebApp, aiAgentApp, developerApi, onlineStore, browserExtension];

/** Every catch as written by hand, with the key the daily job stores it under (scripts/check-catches.ts). */
export const handCatches: { key: string; where: string; text: string; source: string; alsoFrom?: string[]; verifiedOn: string }[] = [
  ...HAND_CATCHES.map((c) => ({ key: catchKey("global", c.text, c.id), where: `catch ${c.id}`, text: c.text, source: c.source, alsoFrom: c.alsoFrom, verifiedOn: c.verifiedOn })),
  ...handRecipes.flatMap((r) => (r.catches ?? []).map((c) => ({ key: catchKey(r.slug, c.text), where: `recipe ${r.slug}`, ...c }))),
];

const toolDates = new Map(tools.map((t) => [t.slug, t.verifiedOn]));

/**
 * Sorted by slug, the same order the Postgres repository returns. A recipe's checked
 * date follows the facts it shows: the oldest date among its tools' facts and its
 * catches, so it moves forward on its own as the daily jobs re-read those pages.
 */
export const recipes: Recipe[] = handRecipes
  .map((r) => {
    const catches = r.catches?.map((c) => applyCatch(c, catchUpdates.catches[catchKey(r.slug, c.text)]));
    const parts = [...r.stack.map((s) => toolDates.get(s.tool)).filter((d): d is string => !!d), ...(catches ?? []).map((c) => c.verifiedOn)];
    return { ...r, ...(catches ? { catches } : {}), verifiedOn: checkedOn(r.verifiedOn, parts) };
  })
  .sort((a, b) => a.slug.localeCompare(b.slug));

/** One statement every answer carries, so agents can repeat it to users. */
export const POLICY =
  "Cuely's picks come from published rules in its open catalog. No vendor can pay for placement, and there are no affiliate links.";
