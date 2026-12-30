// GENERATED FILE — DO NOT EDIT.
// Source of truth is registry/sources.yaml. Regenerate with `make gen`; `make check` fails
// if this file has drifted from the registry.
//
// Committed on purpose: these are public identifiers, and a clean checkout must build without
// running a generator first.

/** Every id that may appear as `source` on an event — sites and apps, deduplicated. */
export const SOURCE_IDS = [
  "agentboard",
  "airsignal",
  "akbuzat",
  "books",
  "carettafriends",
  "crewair",
  "currencypal",
  "dkim-check",
  "editor",
  "facealarm",
  "jawharpsynth",
  "kissmytask",
  "kubyz-breaker",
  "life2film",
  "live2play",
  "miralinka",
  "miralinka-marafon",
  "photosweep",
  "pocketmap",
  "promptwizard",
  "receiptbrain",
  "rustman",
  "rusty",
  "shikhans",
  "specbridge",
  "starlapse",
  "starlapse-site",
  "superduper-dsp",
  "superduperai",
  "superduperai-tr",
  "superfinans",
  "supervox",
  "swift-terminal",
  "turtle-careta",
  "visaphoto",
  "you2idea",
] as const;

/** Sites only, with the hostname used to match a site against its Cloudflare zone. */
export const SITES = [
  { id: "agentboard", name: "agentboard", host: "board.rustman.org", url: "https://board.rustman.org", open: true, retired: false, ga: "" },
  { id: "airsignal", name: "Air Signal", host: "airsignal.app", url: "https://airsignal.app", open: true, retired: false, ga: "" },
  { id: "akbuzat", name: "akbuzat", host: "akbuzat.net", url: "https://akbuzat.net", open: false, retired: true, ga: "" },
  { id: "books", name: "books", host: "books.superduperai.co", url: "https://books.superduperai.co", open: false, retired: false, ga: "" },
  { id: "carettafriends", name: "Caretta Friends", host: "app.carettafriends.com", url: "https://app.carettafriends.com", open: false, retired: false, ga: "" },
  { id: "dkim-check", name: "dkim-check", host: "check.superduperai.co", url: "https://check.superduperai.co", open: false, retired: false, ga: "" },
  { id: "editor", name: "editor", host: "editor.superduperai.co", url: "https://editor.superduperai.co", open: false, retired: true, ga: "" },
  { id: "facealarm", name: "facealarm", host: "face-alarm.com", url: "https://face-alarm.com", open: false, retired: false, ga: "" },
  { id: "kubyz-breaker", name: "KUBYZ BREAKER", host: "fortunto2.github.io", url: "https://fortunto2.github.io/kubyz-breaker", open: false, retired: false, ga: "" },
  { id: "life2film", name: "life2film", host: "life2film.com", url: "https://life2film.com", open: true, retired: false, ga: "397806603" },
  { id: "live2play", name: "live2play", host: "live2play.superduperai.co", url: "https://live2play.superduperai.co", open: true, retired: false, ga: "" },
  { id: "miralinka", name: "miralinka", host: "miralinka.com", url: "https://miralinka.com", open: false, retired: false, ga: "346749650" },
  { id: "miralinka-marafon", name: "miralinka-marafon", host: "marafon.miralinka.com", url: "https://marafon.miralinka.com", open: false, retired: false, ga: "" },
  { id: "pocketmap", name: "PocketMap", host: "fortunto2.github.io", url: "https://fortunto2.github.io/pocketmap-site", open: false, retired: false, ga: "" },
  { id: "promptwizard", name: "promptwizard", host: "prompt.superduperai.co", url: "https://prompt.superduperai.co", open: false, retired: false, ga: "" },
  { id: "rustman", name: "rustman", host: "rustman.org", url: "https://rustman.org", open: false, retired: false, ga: "" },
  { id: "rusty", name: "rusty", host: "rusty.superduperai.co", url: "https://rusty.superduperai.co", open: false, retired: false, ga: "" },
  { id: "shikhans", name: "Shikhans 3D", host: "shihans3d.com", url: "https://shihans3d.com", open: false, retired: false, ga: "" },
  { id: "starlapse-site", name: "StarLapse site", host: "starlapse.app", url: "https://starlapse.app", open: false, retired: false, ga: "" },
  { id: "superduperai", name: "superduperai", host: "superduperai.co", url: "https://superduperai.co", open: true, retired: false, ga: "" },
  { id: "superduperai-tr", name: "superduperai-tr", host: "superduperai.tr", url: "https://superduperai.tr", open: false, retired: false, ga: "" },
  { id: "turtle-careta", name: "Caretta Gazipaşa", host: "carettafriends.com", url: "https://carettafriends.com", open: false, retired: false, ga: "" },
  { id: "visaphoto", name: "VisaYes", host: "visayes.app", url: "https://visayes.app", open: true, retired: false, ga: "" },
  { id: "you2idea", name: "you2idea", host: "you2idea.com", url: "https://you2idea.com", open: false, retired: false, ga: "" },
] as const;

/** Apps with the id their store knows them by — what the daily store-report job iterates. */
export const APPS = [
  { id: "airsignal", platform: "ios", storeId: "6826939471", site: "airsignal" },
  { id: "carettafriends", platform: "android", storeId: "", site: "carettafriends" },
  { id: "carettafriends", platform: "ios", storeId: "6794324877", site: "carettafriends" },
  { id: "crewair", platform: "ios", storeId: "6826939226", site: null },
  { id: "currencypal", platform: "ios", storeId: "6759005730", site: null },
  { id: "facealarm", platform: "ios", storeId: "6758454962", site: "facealarm" },
  { id: "jawharpsynth", platform: "ios", storeId: "6758465213", site: null },
  { id: "kissmytask", platform: "ios", storeId: "6758514439", site: null },
  { id: "life2film", platform: "ios", storeId: "6761656888", site: "life2film" },
  { id: "live2play", platform: "ios", storeId: "6794370589", site: "live2play" },
  { id: "photosweep", platform: "ios", storeId: "6794369239", site: null },
  { id: "pocketmap", platform: "ios", storeId: "6829529271", site: "pocketmap" },
  { id: "receiptbrain", platform: "ios", storeId: "6759008528", site: null },
  { id: "specbridge", platform: "ios", storeId: "", site: null },
  { id: "starlapse", platform: "android", storeId: "", site: null },
  { id: "starlapse", platform: "ios", storeId: "6801191027", site: null },
  { id: "superduper-dsp", platform: "linux", storeId: "", site: null },
  { id: "superduper-dsp", platform: "macos", storeId: "", site: null },
  { id: "superduper-dsp", platform: "windows", storeId: "", site: null },
  { id: "superfinans", platform: "ios", storeId: "6759007613", site: null },
  { id: "supervox", platform: "macos", storeId: "", site: null },
  { id: "swift-terminal", platform: "ios", storeId: "6758515520", site: null },
] as const;

/** YouTube channels with `sync: true` — not event sources, so absent from SOURCE_IDS. The daily YouTube job iterates this. */
export const CHANNELS = [
  { id: "rust-starman", channelId: "UCnLgMfncEual0Z19MDlspCw", name: "Rust Starman", since: "2020-10-14" },
] as const;

/** Every marketing channel: how a visit is traced back to it (utm_source, referrer host) and what it promotes. */
export const MARKETING_CHANNELS: readonly {
  id: string; platform: string; name: string; utmSource: string; referrers: readonly string[]; products: readonly string[];
}[] = [
  { id: "ai-chatgpt", platform: "ai", name: "ChatGPT", utmSource: "chatgpt.com", referrers: ["chat.openai.com","chatgpt.com"], products: [] },
  { id: "ai-perplexity", platform: "ai", name: "Perplexity", utmSource: "perplexity", referrers: ["perplexity.ai","www.perplexity.ai"], products: [] },
  { id: "ig-life2film", platform: "instagram", name: "Instagram @life2film", utmSource: "ig", referrers: ["instagram.com","l.instagram.com","www.instagram.com"], products: ["life2film"] },
  { id: "linkedin-rustam", platform: "linkedin", name: "LinkedIn (Rustam)", utmSource: "linkedin", referrers: ["linkedin.com","lnkd.in","www.linkedin.com"], products: ["superduperai"] },
  { id: "mailroom-life2film", platform: "email", name: "Life2Film newsletter (Mailroom)", utmSource: "email", referrers: [], products: ["life2film"] },
  { id: "rust-starman", platform: "youtube", name: "Rust Starman", utmSource: "rust-starman", referrers: [], products: ["life2film","rustman"] },
  { id: "tg-deeplearning", platform: "telegram", name: "Generative AI (@deeplearning_ru)", utmSource: "tg_deeplearning", referrers: [], products: ["rustman","superduperai"] },
  { id: "tg-life2film", platform: "telegram", name: "@life2film (personal)", utmSource: "tg_life2film", referrers: [], products: ["life2film","rustman"] },
  { id: "tg-miralinka", platform: "telegram", name: "Алина в Турции (@miralinka_life)", utmSource: "tg_miralinka", referrers: [], products: ["miralinka"] },
  { id: "tg-superduperai", platform: "telegram", name: "SuperDuperAi (Telegram)", utmSource: "tg_superduperai", referrers: [], products: ["superduperai"] },
  { id: "x-life2film", platform: "x", name: "X @life2film", utmSource: "x", referrers: ["t.co","x.com"], products: ["life2film","superduperai"] },
  { id: "yt-life2film", platform: "youtube", name: "Life2Film", utmSource: "yt-life2film", referrers: [], products: ["life2film"] },
  { id: "yt-starlapse", platform: "youtube", name: "Starlapse", utmSource: "yt-starlapse", referrers: [], products: ["starlapse"] },
  { id: "yt-superduperai", platform: "youtube", name: "SuperDuperAI", utmSource: "yt-superduperai", referrers: [], products: ["superduperai"] },
  { id: "yt-superduperstartup", platform: "youtube", name: "SuperDuperStartup", utmSource: "yt-superduperstartup", referrers: [], products: ["rustman","superduperai"] },
  { id: "yt-superrustyai", platform: "youtube", name: "SuperRustyAI", utmSource: "yt-superrustyai", referrers: [], products: ["rustman","superduperai"] },
];

/**
 * Числовые размерности со своим double-слотом, В ПОРЯДКЕ ПОЗИЦИЙ: первая — double2, и так далее.
 * Массив только дополняется; `check` сравнивает его с реестром и падает на перестановке.
 */
export const METRICS: readonly string[] = [
  "days_since_first",
  "items_total",
  "content_seconds",
  "render_seconds",
];
