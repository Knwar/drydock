/**
 * Every piece of written copy the Projects module drafts, with the store's hard limits and the rules a draft must
 * pass before you can approve it. Limits from Apple's "Platform version information", Play's metadata policy,
 * Product Hunt's and HN's own pages (see reports/App release and launch pipeline.md).
 */

export type Unit = "chars" | "bytes" | "graphemes" | "x";
export type CopyKind = keyof typeof COPY_KINDS;

type KindDef = {
  label: string;
  group: "Project" | "App Store" | "Google Play" | "Store forms" | "Screenshots" | "Social" | "Launch" | "Outreach" | "Website" | "Reviews";
  /** several approved at once (one per keyword, outlet, subreddit, review), each told apart by its brief */
  many?: boolean;
  /** the writers get the data inventory (SDKs and the data they collect) */
  inventory?: boolean;
  /** "claude": Claude writes it from scratch (no ChatGPT draft) and it waits until Claude is set up */
  writer?: "claude";
  max?: number;
  min?: number;
  unit?: Unit;
  /** extra guidance for the writers */
  guide: string;
  /** one piece per release (release notes) rather than per project */
  perRelease?: boolean;
  /** no store/site rules apply to long-form text (policies, posts) beyond the guide */
  long?: boolean;
  /** which store's word rules apply */
  rules?: "apple" | "play";
};

export const COPY_KINDS = {
  // The project's own words: reused on knwar.com, in directories, the GitHub "About" and as facts for every other draft.
  tagline: { label: "Tagline", group: "Project", max: 60, min: 3, writer: "claude", guide: "One short line: what it is or what it does for someone, said the way you'd say it out loud. Not a slogan, no colon-split ('X: Y'), no 'your … companion'." },
  "short-description": { label: "Short description", group: "Project", max: 160, min: 20, writer: "claude", guide: "One or two plain sentences: what it does and who it's for. Works as a meta description, a directory blurb or the GitHub About line." },
  description: { label: "Description", group: "Project", max: 2000, min: 100, writer: "claude", guide: "Three or four short paragraphs: what it is, what you actually do with it (concrete examples), what's different, and why it was made. Specifics over adjectives. Plain text." },
  "asc-name": { label: "App Store name", group: "App Store", max: 30, min: 2, rules: "apple", guide: "The app's name, optionally with a short descriptor after a dash or colon." },
  "asc-subtitle": { label: "App Store subtitle", group: "App Store", max: 30, rules: "apple", guide: "What the app does in a few words. Don't repeat the name. Searchable, so use a real keyword." },
  "asc-promo": { label: "Promotional text", group: "App Store", max: 170, rules: "apple", guide: "Above the description; can change without a new version. Lead with what's new or the main benefit." },
  "asc-description": { label: "App Store description", group: "App Store", max: 4000, rules: "apple", guide: "Plain text, short paragraphs and simple dash lists. First 3 lines matter most. No keyword stuffing." },
  "asc-keywords": { label: "App Store keywords", group: "App Store", max: 100, unit: "bytes", rules: "apple", guide: "Comma-separated, no spaces after commas, singular forms, no words already in the name or subtitle, no competitor or other app names, no 'app'." },
  "asc-whats-new": { label: "What's New (App Store)", group: "App Store", max: 4000, rules: "apple", perRelease: true, guide: "What changed for the user in this version. Short, concrete, no internal names. Not allowed on version 1.0." },
  "asc-review-notes": { label: "App Review notes", group: "App Store", max: 4000, unit: "bytes", rules: "apple", perRelease: true, guide: "For Apple's reviewer, in English: how to sign in and reach each feature, step by step (numbered), how to test paid features, anything non-obvious. Write [DEMO ACCOUNT] where the user name and password go; never write a user name or password." },
  "play-app-access": { label: "Play sign-in instructions", group: "Google Play", max: 4000, rules: "play", perRelease: true, guide: "For Google's reviewer, in English: how to sign in, step by step, and how to reach each restricted feature. Write [DEMO ACCOUNT] where the user name and password go; never write a user name or password. Reusable credentials, no expiry, no location limit; if sign-in uses a one-time code, say how the reviewer gets past it." },
  "testflight-what-to-test": { label: "TestFlight: What to Test", group: "App Store", max: 4000, rules: "apple", perRelease: true, guide: "For testers: what changed and what to try." },
  "play-title": { label: "Play title", group: "Google Play", max: 30, rules: "play", guide: "App name; no emoji, no ranking or price words. No award or ranking words, no all-capitals words unless the brand is written that way, no quotes from users." },
  "play-short": { label: "Play short description", group: "Google Play", max: 80, rules: "play", guide: "One line on what it does. No emoji, superlatives, prices or calls to action. No award or ranking words, no all-capitals words unless the brand is written that way, no quotes from users." },
  "play-full": { label: "Play full description", group: "Google Play", max: 4000, rules: "play", guide: "Plain text, short paragraphs. No keyword stuffing, no user testimonials, no ranking claims. No award or ranking words, no all-capitals words unless the brand is written that way, no quotes from users." },
  "play-notes": { label: "Play release notes", group: "Google Play", max: 500, rules: "play", perRelease: true, guide: "What changed for the user, per language, max 500 characters." },
  "asc-cpp": { label: "Custom product page promo text", group: "App Store", max: 170, many: true, rules: "apple", guide: "Promotional text for a custom product page aimed at one search keyword (in the notes). Speak to what someone searching that word wants; it must still describe this app honestly." },
  "asc-event": { label: "In-app event", group: "App Store", max: 260, rules: "apple", guide: "An In-App Event card for a real update or event (from the notes or the changelog). Exactly three lines: 'Name: …' (up to 30 characters), 'Short description: …' (up to 50), 'Long description: …' (up to 120). No prices, no 'download now'." },
  "keyword-ideas": { label: "Keyword ideas", group: "App Store", long: true, guide: "Search terms people would type to find this app, one per line, most likely first: 20–40 single words and two-word phrases, singular forms, no competitor or brand names. After the list, a short note on which belong in the 100-byte keyword field and which suit a custom product page." },
  "play-key-features": { label: "Key features block", group: "Google Play", max: 1200, rules: "play", guide: "A plain list to paste at the end of the Play full description, headed 'Key features': 4–8 lines, each one concrete thing you can do in the app. Play's AI search answers from it." },
  "play-csl": { label: "Custom store listing short description", group: "Google Play", max: 80, many: true, rules: "play", guide: "The short description for a Play custom store listing aimed at one search keyword (in the notes). One line, no emoji, superlatives, prices or calls to action." },
  "privacy-answers": { label: "App Privacy and Data safety answers", group: "Store forms", long: true, inventory: true, guide: "Answers for Apple's App Privacy questionnaire and Play's Data safety form, built ONLY from the data inventory: for each data type collected, whether it's linked to the user, used for tracking, its purposes, whether it's shared, optional or required, encrypted in transit, and whether users can request deletion. Two sections (Apple, Play), in the forms' own wording, Markdown. Mark anything the inventory doesn't settle with [CHECK]. Must agree with the privacy policy." },
  "age-rating-answers": { label: "Age rating answers", group: "Store forms", long: true, guide: "Answers for Apple's age rating questionnaire (including the social media question: user-to-user messaging, feeds, public profiles) and Google's IARC questionnaire, each answer with a one-line reason from what the app does. Markdown. Mark uncertain ones [CHECK]." },
  "accessibility-labels": { label: "Accessibility Nutrition Labels", group: "Store forms", long: true, guide: "Which of Apple's Accessibility Nutrition Labels the app can honestly claim per device (VoiceOver, Voice Control, Larger Text, Dark Interface, Differentiate Without Color, Sufficient Contrast, Reduced Motion, Captions, Audio Descriptions), and a checklist to verify each in the app before claiming it: every common task must work with the feature. Markdown; default to 'don't claim yet' when unsure." },
  "play-production-answers": { label: "Play production access answers", group: "Store forms", long: true, guide: "Answers for Google Play's production access application after the closed test: how testers were recruited, how they used the app, what feedback came in, what changed because of it, how you know it's ready. Only from the developer's notes and the tester log; mark gaps [CHECK]." },
  "closed-test-recruit": { label: "Closed test invitation", group: "Launch", max: 1000, guide: "A short invitation to join the Play closed test: what the app is, what testers do (stay opted in 14 days and actually use it), how to join (link placeholder [OPT-IN LINK]), what they get. Honest, no incentives for reviews." },
  "press-pitch": { label: "Press pitch email", group: "Outreach", max: 1000, many: true, guide: "A personal pitch to one writer or newsletter (named in the notes), under 150 words: subject line on the first line, then why it fits what they cover, what the app does in one or two sentences, what's new or different, launch date or embargo, a link placeholder for the press kit [PRESS KIT LINK] and an offer of a code. No attachments, no hype." },
  "press-followup": { label: "Press follow-up email", group: "Outreach", max: 600, many: true, guide: "One short follow-up, about five working days after the pitch to the same person (in the notes): one new fact or angle, no guilt-tripping. Subject line on the first line." },
  "creator-kit": { label: "Creator kit", group: "Outreach", long: true, guide: "A one-page brief for a YouTuber or creator: what the app is, three things worth showing on screen, honest limits, how to redeem their code (offer code or promo code placeholder [CODE]), the link [LINK], and that they're free to say what they think. Markdown." },
  "email-waitlist": { label: "Waitlist welcome email", group: "Outreach", long: true, guide: "The email someone gets after joining the waitlist: thanks, what the app is, roughly when it launches, one question to reply to. Subject line on the first line. Short." },
  "email-launch": { label: "Launch email", group: "Outreach", long: true, guide: "The launch-day email to the waitlist: it's out, one sentence on what it does, one link [LINK], what feedback you want. Subject line on the first line. Short; one call to action." },
  "email-update": { label: "Update email", group: "Outreach", long: true, perRelease: true, guide: "An email for a notable release: what changed for the reader, from the changelog, one link [LINK]. Subject line on the first line. Short." },
  "video-script": { label: "App preview video script", group: "Outreach", long: true, guide: "A 15–30 second App Store preview / Play promo video plan: a shot list with seconds, what's on screen (real app screens only, captured on device), the caption text for each shot (it autoplays muted), and the order. The first 3 seconds show the main thing the app does. Markdown table." },
  "short-video-script": { label: "Short vertical video script", group: "Outreach", long: true, many: true, guide: "A 15–40 second vertical video or photo-slideshow script for TikTok, Reels or Shorts around one idea (in the notes): a hook line for the first second, 4–7 beats with on-screen text, and an honest ending that names the app once. No fake reactions or claims." },
  caption: { label: "Screenshot headline", group: "Screenshots", max: 32, guide: "2–5 words on the benefit this screen shows. Title case not needed. No period." },
  "caption-sub": { label: "Screenshot subline", group: "Screenshots", max: 60, guide: "Optional short line under the headline that adds a concrete detail." },
  "social-bluesky": { label: "Bluesky post", group: "Social", max: 300, unit: "graphemes", guide: "Conversational, first person, one link at most." },
  "social-mastodon": { label: "Mastodon post", group: "Social", max: 500, guide: "Conversational, first person, a couple of relevant hashtags at the end at most." },
  "social-threads": { label: "Threads post", group: "Social", max: 500, guide: "Conversational, first person." },
  "social-linkedin": { label: "LinkedIn post", group: "Social", max: 3000, guide: "What you built and why, what you learnt; short paragraphs; no hashtag walls." },
  "social-x": { label: "X post", group: "Social", max: 280, unit: "x", guide: "One idea, one link. Links count as 23 characters." },
  "ph-tagline": { label: "Product Hunt tagline", group: "Launch", max: 60, guide: "What it is, plainly. No 'the best' or 'revolutionary'." },
  "ph-description": { label: "Product Hunt description", group: "Launch", max: 500, guide: "What it does, who it's for, what's different." },
  "ph-comment": { label: "Product Hunt maker comment", group: "Launch", max: 5000, guide: "Personal: why you built it, what's in it, what you'd like feedback on. Never ask for upvotes." },
  "hn-title": { label: "Show HN title", group: "Launch", max: 80, guide: "Starts with 'Show HN: ', then name and a plain description. No hype, no exclamation marks." },
  "hn-comment": { label: "Show HN first comment", group: "Launch", max: 4000, guide: "Plain, technical, honest about limits. Explain how it works and what you want feedback on. Never ask for upvotes." },
  "reddit-post": { label: "Reddit post", group: "Launch", max: 40000, many: true, guide: "Written for this subreddit's readers, value first, follow its self-promotion rules. Title on the first line." },
  "directory-blurb": { label: "Directory listing", group: "Launch", max: 160, guide: "One or two sentences for launch directories (DevHunt, Uneed, BetaList…)." },
  "apple-nomination": { label: "App Store featuring nomination", group: "Launch", max: 4000, guide: "For Apple's editors: what's new or notable, why it matters, which Apple tech it uses, launch date, regions." },
  "play-featuring": { label: "Google Play featuring form", group: "Launch", max: 4000, guide: "For Play's editors: what it is, what's special, launch plans, quality (vitals), markets." },
  "press-kit": { label: "Press kit text", group: "Website", long: true, guide: "Short and long description, key facts (platforms, price, launch date), features, contact. Markdown." },
  "log-post": { label: "Log post (knwar.com)", group: "Website", long: true, guide: "A post for the knwar.com logs: what launched or changed, why, what you learnt. Markdown." },
  "page-delete-account": { label: "Account deletion page", group: "Website", long: true, inventory: true, guide: "The /delete-account page both stores require for apps with sign-in: the app's and developer's name at the top, the steps to delete the account in the app (and a way to request it by email if the app is gone), what gets deleted, what is kept, why and for how long. Markdown. Only from the data inventory and the notes; mark guesses [CHECK]." },
  "page-support": { label: "Support page", group: "Website", long: true, guide: "The support page the App Store requires: how to get help (contact email placeholder [SUPPORT EMAIL]), answers to the five questions people are most likely to ask (from what the app does), how to report a bug, and the app's version and platforms. Markdown." },
  "page-terms": { label: "Terms of use", group: "Website", long: true, guide: "Plain-language terms of use for a small indie app: who provides it, acceptable use, accounts, purchases and refunds (pointing to the store's refund process if there are purchases), user content if any, disclaimers and liability limits in plain words, changes, contact. Markdown. Mark anything legal-specific or jurisdiction-specific [CHECK]; it's a draft for review, not legal advice." },
  "privacy-policy": { label: "Privacy policy", group: "Website", long: true, inventory: true, guide: "Plain-language privacy policy based ONLY on the data inventory given: what is collected, why, which third parties (SDKs), retention, deletion, contact. Markdown. Mark anything you had to assume with [CHECK]." },
  "review-reply-apple": { label: "Reply to an App Store review", group: "Reviews", max: 5970, many: true, guide: "Thank them, address the specific point, say what you'll do or how to get help. No defensiveness. Short." },
  "review-reply-play": { label: "Reply to a Play review", group: "Reviews", max: 350, many: true, guide: "Thank them, address the specific point, short. Max 350 characters." },
} satisfies Record<string, KindDef>;

export function kindDef(kind: string): KindDef {
  const d = (COPY_KINDS as Record<string, KindDef>)[kind];
  if (!d) throw new Error(`Unknown copy kind: ${kind}`);
  return d;
}

const segmenter = new Intl.Segmenter("en", { granularity: "grapheme" });

export function measure(text: string, unit: Unit = "chars"): number {
  if (unit === "bytes") return new TextEncoder().encode(text).length;
  if (unit === "graphemes") return [...segmenter.segment(text)].length;
  if (unit === "x") {
    // X counts every link as 23; close enough to twitter-text's weighting for our checks
    const urls = text.match(/https?:\/\/\S+/g) ?? [];
    return [...text.replace(/https?:\/\/\S+/g, "")].length + urls.length * 23;
  }
  return [...text].length;
}

/** Stock phrasing that makes copy sound machine-written. Warned about, not blocked. */
export const STOCK_PHRASES = [
  "seamless", "seamlessly", "unlock", "elevate", "empower", "revolutionize", "revolutionise", "game-changer", "game changer",
  "effortless", "effortlessly", "in today's", "dive in", "dive into", "supercharge", "harness", "leverage", "cutting-edge",
  "next-level", "robust", "unleash", "streamline", "delve", "embark", "tapestry", "elevating", "look no further",
  "whether you're", "say goodbye to", "take your", "to the next level", "all-in-one", "transform the way",
  "game-changing", "ultimate", "your go-to", "companion", "journey", "at your fingertips", "on the go", "with ease",
  "like never before", "peace of mind", "boost your productivity", "stay organized", "crafted", "thoughtfully",
  "beautifully designed", "intuitive", "simple yet powerful", "designed to help", "designed for", "experience the",
  "discover the", "meticulously", "a breeze", "hassle-free", "in one place", "everything you need",
];

/** Sentence shapes that read as machine-written, whatever the words. Warned about; Claude-written kinds get a fix pass. */
const AI_TELLS: { re: RegExp; msg: string }[] = [
  { re: /—|–/, msg: "dashes (— or –) read as AI-written: use a comma, colon or full stop" },
  { re: /\b(?:isn't|is not|aren't|not) (?:just|only|merely)\b[^.]*\b(?:it's|but)\b|\bmore than just\b/i, msg: "the 'not just X, it's Y' shape" },
  { re: /^(?:introducing|meet|imagine|ever (?:wished|wanted|wondered)|tired of|in a world|picture this|say hello)\b/i, msg: "a stock opening" },
  { re: /^[^.?!\n]{3,90}\?\s/, msg: "opening with a rhetorical question" },
  { re: /!/, msg: "exclamation marks" },
  { re: /\p{Extended_Pictographic}/u, msg: "emoji" },
];

/** The writing rules every Projects draft gets (and the checks above enforce what code can). */
export const HUMAN_VOICE = [
  "Write like the developer talking to one person who asked what it is: first-hand, plain words, concrete details, sentences of different lengths.",
  "Say what it does with real examples from the facts given; no adjectives doing the work (powerful, intuitive, beautiful, simple), no promises about feelings or productivity.",
  "Avoid these shapes, they read as AI-written: 'not just X, it's Y'; three-item lists for rhythm; rhetorical-question openings; 'Meet X' / 'Introducing X' / 'Imagine'; colon slogans; ending on an uplifting summary line; em or en dashes; exclamation marks; emoji.",
  "Don't invent features, numbers, users, awards or quotes. If a fact isn't given, leave it out.",
].join(" ");

/** When the stores' rules here were last read against their own pages. */
export const RULES_CHECKED = "2026-12-08";

// Bare "free", "best", "top" and "new" are stricter than Play's metadata policy, which lists phrases; they are the
// words its automated review flags, so they stay (support.google.com/googleplay/android-developer/answer/9898842).
const PLAY_BANNED = [/\bbest\b|#1\b|\bnumber one\b|\btop\b|\bno\.? ?1\b/i,/\b(free|sale|discount|cheap|% off)\b/i, /\b(new|hot|million downloads)\b/i, /\b(download|install|play|try|get) (it )?now\b/i];
const APPLE_BANNED = [/\b(android|google play|play store)\b/i, /\$\s?\d|\bprice\b/i];
const PLAY_OTHER_STORES = /\b(iphone|ipad|app store|ios)\b/i;
const EMOJI = /\p{Extended_Pictographic}/u;
const LEAKS = [/\b[A-Z][A-Z0-9]+-\d+\b/, /\b(TODO|FIXME|lorem ipsum)\b/i, /(?:^|\s)(?:\.{0,2}\/)?[\w-]+\/[\w./-]+\.(?:dart|ts|tsx|js|swift|kt|yaml|json)\b/];

export type CopyCheck = { problems: string[]; warnings: string[] };

// Play's metadata policy: no store performance, ranking or programme words, no capitals for attention, no
// unattributed testimonials (support.google.com/googleplay/android-developer/answer/9898842, read 8 Dec 2026)
const PLAY_AWARDS = /\b(award[- ]winning|awards?|editor'?s'? choice|best of (play|20\d\d)|app of the (year|day|week)|top[- ]rated|popular|trending)\b/i;
/** A quote of four or more words credited to nobody, star ratings, or "users love it". */
function testimonial(t: string): boolean {
  for (const m of t.matchAll(/["\u201c]([^"\u201c\u201d]{1,300})["\u201d](.{0,60})/g)) {
    if (m[1].trim().split(/\s+/).length >= 4 && /^.{0,40}?[-\u2013\u2014]\s*(a |one )?(happy |satisfied |real )?(user|customer|reviewer|parent|player|client)s?\b/i.test(m[2])) return true;
  }
  return /\u2605|\u2b50|\b(5|five)[- ]stars?\b/i.test(t) || /\b(users|people|customers|reviewers|parents) (say|love|rave|are saying|call it)\b/i.test(t);
}
// Apple: no prices or terms in the name and subtitle (App Review Guidelines 2.3.7); "ad-free", "hands-free" pass
const APPLE_PRICING = [/(?<![-\w])free(?![-\w])/i, /\b(sale|discount|trial)\b|% ?off\b/i];
/** Acronyms that are written in capitals anyway. */
export const CAPS_OK = new Set("AI AR VR XR 3D 2D HD 4K UHD PDF CSV GPS QR NFC USB VPN SMS MMS API UI UX OK ID TV FM AM DJ PC FAQ RSS DIY ETA HIIT BMI OCR EV UK US USA EU UAE NYC LA DNS IP HTTP HTTPS SSH SQL JSON CSS HTML RAW HDR ISO FPS RPG MMO PVP IQ ADHD CBT PTSD IBS GDPR CEO CV MP3 MP4 GIF PNG JPEG AAC MIDI BPM ECG SOS".split(" "));

/** Words in capitals that aren't an acronym, the brand as typed, or a word the user allowed; and the first long run of them. */
function capitals(text: string, ctx: { appName?: string; capsAllow?: string[] }): { words: string[]; run: string | null; share: number } {
  const allowed = new Set([...(ctx.capsAllow ?? []).map((w) => w.toUpperCase()), ...(ctx.appName ?? "").split(/\s+/).map((w) => w.replace(/[^\p{L}\p{N}]/gu, "")).filter((w) => w && w === w.toUpperCase())]);
  const tokens = text.split(/\s+/).filter(Boolean);
  const caps = tokens.map((tok) => {
    const word = tok.replace(/[^\p{L}\p{N}]/gu, "");
    const letters = word.replace(/[\p{N}]/gu, "");
    return /^\p{Lu}{2,}$/u.test(letters) && !CAPS_OK.has(word) && !allowed.has(word) ? word : null;
  });
  let run: string | null = null;
  for (let i = 0; i + 2 < caps.length && !run; i++) if (caps[i] && caps[i + 1] && caps[i + 2]) run = tokens.slice(i, i + 3).join(" ");
  const words = [...new Set(caps.filter((w): w is string => !!w))];
  return { words, run, share: tokens.length ? caps.filter(Boolean).length / tokens.length : 0 };
}

/** What the reviewer needs: whether the app has accounts, paid features, and what is behind them. */
export type ReviewerFacts = { signIn?: "none" | "optional" | "required"; hasPurchases?: "none" | "purchases" | "subscription" | "both"; gated?: { feature: string; how: string }[] };

/** What a privacy policy or deletion page is checked against: the approved data inventory, in brief. */
export type PolicyFacts = { thirdParties: string[][]; types: string[]; collects: boolean; deletion: boolean; deletionUrl?: string; tracking: boolean; children: boolean; retention?: string; contact?: string };

/** C-R3-1 to 8: a policy that says less than the inventory, or the opposite of it. */
function policyChecks(kind: string, t: string, p: PolicyFacts, problems: string[], warnings: string[]): void {
  const lower = t.toLowerCase();
  const has = (w: string) => lower.includes(w.toLowerCase());
  if (kind === "privacy-policy") {
    for (const names of p.thirdParties) if (!names.some(has)) problems.push(`Doesn't name ${names[0]}, which the data inventory lists`);
    if (p.collects && /\b(we|this app)\s+(do(es)?\s+not|never|don['\u2019]t)\s+collect\b/i.test(t)) problems.push("Says the app collects nothing, but the inventory says it does");
    const missed = p.types.filter((x) => !has(x.split(" ")[0]!));
    if (missed.length) warnings.push(`Doesn't mention: ${missed.slice(0, 6).join(", ")}`);
    if (p.tracking && /\b(we|this app)\s+(do(es)?\s+not|never|don['\u2019]t)\s+track\b/i.test(t)) problems.push("Says the app doesn't track, but the inventory says it does");
    if (p.children && !/\bchild|\bunder 13|\bminor/i.test(t)) warnings.push("Doesn't say how children's data is handled");
    if (p.retention && !/\b(keep|retain|retention|stored for|delete[ds]? after)/i.test(t)) warnings.push("Doesn't say how long data is kept");
    if (p.contact && !has(p.contact)) warnings.push(`Doesn't give the contact address (${p.contact})`);
  }
  if (p.deletion && !/\bdelet/i.test(t)) problems.push("Doesn't say how people get their data deleted");
  if (p.deletionUrl && !has(p.deletionUrl)) warnings.push(`Doesn't link the deletion page (${p.deletionUrl})`);
}

export const DEMO = "[DEMO ACCOUNT]";
const REVIEWER_KINDS = ["asc-review-notes", "play-app-access"];
/** A password written out: it belongs in the demo sign-in boxes, never in text a model or the kit's notes hold. */
export const PASSWORD = /\b(pass(word|code)?|pwd|pin)\s*(is|[:=])\s*(?!\[DEMO ACCOUNT\])\S{3,}/i;
export const PASSWORD_MESSAGE = "Take the password out: it goes in the demo sign-in boxes in Store details, and into the kit when you build it";
const GAP = /\[[A-Z][A-Z0-9 '\u2019/&-]{1,40}\]/g;

/** The checks every field shares: no secret references, no gaps left to fill, the demo placeholder only where it belongs. */
function sharedChecks(kind: string, t: string, ctx: { reviewer?: ReviewerFacts; policy?: PolicyFacts }, problems: string[], warnings: string[]): void {
  if (ctx.policy && (kind === "privacy-policy" || kind === "page-delete-account")) policyChecks(kind, t, ctx.policy, problems, warnings);
  if (/\{\{(secret|google-token):/.test(t)) problems.push('Can\'t contain "{{secret:"');
  const reviewer = REVIEWER_KINDS.includes(kind);
  if (kind !== "keyword-ideas") {
    const gaps = [...new Set([...t.matchAll(GAP)].map((m) => m[0]).filter((g) => !(reviewer && g === DEMO) && g !== "[CHECK]"))];
    for (const g of gaps) problems.push(`Still has a gap to fill: ${g}`);
  }
  if (t.includes("[CHECK]")) problems.push("Still has [CHECK] marks: settle each one, then approve");
  if (!reviewer && t.includes(DEMO)) problems.push("[DEMO ACCOUNT] only belongs in the reviewer's notes");
  if (PASSWORD.test(t)) problems.push(PASSWORD_MESSAGE);
  if (!reviewer) return;
  const r = ctx.reviewer ?? {};
  const signIn = r.signIn && r.signIn !== "none";
  if (signIn && !t.includes(DEMO)) problems.push("Say where the reviewer signs in: keep [DEMO ACCOUNT] where the user name and password go");
  if (r.signIn === "none" && t.includes(DEMO)) problems.push("The app needs no account, so there is no demo sign-in to place: remove [DEMO ACCOUNT]");
  const lower = t.toLowerCase();
  for (const g of r.gated ?? []) {
    const words = g.feature.toLowerCase().match(/[\p{L}\p{N}]{4,}/gu) ?? [];
    if (words.length && !words.some((w) => lower.includes(w))) warnings.push(`Doesn't say how to reach: ${g.feature}`);
  }
  if (kind === "asc-review-notes" && r.hasPurchases && r.hasPurchases !== "none" && !/\b(purchase|subscription|sandbox|paywall|restore)/i.test(t)) warnings.push("Doesn't say where the paid features are or how to test them");
  if ((signIn || (r.gated ?? []).length) && (t.length < 200 || !/^\s*(\d|[-\u2022*]|step)/im.test(t))) warnings.push("Reads as generic. Give the steps: where to tap, what to enter, what should appear.");
  if (kind === "play-app-access") {
    const letters = t.match(/\p{L}/gu) ?? [];
    if (letters.length && letters.filter((c) => c.charCodeAt(0) > 127).length / letters.length > 0.1) warnings.push("Google asks for sign-in details in English");
  }
  if (/\b(sms|text message|one[- ]time (code|password)|otp|2fa|two[- ](step|factor)|verification code)\b/i.test(t) && !/\b(bypass|skip|fixed code|test code|not needed|disabled for)\b/i.test(t)) warnings.push("Mentions a code sent to a phone. Reviewers can't receive it: give a sign-in that needs none, or a fixed test code.");
}

/** The word an all-capitals check is about, so the page can offer to allow it. */
export const capsWordOf = (message: string): string | null => /^All capitals: "([^"]+)"/.exec(message)?.[1] ?? null;

/** Words a store won't accept in the text of a screenshot (Play: no rankings, prices, "new", calls to action or iOS), and pricing words Apple asks screenshots not to carry. */
export function screenshotTextProblems(text: string, store: "apple" | "play"): CopyCheck {
  const t = text.trim();
  if (!t) return { problems: [], warnings: [] };
  const rules = store === "play" ? [...PLAY_BANNED, PLAY_OTHER_STORES] : APPLE_BANNED;
  const problems = rules.flatMap((re) => {
    const m = t.match(re);
    return m ? [`${store === "play" ? "Google Play" : "Apple"} doesn't allow "${m[0]}" in screenshots`] : [];
  });
  const warnings = store === "apple" ? APPLE_PRICING.flatMap((re) => {
    const m = t.match(re);
    return m ? [`"${m[0]}" is a pricing word; Apple asks screenshots not to carry prices or terms`] : [];
  }) : [];
  return { problems, warnings };
}

/**
 * Hard problems block approval (over the limit, store-banned words, leaked internals). Warnings don't: stock AI
 * phrasing, being well under the limit for short fields.
 */
export function checkCopy(kind: string, text: string, ctx: { appName?: string; isFirstVersion?: boolean; capsAllow?: string[]; reviewer?: ReviewerFacts; policy?: PolicyFacts; subtitle?: string } = {}): CopyCheck {
  const d = kindDef(kind);
  const problems: string[] = [];
  const warnings: string[] = [];
  const t = text.trim();
  if (!t) return { problems: ["Empty"], warnings };
  if (d.max) {
    const n = measure(t, d.unit);
    if (n > d.max) problems.push(`Too long: ${n} of ${d.max} ${d.unit === "bytes" ? "bytes" : "characters"}`);
  }
  if (d.min && measure(t, d.unit) < d.min) problems.push(`Too short (at least ${d.min})`);
  for (const re of LEAKS) if (re.test(t)) problems.push(`Looks like an internal name, ticket or file path: "${t.match(re)?.[0]?.trim()}"`);
  sharedChecks(kind, t, ctx, problems, warnings);
  if (d.rules === "play") {
    // title and short description: no ranking, price, "new" or call-to-action words; elsewhere only ranking claims
    const rules = kind === "play-title" || kind === "play-short" ? PLAY_BANNED : PLAY_BANNED.slice(0, 1);
    for (const re of rules) {
      const m = t.match(re);
      if (m) problems.push(`Play doesn't allow "${m[0]}" here`);
    }
    if ((kind === "play-title" || kind === "play-short") && EMOJI.test(t)) problems.push("No emoji in the Play title or short description");
    if (PLAY_OTHER_STORES.test(t)) problems.push(`Mentions another platform: "${t.match(PLAY_OTHER_STORES)?.[0]}"`);
    const short = kind === "play-title" || kind === "play-short";
    const award = t.match(PLAY_AWARDS)?.[0];
    if (award && short) problems.push(`Play doesn't allow "${award}" here (store performance, ranking or programme words)`);
    else if (award) warnings.push(`"${award}" reads as a ranking or award claim; Play removes listings that suggest store performance`);
    const caps = capitals(t, ctx);
    if (short) for (const w of caps.words) problems.push(`All capitals: "${w}". Play allows capitals only in a brand name. If it is one, allow it.`);
    else if (kind === "play-full" && (caps.run || caps.share > 0.1)) warnings.push(`Long runs of capitals: "${caps.run ?? caps.words.slice(0, 3).join(" ")}". Play treats capitals used for attention as a violation.`);
    if ((kind === "play-full" || kind === "play-short") && testimonial(t)) warnings.push("Looks like a testimonial with no named source. Play doesn't allow unattributed or anonymous testimonials in the description.");
  }
  if (d.rules === "apple") {
    for (const re of APPLE_BANNED) if (re.test(t)) problems.push(`Apple doesn't allow "${t.match(re)?.[0]}" in store text`);
    if (kind === "asc-name" || kind === "asc-subtitle") {
      for (const re of APPLE_PRICING) {
        const m = t.match(re);
        if (m) problems.push(`Apple doesn't allow pricing words in the name or subtitle: "${m[0]}"`);
      }
    }
    // capitals: house style only, Apple has no rule
    if (kind === "asc-name" || kind === "asc-subtitle" || kind === "asc-description" || kind === "asc-promo") {
      const caps = capitals(t, ctx);
      if (kind === "asc-name" || kind === "asc-subtitle") for (const w of caps.words) warnings.push(`All capitals: "${w}"`);
      else if (caps.run || caps.share > 0.1) warnings.push(`All capitals: "${caps.run ?? caps.words[0]}"`);
    }
  }
  if (kind === "asc-keywords") {
    if (/,\s/.test(t)) problems.push("No spaces after commas (they waste bytes)");
    const words = t.toLowerCase().split(",").map((w) => w.trim()).filter(Boolean);
    const dupes = words.filter((w, i) => words.indexOf(w) !== i);
    if (dupes.length) problems.push(`Repeated: ${[...new Set(dupes)].join(", ")}`);
    if (ctx.appName && words.some((w) => ctx.appName!.toLowerCase().split(/\s+/).includes(w))) warnings.push("A keyword repeats a word from the name (already indexed)");
    if (words.includes("app")) warnings.push("'app' is wasted space");
    // Apple indexes the name, the subtitle and each keyword's words: anything already there is wasted bytes
    const indexed = new Set([...(ctx.appName ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u), ...(ctx.subtitle ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u)].filter(Boolean));
    const inSubtitle = words.filter((w) => !w.includes(" ") && (ctx.subtitle ?? "").toLowerCase().split(/[^\p{L}\p{N}]+/u).includes(w));
    if (inSubtitle.length) warnings.push(`Already in the subtitle (indexed there): ${inSubtitle.join(", ")}`);
    const single = new Set([...indexed, ...words.filter((w) => !w.includes(" "))]);
    const plurals = words.filter((w) => /[^s]s$/.test(w) && single.has(w.slice(0, -1)));
    if (plurals.length) warnings.push(`Plural of a word already there (search usually matches both): ${plurals.join(", ")}`);
    const phrases = words.filter((w) => w.includes(" ") && w.split(/\s+/).every((x) => single.has(x)));
    if (phrases.length) warnings.push(`Its words are already there one by one: ${phrases.join(", ")}`);
    if (/[^\x00-\x7f]/.test(t)) warnings.push("Letters outside plain ASCII take 2 to 4 bytes each");
  }
  if (kind === "asc-whats-new" && ctx.isFirstVersion) problems.push("Apple doesn't show What's New on a first version");
  if (kind === "hn-title" && !/^Show HN: \S/.test(t)) problems.push("Must start with 'Show HN: '");
  if (kind === "asc-event") {
    // Apple's In-App Event fields: name 30, short description 50, long description 120
    for (const [label, max] of [["Name", 30], ["Short description", 50], ["Long description", 120]] as const) {
      const line = t.match(new RegExp(`^${label}:\\s*(.+)$`, "im"))?.[1]?.trim();
      if (!line) problems.push(`Missing the "${label}:" line`);
      else if ([...line].length > max) problems.push(`${label}: ${[...line].length} of ${max} characters`);
    }
  }
  if ((kind === "hn-title" || kind === "ph-tagline" || kind === "caption") && /!/.test(t)) warnings.push("Drop the exclamation mark");
  if (/\b(upvote|up-vote|vote for us|please vote)\b/i.test(t) && d.group === "Launch") problems.push("Asking for votes breaks Product Hunt's and HN's rules");
  if (kind === "caption" && /\.$/.test(t)) warnings.push("Headlines read better without a full stop");
  const stock = STOCK_PHRASES.filter((p) => new RegExp(`\\b${p.replace(/[-']/g, (c) => `\\${c}`)}\\b`, "i").test(t));
  if (stock.length) warnings.push(`Sounds generic: ${stock.join(", ")}`);
  // long pieces (policies, posts) and code-like fields are left alone; dashes are fine in a privacy policy
  if (!d.long && kind !== "asc-keywords" && kind !== "hn-title") {
    const tells = AI_TELLS.filter((x) => x.re.test(t) && !(x.msg === "exclamation marks" && warnings.includes("Drop the exclamation mark")));
    if (tells.length) warnings.push(`Reads as AI-written: ${tells.map((x) => x.msg).join("; ")}`);
  }
  return { problems, warnings };
}
