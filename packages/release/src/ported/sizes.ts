// Store screenshot/graphic targets as data, plus a validator.
// Sources: Apple "Screenshot specifications", Play "Preview assets", Product Hunt help (see reports/).
import { imageInfo, pngInfo } from "./png.js";

export type ShotTarget = {
  id: string;
  store: "apple" | "play" | "web" | "ph";
  label: string;
  width: number;
  height: number;
  /** Other accepted sizes for the same set. */
  alt?: [number, number][];
  /** App Store Connect screenshotDisplayType. */
  displayType?: string;
  /** Play Developer API imageType. */
  playImageType?: string;
  required?: boolean;
  maxCount: number;
  minCount: number;
  /** Alpha channel not allowed. */
  noAlpha?: boolean;
  /** Max file size in bytes. */
  maxBytes?: number;
  /** PNG only (no JPEG). */
  pngOnly?: boolean;
  note?: string;
};

/** When the stores' rules here were last read against their own pages. */
export const RULES_CHECKED = "2026-12-08";

const MB = 1024 * 1024;
// Play screenshots: PNG or JPEG up to 8 MB, no alpha, sides 320 to 3,840 px, the long side at most 2.3 times the
// short one (support.google.com/googleplay/android-developer/answer/9866151, read 8 Dec 2026)
const playShot = { store: "play", noAlpha: true, maxBytes: 8 * MB } as const;
const apple = { store: "apple", minCount: 1, maxCount: 10, noAlpha: true, maxBytes: 10 * MB } as const;

export const SHOT_TARGETS: ShotTarget[] = [
  { ...apple, id: "apple-iphone-69", label: 'iPhone 6.9"', width: 1320, height: 2868, alt: [[1290, 2796], [1260, 2736]], displayType: "APP_IPHONE_67", required: true },
  { ...apple, id: "apple-iphone-65", label: 'iPhone 6.5"', width: 1284, height: 2778, alt: [[1242, 2688]], displayType: "APP_IPHONE_65" },
  {
    ...apple, id: "apple-iphone-63", label: 'iPhone 6.3"', width: 1206, height: 2622, alt: [[1179, 2556]], displayType: "APP_IPHONE_61", required: true,
    note: "Apple's spec page lists the Dynamic Island medium set as always required; verify against the Asset Library reference data.",
  },
  { ...apple, id: "apple-ipad-13", label: 'iPad 13"', width: 2064, height: 2752, alt: [[2048, 2732]], displayType: "APP_IPAD_PRO_3GEN_129", note: "Required only if the app runs on iPad (TARGETED_DEVICE_FAMILY includes 2)." },
  { ...apple, id: "apple-iphone-duo", label: "iPhone Duo", width: 1398, height: 2034, note: "Required from April 2027. Outer display 1398×2034 (inner 2007×2853); ASC displayType not yet known." },

  { ...playShot, id: "play-phone", label: "Play phone", width: 1080, height: 1920, playImageType: "phoneScreenshots", required: true, minCount: 2, maxCount: 8, note: "Use at least 4 at ≥1080 px to be eligible for featuring." },
  { ...playShot, id: "play-tablet-7", label: 'Play 7" tablet', width: 1200, height: 1920, playImageType: "sevenInchScreenshots", minCount: 0, maxCount: 8 },
  { ...playShot, id: "play-tablet-10", label: 'Play 10" tablet', width: 1600, height: 2560, playImageType: "tenInchScreenshots", minCount: 0, maxCount: 8 },
  { id: "play-feature", store: "play", label: "Play feature graphic", width: 1024, height: 500, playImageType: "featureGraphic", required: true, minCount: 1, maxCount: 1, noAlpha: true },
  { id: "play-icon", store: "play", label: "Play icon", width: 512, height: 512, playImageType: "icon", required: true, minCount: 1, maxCount: 1, pngOnly: true, maxBytes: 1024 * 1024, note: "32-bit PNG, up to 1024 KB." },

  { id: "ph-gallery", store: "ph", label: "Product Hunt gallery", width: 1270, height: 760, minCount: 1, maxCount: 8 },
  { id: "ph-thumb", store: "ph", label: "Product Hunt thumbnail", width: 240, height: 240, required: true, minCount: 1, maxCount: 1 },
  { id: "web-og", store: "web", label: "Social card", width: 1200, height: 630, minCount: 1, maxCount: 1 },
  // Drydock: a header image for the launch post
  { id: "web-blog", store: "web", label: "Blog header", width: 1600, height: 900, minCount: 1, maxCount: 1 },
];

export function shotTarget(id: string): ShotTarget | undefined {
  return SHOT_TARGETS.find((t) => t.id === id);
}

/** Problems with `buf` for `target`; empty when it is fine. */
export function validateShot(buf: Buffer, target: ShotTarget): string[] {
  let info;
  try {
    info = imageInfo(buf);
  } catch (e) {
    return [`Not a PNG or JPEG: ${(e as Error).message}`];
  }
  const problems: string[] = [];
  const { width: w, height: h } = info;
  if (target.pngOnly && info.format !== "png") problems.push(`${target.label} must be a PNG`);
  const sizes: [number, number][] = [[target.width, target.height], ...(target.alt ?? [])];
  // Play takes screenshots of any size within its limits (checked below); its icon and feature graphic are exact
  const exact = target.store !== "play" || target.playImageType === "featureGraphic" || target.playImageType === "icon";
  if (exact && !sizes.some(([sw, sh]) => sw === w && sh === h)) {
    problems.push(`${target.label} must be ${sizes.map(([a, b]) => `${a}×${b}`).join(" or ")}, got ${w}×${h}`);
  }
  if (target.noAlpha && info.hasAlpha) problems.push(`${target.label} must not have an alpha channel (flatten it)`);
  if (target.maxBytes && buf.length > target.maxBytes) {
    problems.push(`${target.label} is ${Math.ceil(buf.length / 1024)} KB, over ${Math.floor(target.maxBytes / 1024)} KB`);
  }
  // Google asks for a 32-bit PNG icon (developer.android.com/distribute/google-play/resources/icon-design-specifications)
  if (target.playImageType === "icon" && info.format === "png" && pngInfo(buf).colorType !== 6) problems.push("The Play icon must be a 32-bit PNG");
  if (target.store === "play") {
    if (Math.min(w, h) < 320 || Math.max(w, h) > 3840) problems.push("Play images need sides between 320 and 3840 px");
    if (target.playImageType !== "featureGraphic" && Math.max(w, h) > 2.3 * Math.min(w, h)) problems.push(`Play images can't be longer than 2.3 times their short side (${w}×${h})`);
  }
  return problems;
}
