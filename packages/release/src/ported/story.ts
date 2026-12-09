// Store screenshot storyboards: pure rules shared by the dashboard, the worker and the tests.
// A story is 3–10 frames that read in order as one story (one person, one scenario); each frame is a beat with a
// job, a caption, the screen it shows and the demo data the capture test sets up. Frame ids ("01-hook") are the
// names the capture test gives its screenshots.

export const FRAME_ROLES = {
  hook: "Hook: the main promise at its best moment",
  how: "How it works: the core action, carrying on from the hook",
  feature: "What sets it apart: one feature, in use",
  trust: "Trust: why it's safe or worth it",
  more: "Everything else it can do",
} as const;
export type FrameRole = keyof typeof FRAME_ROLES;

export type StoryDevice = "phone" | "tablet";

export type Frame = {
  /** "01-hook": two digits, then a short slug; the screenshot's file name */
  id: string;
  role: FrameRole;
  headline: string;
  sub?: string;
  /** what's on screen, in the app's own words (screen, state, what's open) */
  screen: string;
  /** the demo data the test sets up for it (made up, never real) */
  data: string;
  /** the one element the callout zooms in on */
  highlight?: string;
  /** a short handwritten line beside that element (the Annotated design) */
  note?: string;
  /** why a usually-banned screen is the point here (empty = it's checked) */
  allow?: string;
};

export const FRAME_ID = /^\d{2}-[a-z0-9]+(?:-[a-z0-9]+)*$/;
export const HEADLINE_MAX = 40;
export const SUB_MAX = 70;
export const NOTE_MAX = 36;
export const INTRO_TAG_MAX = 18;

/** The frame id the intro image's screenshot row carries. */
export const INTRO_FRAME = "00-intro";

/** The set's opening image: the app's promise in one line and up to three short tags. */
export type StoryIntro = { on: boolean; headline: string; tags: string[] };

/** A headline's length without its "*keyword*" marks, and whether the marks are well formed (one pair at most). */
export function headlineMarks(h: string): { length: number; ok: boolean } {
  const stars = (h.match(/\*/g) ?? []).length;
  const inner = h.match(/\*([^*]*)\*/)?.[1] ?? "x";
  return { length: h.replace(/\*/g, "").length, ok: stars === 0 || (stars === 2 && inner.trim().length > 0) };
}
export const MIN_FRAMES = 3;
export const MAX_FRAMES = 10;

/** Screens that tell no story. A frame showing one needs `allow` (why it is the selling point). */
export const BANNED_SCREENS: { label: string; re: RegExp }[] = [
  { label: "splash screen", re: /\bsplash\b|\blaunch screen\b/i },
  { label: "welcome or onboarding", re: /\bwelcome\b|\bonboarding\b|\bintro (?:screen|slides?)\b|\bwalkthrough\b/i },
  { label: "settings", re: /\bsettings?\b|\bpreferences\b/i },
  { label: "login", re: /\blog ?in\b|\bsign ?(?:in|up)\b|\bcreate (?:an )?account\b/i },
  { label: "permission prompt", re: /\bpermissions?\b|\ballow (?:access|notifications)\b/i },
  { label: "empty state", re: /\bempty\b|\bno (?:items|results|data|chats|messages)\b|\bnothing (?:here|yet)\b/i },
  { label: "loading", re: /\bloading\b|\bspinner\b|\bprogress (?:bar|indicator)\b/i },
];

export function bannedScreen(screen: string): string | null {
  return BANNED_SCREENS.find((b) => b.re.test(screen))?.label ?? null;
}

export function slugify(s: string): string {
  return s.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-+|-+$/g, "").slice(0, 24).replace(/-+$/, "") || "frame";
}

/** Renumbers frame ids in order ("01-…", "02-…"), keeping each slug. */
export function renumber<T extends Frame>(frames: T[]): T[] {
  return frames.map((f, i) => {
    const slug = f.id.replace(/^\d{2}-/, "");
    return { ...f, id: `${String(i + 1).padStart(2, "0")}-${slugify(slug)}` };
  });
}

/** Problems that stop a story being used (empty = fine). */
export function checkStory(frames: Frame[]): string[] {
  const out: string[] = [];
  if (frames.length < MIN_FRAMES) out.push(`At least ${MIN_FRAMES} frames`);
  if (frames.length > MAX_FRAMES) out.push(`At most ${MAX_FRAMES} frames (the stores show 10)`);
  const ids = new Set<string>();
  frames.forEach((f, i) => {
    const n = `Frame ${i + 1}`;
    if (!FRAME_ID.test(f.id)) out.push(`${n}: id "${f.id}" must look like 01-hook`);
    if (ids.has(f.id)) out.push(`${n}: id "${f.id}" is used twice`);
    ids.add(f.id);
    if (!f.headline.trim()) out.push(`${n}: no headline`);
    const marks = headlineMarks(f.headline);
    if (marks.length > HEADLINE_MAX) out.push(`${n}: headline over ${HEADLINE_MAX} characters`);
    if (!marks.ok) out.push(`${n}: mark one keyword as *word* (one pair of asterisks)`);
    if ((f.note ?? "").length > NOTE_MAX) out.push(`${n}: note over ${NOTE_MAX} characters`);
    if ((f.sub ?? "").length > SUB_MAX) out.push(`${n}: subline over ${SUB_MAX} characters`);
    if (!f.screen.trim()) out.push(`${n}: say what's on screen`);
    const banned = bannedScreen(`${f.screen} ${f.id}`);
    if (banned && !f.allow?.trim()) out.push(`${n}: shows a ${banned}, which tells no story (or say why it's the point)`);
  });
  if (frames[0] && frames[0].role !== "hook") out.push("Frame 1 must be the hook: most people only see the first 2–3");
  return out;
}

/** Device class of a capture folder ("iphone-6.9" → phone, "ipad-13" → tablet). */
export function folderDevice(folder: string): StoryDevice {
  return /^(ipad|tablet)/i.test(folder) ? "tablet" : "phone";
}

/** A captured file's name ("iphone-6.9_01-hook.png", as the worker stages it) → its device and frame id. */
export function parseShotName(name: string): { device: StoryDevice; frameId: string } | null {
  const base = name.split("/").pop() ?? name;
  const m = base.match(/^([a-z0-9.-]+)_(\d{2}-[a-z0-9-]+)\.png$/i);
  return m ? { device: folderDevice(m[1]), frameId: m[2].toLowerCase() } : null;
}

/**
 * The workflow's `shots` input: which frames to capture on each device class, "phone=01-a,02-b;tablet=01-c".
 * Empty = the test's own default (all its scenes). `only` limits it to some frame ids (recapturing one frame).
 */
export function shotsInput(stories: { device: StoryDevice; frames: { id: string }[] }[], only?: string[]): string {
  const parts: string[] = [];
  for (const d of ["phone", "tablet"] as const) {
    const s = stories.find((x) => x.device === d);
    if (!s) continue;
    const ids = s.frames.map((f) => f.id).filter((id) => FRAME_ID.test(id) && (!only?.length || only.includes(id)));
    if (ids.length) parts.push(`${d}=${ids.join(",")}`);
  }
  return parts.join(";");
}

/** The brief for whoever writes the capture test's scenes (one scene per frame id). */
export function scenesBrief(app: string, story: { title: string; premise: string; device: StoryDevice; frames: Frame[] }): string {
  return [
    `# ${app}: ${story.title} (${story.device})`,
    "",
    story.premise,
    "",
    "One scene per frame, named by its id, in `apps/<repo>/screenshots_test.dart` of app-builds. Each scene sets up its",
    "demo data (made up, removed afterwards), opens the screen in the state described, then takes the screenshot with",
    "the frame id as its name.",
    "",
    ...story.frames.flatMap((f) => [
      `## ${f.id} (${f.role})`,
      `- Caption: ${f.headline.replace(/\*/g, "")}${f.sub ? ` / ${f.sub}` : ""}`,
      `- Screen: ${f.screen}`,
      `- Demo data: ${f.data || "none"}`,
      ...(f.highlight ? [`- Highlight: ${f.highlight}`] : []),
      "",
    ]),
  ].join("\n");
}

/** Fraction of pixels close to the image's most common colour (sampled); near 1 = a blank or empty-looking screen. */
export function plainness(img: { width: number; height: number; channels: number; data: Uint8Array }): number {
  const step = Math.max(1, Math.floor(Math.sqrt((img.width * img.height) / 40_000)));
  const counts = new Map<number, number>();
  const px: number[] = [];
  for (let y = 0; y < img.height; y += step) {
    for (let x = 0; x < img.width; x += step) {
      const i = (y * img.width + x) * img.channels;
      // 4 bits per channel is close enough to call two pixels "the same colour"
      const key = ((img.data[i] >> 4) << 8) | ((img.data[i + 1] >> 4) << 4) | (img.data[i + 2] >> 4);
      px.push(key);
      counts.set(key, (counts.get(key) ?? 0) + 1);
    }
  }
  let top = 0;
  for (const c of counts.values()) top = Math.max(top, c);
  return px.length ? top / px.length : 1;
}
