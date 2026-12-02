import { describe, expect, it } from "vitest";
import {
  applyCatch, catchKey, checkedOn, decideCatch, dueToAsk, linesHash, numbersIn, relevantLines, type CatchProposal,
} from "@/freshness/catches";
import { dueForRecheck } from "@/freshness/facts";
import { handCatches, recipes, tools } from "@/catalog";

const TODAY = "2026-12-02";
const CATCH = "Vercel functions run at most 300 seconds on Hobby and 800 on Pro, so an agent loop inside a request fails on long tasks.";
const PAGE = [
  "Functions limitations",
  "Maximum duration: Hobby 300 seconds, Pro 800 seconds.",
  "Memory: up to 4 GB on Pro.",
  "Cookie settings",
];
const proposal = (over: Partial<CatchProposal>): CatchProposal => ({
  verdict: "holds", quote: "Maximum duration: Hobby 300 seconds, Pro 800 seconds.", text: "", note: "Still true.", ...over,
});

describe("relevant lines", () => {
  it("keeps lines that share a number or several words with the catch, not page chrome", () => {
    expect(relevantLines(CATCH, PAGE)).toEqual(["Maximum duration: Hobby 300 seconds, Pro 800 seconds."]);
  });

  it("matches numbers with or without thousands separators", () => {
    expect(numbersIn("$1,000 a month for 10,000 users")).toEqual(["1000", "10000"]);
    expect(relevantLines("Costs $1,000 a month", ["Starts at $1000/month"])).toHaveLength(1);
  });

  it("hashes the same lines the same way", () => {
    expect(linesHash(["a", "b"])).toBe(linesHash(["a", "b"]));
    expect(linesHash(["a", "b"])).not.toBe(linesHash(["a", "c"]));
  });
});

describe("deciding on a catch", () => {
  it("confirms a catch the page still supports, with today's date and the lines it was checked against", () => {
    expect(decideCatch(CATCH, proposal({}), PAGE, "h1", TODAY)).toEqual({ action: "confirm", update: { verifiedOn: TODAY, lines: "h1" } });
  });

  it("holds an answer whose quote isn't on the page", () => {
    const d = decideCatch(CATCH, proposal({ quote: "Hobby functions run up to 900 seconds." }), PAGE, "h1", TODAY);
    expect(d.action).toBe("hold");
  });

  it("publishes new wording whose new numbers are on the page", () => {
    const page = ["Maximum duration: Hobby 300 seconds, Pro 900 seconds."];
    const text = "Vercel functions run at most 300 seconds on Hobby and 900 on Pro, so an agent loop inside a request fails on long tasks.";
    const d = decideCatch(CATCH, proposal({ verdict: "update", quote: page[0], text }), page, "h2", TODAY);
    expect(d).toEqual({ action: "publish", update: { verifiedOn: TODAY, text, lines: "h2" } });
  });

  it("holds new wording that quotes a number the page doesn't show", () => {
    const text = "Vercel functions run at most 300 seconds on Hobby and 1200 on Pro.";
    const d = decideCatch(CATCH, proposal({ verdict: "update", text }), PAGE, "h2", TODAY);
    expect(d.action).toBe("hold");
  });

  it("accepts a short quote that is a number with its unit, and ignores spacing", () => {
    const page = ["Per seat", "$125/ea", "0.7%"];
    expect(decideCatch("Seats are $125 each", proposal({ quote: "$125 / ea" }), page, "h", TODAY).action).toBe("confirm");
    expect(decideCatch("Billing adds 0.7%", proposal({ quote: "0.7%" }), page, "h", TODAY).action).toBe("confirm");
    expect(decideCatch("x", proposal({ quote: "Per" }), page, "h", TODAY).action).toBe("hold");
  });

  it("holds when the model can't tell", () => {
    expect(decideCatch(CATCH, proposal({ verdict: "unsure", note: "Page only partly read." }), PAGE, "h", TODAY)).toEqual({ action: "hold", why: "Page only partly read." });
  });
});

describe("spacing out model calls", () => {
  it("asks daily while answers are confirmed, weekly after one is held", () => {
    expect(dueToAsk(undefined, TODAY)).toBe(true);
    expect(dueToAsk({ verifiedOn: "2026-12-01", askedOn: "2026-12-01" }, TODAY)).toBe(true);
    expect(dueToAsk({ verifiedOn: "2026-11-07", askedOn: "2026-12-01" }, TODAY)).toBe(false);
    expect(dueToAsk({ verifiedOn: "2026-11-07", askedOn: "2026-11-25" }, TODAY)).toBe(true);
    expect(dueToAsk({ verifiedOn: TODAY, askedOn: TODAY }, TODAY)).toBe(false);
    // A held catch whose wording or pages changed is asked again at once.
    expect(dueToAsk({ verifiedOn: "2026-11-07", askedOn: TODAY, askedWith: "a" }, TODAY, "b")).toBe(true);
    expect(dueToAsk({ verifiedOn: "2026-11-07", askedOn: TODAY, askedWith: "a" }, TODAY, "a")).toBe(false);
    expect(dueForRecheck({ verifiedOn: "2026-11-06", askedOn: "2026-11-30" }, TODAY)).toBe(false);
    expect(dueForRecheck({ verifiedOn: "2026-12-01", askedOn: "2026-12-01" }, TODAY)).toBe(true);
    expect(dueForRecheck(undefined, TODAY)).toBe(true);
  });
});

describe("dates that follow the facts", () => {
  it("lays a newer date and wording over a hand-written catch, never an older one", () => {
    const c = { text: "old", verifiedOn: "2026-11-07", source: "x" };
    expect(applyCatch(c, { verifiedOn: TODAY, text: "new" })).toEqual({ text: "new", verifiedOn: TODAY, source: "x" });
    expect(applyCatch(c, { verifiedOn: "2026-11-01" })).toBe(c);
    expect(applyCatch(c, undefined)).toBe(c);
  });

  it("dates a recipe by its oldest fact, never before its hand check", () => {
    expect(checkedOn("2026-11-07", ["2026-12-02", "2026-12-01"])).toBe("2026-12-01");
    expect(checkedOn("2026-11-20", ["2026-11-06", "2026-12-02"])).toBe("2026-11-20");
    expect(checkedOn("2026-11-20", [])).toBe("2026-11-20");
  });

  it("gives every recipe a date no older than its oldest tool or catch", () => {
    const toolDate = new Map(tools.map((t) => [t.slug, t.verifiedOn]));
    for (const r of recipes) {
      const parts = [...r.stack.map((s) => toolDate.get(s.tool)!), ...(r.catches ?? []).map((c) => c.verifiedOn)];
      expect(r.verifiedOn >= [...parts].sort()[0], r.slug).toBe(true);
    }
  });

  it("keys every hand-written catch uniquely, so each keeps its own date", () => {
    const keys = handCatches.map((c) => c.key);
    expect(new Set(keys).size).toBe(keys.length);
    expect(catchKey("ai-agent-app", "a")).not.toBe(catchKey("ai-agent-app", "b"));
  });
});
