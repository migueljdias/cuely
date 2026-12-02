/**
 * Catches: the facts that change a plan for a whole kind of product, not for one
 * tool. Each one names the page it was read from and the date. They are shown at
 * the top of an answer when the product's profile triggers them (src/engine/profile.ts).
 */
export interface Catch {
  id: string;
  /** Profile flag that triggers it. */
  when: "mobile_paid" | "mobile" | "mobile_social_login" | "marketplace" | "in_person" | "ai" | "rag" | "usage_billing" | "internal" | "internal_workspace" | "realtime" | "game" | "health_data" | "sms";
  text: string;
  source: string;
  /** Further pages the catch draws on (another vendor's price, a limits page); checked with the first. */
  alsoFrom?: string[];
  verifiedOn: string;
  /**
   * Phone apps only: "native_ios" for an iPhone app in Swift with no Android build,
   * "cross_platform" for apps that ship on both stores. Absent means both.
   */
  platforms?: "native_ios" | "cross_platform";
}

const V = "2026-11-07";

export const CATCHES: Catch[] = [
  {
    id: "hipaa-baa",
    when: "health_data",
    text: "If the product handles patient information for a US healthcare provider or insurer, HIPAA applies: each vendor that stores or processes that information needs a signed business associate agreement (BAA) with you before any of it goes in. Check the BAA line on every pick below.",
    source: "https://www.hhs.gov/hipaa/for-professionals/privacy/guidance/business-associates/index.html",
    verifiedOn: "2026-11-12",
  },
  {
    id: "ios-in-app-purchase",
    when: "mobile_paid",
    text: "Apple requires in-app purchase to unlock subscriptions or features inside an iOS app (App Review Guideline 3.1.1), so Stripe checkout inside the app gets rejected. US storefront apps may also add a button or link to buy on the web (3.1.1(a)).",
    source: "https://developer.apple.com/app-store/review/guidelines/",
    verifiedOn: V,
  },
  {
    id: "store-fees",
    when: "mobile_paid",
    text: "The stores take a cut of in-app revenue: Apple 15% under the Small Business Program (up to $1M in proceeds a year), Google Play 10% + 5% billing fee on auto-renewing subscriptions for the first $1M in the US, EEA and UK.",
    source: "https://support.google.com/googleplay/android-developer/answer/112622",
    verifiedOn: V,
    platforms: "cross_platform",
  },
  {
    id: "app-store-fees",
    when: "mobile_paid",
    text: "Apple takes 15% of paid apps and in-app purchases under the App Store Small Business Program, for developers new to the store or with up to $1M in proceeds the prior calendar year; above that the standard rate applies.",
    source: "https://developer.apple.com/app-store/small-business-program/",
    verifiedOn: "2026-11-18",
    platforms: "native_ios",
  },
  {
    id: "store-accounts",
    when: "mobile",
    text: "Store accounts cost $99 a year for the Apple Developer Program and $25 once for Google Play.",
    source: "https://developer.apple.com/programs/",
    alsoFrom: ["https://support.google.com/googleplay/android-developer/answer/6112435"],
    verifiedOn: V,
    platforms: "cross_platform",
  },
  {
    id: "ios-sdk-minimum",
    when: "mobile",
    text: "Since April 28, 2026, App Store Connect only accepts builds made with Xcode 26 or later and the iOS 26 SDK, so a Swift app needs a current Mac and Xcode (or Xcode Cloud). The Apple Developer Program is $99 a year.",
    source: "https://developer.apple.com/news/upcoming-requirements/",
    alsoFrom: ["https://developer.apple.com/programs/"],
    verifiedOn: "2026-11-18",
    platforms: "native_ios",
  },
  {
    id: "sign-in-with-apple",
    when: "mobile_social_login",
    text: "If the iOS app offers Google or another social login, it must also offer an equivalent private login option such as Sign in with Apple (Guideline 4.8).",
    source: "https://developer.apple.com/app-store/review/guidelines/",
    verifiedOn: V,
  },
  {
    id: "connect-pricing",
    when: "marketplace",
    text: "Use Stripe Connect to split each payment, keep your cut and pay providers out. If Stripe bills providers' fees directly there are no extra account or payout fees; if you handle pricing it's $2 per monthly active provider plus 0.25% + 25¢ per payout.",
    source: "https://stripe.com/connect/pricing",
    verifiedOn: V,
  },
  {
    id: "background-checks",
    when: "in_person",
    text: "Connect verifies providers' identity, but background checks for people who go into homes are separate: Checkr Basic starts at $29.99 per report plus pass-through fees.",
    source: "https://checkr.com/pricing",
    verifiedOn: V,
  },
  {
    id: "token-cost",
    when: "ai",
    text: "Tokens are the bill that grows with users. At 50 questions per user a month (200M input and 25M output tokens at 1,000 users), Claude Sonnet 5.5 at $2 and $10 per million tokens costs about $650 a month, and Haiku 5.5 at $0.10 and $0.50 about $33. Send easy questions to the small model and cap usage per account.",
    source: "https://platform.claude.com/docs/en/about-claude/pricing",
    verifiedOn: V,
  },
  {
    id: "rag-ingest",
    when: "rag",
    text: "Turning PDFs into text is a separate step: LlamaParse basic parsing is as low as 1 credit a page, with 10,000 free credits a month, then $1.50 per 1,000. Embeddings are cheap: voyage-4 is $0.06 per million tokens and the first 200M are free. Filter every vector query by customer.",
    source: "https://www.llamaindex.ai/pricing",
    verifiedOn: V,
  },
  {
    id: "meter-usage",
    when: "usage_billing",
    text: "Record usage in your own database and send it to Stripe's Meters API, which is included in Billing pricing (0.7% of billing volume) up to 100M events a month.",
    source: "https://stripe.com/billing/pricing",
    verifiedOn: V,
  },
  {
    id: "internal-dont-build",
    when: "internal",
    text: "For a small staff tool, a builder usually beats a custom app: someone has to host, fix and update custom code. Build only if the builders can't do the logic you need.",
    source: "https://retool.com/pricing",
    verifiedOn: V,
  },
  {
    id: "appsheet-in-workspace",
    when: "internal_workspace",
    text: "AppSheet Core is included in most paid Google Workspace plans and reads your Sheets directly; check your plan in the admin console. You can test with up to 10 users free.",
    source: "https://about.appsheet.com/pricing/",
    verifiedOn: V,
  },
  {
    id: "realtime-free-limits",
    when: "realtime",
    text: "Live features have their own limits: Liveblocks Free allows 500 monthly active rooms and 10 people per room at once; bigger sessions need Pro ($25/month billed annually).",
    source: "https://liveblocks.io/pricing",
    verifiedOn: V,
  },
  {
    id: "game-free-plans-stop",
    when: "game",
    text: "Free plans stop hard on a viral day: Cloudflare Workers Free returns error 1027 after 100,000 requests a day, and on Vercel Hobby going over the included 1M CDN requests a month means waiting 30 days. Move to Workers Paid ($5/month) or Vercel Pro ($20/month) before you share the game.",
    source: "https://developers.cloudflare.com/workers/platform/limits/",
    verifiedOn: "2026-11-09",
  },
  {
    id: "game-count-in-redis",
    when: "game",
    text: "Count votes in Redis, not with a database count on every view: Upstash runs up to 10,000 commands a second on every plan, with 500K a month free and $0.20 per 100K after, so set its budget cap. Cloudflare KV can't count votes: it allows 1 write per second to the same key.",
    source: "https://upstash.com/pricing/redis",
    verifiedOn: "2026-11-09",
  },
  {
    id: "game-poll-dont-push",
    when: "game",
    text: "Show live percentages by polling one cached results endpoint every few seconds instead of a realtime service: Supabase Realtime Free allows 200 concurrent connections, Ably Free 500 monthly users and Pusher's Sandbox 100 connections, and a viral day passes those in minutes.",
    source: "https://supabase.com/pricing",
    verifiedOn: "2026-11-09",
  },
  {
    id: "sms-10dlc",
    when: "sms",
    text: "Texts to US phones from a normal 10-digit number must go through a registered A2P 10DLC campaign, or carriers block them. Register before launch: Twilio lists a $4.50 one-time brand fee (low volume), a $15 campaign vetting fee and $1.50 to $10 a month per campaign. Toll-free numbers need their own verification.",
    source: "https://www.twilio.com/en-us/sms/pricing/us",
    // help.twilio.com renders its articles with scripts; the same article is plain text on the old support host.
    alsoFrom: ["https://support.twilio.com/hc/en-us/articles/1260803965530"],
    verifiedOn: "2026-11-20",
  },
  {
    id: "sms-carrier-fees",
    when: "sms",
    text: "US carriers add their own fee to every text on top of the provider's rate, for example $0.0035 on AT&T and $0.0045 on T-Mobile, so budget roughly double the advertised per-text price for low-cost providers.",
    source: "https://telnyx.com/pricing/messaging",
    verifiedOn: "2026-11-20",
  },
];
