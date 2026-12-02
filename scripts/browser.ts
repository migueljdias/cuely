/**
 * Renders a page in a headless browser, for pricing and policy pages that fill in their
 * numbers with scripts (a country picker, a price calculator) so a plain fetch sees none.
 *
 * Used by the daily data jobs only as a fallback, after a plain fetch came back without the
 * numbers. Playwright is a dev dependency; the workflows install its Chromium. Where no browser
 * is installed (a laptop without it), renderPage returns null and the job carries on as before.
 */
import type { Browser } from "playwright";

const RENDER_TIMEOUT_MS = 45_000;
/** Extra time after the network goes quiet, for prices that animate or arrive late. */
const SETTLE_MS = 2_000;

let browser: Promise<Browser | null> | null = null;

function launch(): Promise<Browser | null> {
  browser ??= (async () => {
    try {
      const { chromium } = await import("playwright");
      return await chromium.launch();
    } catch (e) {
      console.error(`No headless browser available, so pages that need one stay unread: ${e instanceof Error ? e.message.split("\n")[0] : e}`);
      return null;
    }
  })();
  return browser;
}

/** The page's HTML after its scripts ran, or null when there is no browser or the page failed to load. */
export async function renderPage(url: string): Promise<string | null> {
  const b = await launch();
  if (!b) return null;
  const context = await b.newContext({ locale: "en-US", timezoneId: "America/New_York" });
  try {
    const page = await context.newPage();
    await page.goto(url, { waitUntil: "networkidle", timeout: RENDER_TIMEOUT_MS });
    await page.waitForTimeout(SETTLE_MS);
    return await page.content();
  } catch {
    return null;
  } finally {
    await context.close();
  }
}

export async function closeBrowser(): Promise<void> {
  const b = await browser;
  browser = null;
  await b?.close();
}
