// HTML templates for framed, captioned store images. Rendered at exactly width × height CSS px
// with device scale factor 1 (see render.ts). No external resources: images are data: URLs and fonts
// come from the system stack.

export type TemplateId = "story" | "caption-top" | "caption-bottom" | "tilted" | "plain" | "feature-graphic" | "og" | "ph-gallery";
export type Device = "iphone" | "android" | "ipad" | "none";

export type FrameInput = {
  template: TemplateId;
  width: number;
  height: number;
  headline: string;
  sub?: string;
  /** data: URL of the raw screenshot ("" when the template doesn't need one). */
  screenshot: string;
  /** CSS colour or gradient. */
  bg: string;
  fg: string;
  accent?: string;
  device: Device;
  appName?: string;
  /** data: URL */
  icon?: string;
  /** this image's place in a story's set: the "story" background runs across the whole set */
  strip?: { index: number; count: number };
  /** region of the screenshot (fractions) that the "story" template zooms in on */
  callout?: { x: number; y: number; w: number; h: number };
};

export const TEMPLATES: { id: TemplateId; label: string; targets: string[]; needsScreenshot: boolean }[] = [
  { id: "story", label: "Story (one background across the set)", targets: ["apple-iphone-69", "apple-iphone-65", "apple-iphone-63", "apple-ipad-13", "play-phone", "play-tablet-7", "play-tablet-10"], needsScreenshot: true },
  { id: "caption-top", label: "Caption on top", targets: ["apple-iphone-69", "apple-iphone-65", "apple-iphone-63", "apple-ipad-13", "apple-iphone-duo", "play-phone", "play-tablet-7", "play-tablet-10"], needsScreenshot: true },
  { id: "caption-bottom", label: "Caption at bottom", targets: ["apple-iphone-69", "apple-iphone-65", "apple-iphone-63", "apple-ipad-13", "apple-iphone-duo", "play-phone", "play-tablet-7", "play-tablet-10"], needsScreenshot: true },
  { id: "tilted", label: "Tilted device", targets: ["apple-iphone-69", "apple-iphone-65", "apple-iphone-63", "apple-ipad-13", "play-phone", "play-tablet-7", "play-tablet-10"], needsScreenshot: true },
  { id: "plain", label: "Full-bleed screenshot", targets: ["apple-iphone-69", "apple-iphone-65", "apple-iphone-63", "apple-ipad-13", "apple-iphone-duo", "play-phone", "play-tablet-7", "play-tablet-10", "ph-gallery"], needsScreenshot: true },
  { id: "feature-graphic", label: "Play feature graphic", targets: ["play-feature"], needsScreenshot: false },
  { id: "og", label: "Social card (OG)", targets: ["web-og"], needsScreenshot: false },
  { id: "ph-gallery", label: "Product Hunt gallery", targets: ["ph-gallery"], needsScreenshot: true },
];

const FONT = `-apple-system, "SF Pro Display", "Inter", system-ui, sans-serif`;

export function escapeHtml(s: string): string {
  return s.replace(/[&<>"']/g, (c) => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
}

/** Keep a user-supplied CSS value inside its declaration. */
function css(v: string): string {
  return v.replace(/[<>{};"\\]/g, "");
}

function dataUrl(v: string | undefined, what: string): string {
  if (!v) return "";
  if (!/^data:image\/[a-z+.-]+;base64,[A-Za-z0-9+/=\s]*$/i.test(v)) throw new Error(`${what} must be a base64 data:image URL`);
  return escapeHtml(v);
}

/** Font size so `text` fits in `boxW` px in at most 3 lines (~0.6em per character), capped at `max`. */
export function headlineSize(text: string, boxW: number, max: number): number {
  const fit = (3 * boxW) / (0.62 * Math.max(text.length, 1)) * 0.9;
  return Math.round(Math.max(max * 0.4, Math.min(max, fit)));
}

// Screen aspect (w/h), bezel and corner radius as fractions of device width.
const DEVICES: Record<Device, { screen: number; bezel: number; radius: number }> = {
  iphone: { screen: 1320 / 2868, bezel: 0.035, radius: 0.16 },
  android: { screen: 1080 / 2400, bezel: 0.03, radius: 0.11 },
  ipad: { screen: 2064 / 2752, bezel: 0.03, radius: 0.055 },
  none: { screen: 1320 / 2868, bezel: 0, radius: 0.08 },
};

/** Device width that fits in maxW × maxH, and its height. */
function fitDevice(device: Device, maxW: number, maxH: number) {
  const d = DEVICES[device];
  const hPerW = (1 - 2 * d.bezel) / d.screen + 2 * d.bezel;
  const w = Math.min(maxW, maxH / hPerW);
  return { w: Math.round(w), h: Math.round(w * hPerW) };
}

function deviceHtml(device: Device, shot: string, w: number, h: number, style: string): string {
  const d = DEVICES[device];
  const b = Math.round(w * d.bezel), r = Math.round(w * d.radius), sw = w - 2 * b;
  const ir = Math.max(r - b, Math.round(r * 0.6));
  let cutout = "";
  if (device === "iphone") {
    cutout = `<div style="position:absolute;left:50%;top:${Math.round(sw * 0.026)}px;width:${Math.round(sw * 0.28)}px;height:${Math.round(sw * 0.083)}px;transform:translateX(-50%);background:#000;border-radius:999px"></div>`;
  } else if (device === "android") {
    const s = Math.round(sw * 0.04);
    cutout = `<div style="position:absolute;left:50%;top:${Math.round(sw * 0.03)}px;width:${s}px;height:${s}px;transform:translateX(-50%);background:#000;border-radius:50%"></div>`;
  }
  const bezel = device === "none" ? "" : `background:#0b0b0d;box-shadow:0 0 0 ${Math.max(1, Math.round(w * 0.004))}px #3a3a3f inset,0 ${Math.round(w * 0.04)}px ${Math.round(w * 0.1)}px rgba(0,0,0,.35);`;
  return `<div class="dev" style="position:absolute;width:${w}px;height:${h}px;border-radius:${r}px;${bezel}${style}">`
    + `<div style="position:absolute;inset:${b}px;border-radius:${device === "none" ? r : ir}px;overflow:hidden;background:#000">`
    + (shot ? `<img src="${shot}" alt="" style="width:100%;height:100%;object-fit:cover;object-position:top;display:block">` : "")
    + cutout + `</div></div>`;
}

function caption(i: FrameInput, boxW: number, max: number, align: "center" | "left", style: string): string {
  const fs = headlineSize(i.headline, boxW, max);
  const sub = i.sub ? `<p style="margin:${Math.round(fs * 0.35)}px 0 0;font-size:${Math.round(fs * 0.46)}px;line-height:1.3;font-weight:500;opacity:.8">${escapeHtml(i.sub)}</p>` : "";
  return `<div class="cap" style="position:absolute;width:${Math.round(boxW)}px;text-align:${align};${style}">`
    + `<h1 style="margin:0;font-size:${fs}px;line-height:1.08;font-weight:800;letter-spacing:-.02em;display:-webkit-box;-webkit-line-clamp:3;-webkit-box-orient:vertical;overflow:hidden">${escapeHtml(i.headline)}</h1>${sub}</div>`;
}

function brand(i: FrameInput, size: number): string {
  const icon = dataUrl(i.icon, "icon");
  const img = icon ? `<img src="${icon}" alt="" style="width:${size}px;height:${size}px;border-radius:${Math.round(size * 0.22)}px;display:block">` : "";
  const name = i.appName ? `<span style="font-size:${Math.round(size * 0.45)}px;font-weight:700">${escapeHtml(i.appName)}</span>` : "";
  return img || name ? `<div style="display:flex;align-items:center;gap:${Math.round(size * 0.3)}px">${img}${name}</div>` : "";
}

const n = (v: number) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : 0);

/**
 * The story set's shared background: one wave band and a few soft circles drawn on a canvas as wide as the whole
 * set, shifted so each image shows its own slice. Circles sit on the seams, so neighbouring images join up.
 */
function panorama(i: FrameInput): string {
  const { width: W, height: H } = i;
  const count = Math.max(1, Math.min(12, Math.floor(i.strip?.count ?? 1)));
  const index = Math.max(0, Math.min(count - 1, Math.floor(i.strip?.index ?? 0)));
  const total = W * count;
  const tone = css(i.accent || i.fg);
  // a band that rises and falls once per image, crossing each seam at the same height
  const mid = H * 0.62, amp = H * 0.08, thick = H * 0.11;
  let top = `M0 ${n(mid)}`;
  for (let k = 0; k < count; k++) top += ` C${n(k * W + W * 0.35)} ${n(mid - amp * 2)},${n(k * W + W * 0.65)} ${n(mid + amp * 2)},${n((k + 1) * W)} ${n(mid)}`;
  let bottom = "";
  for (let k = count - 1; k >= 0; k--) bottom += ` C${n(k * W + W * 0.65)} ${n(mid + thick + amp * 2)},${n(k * W + W * 0.35)} ${n(mid + thick - amp * 2)},${n(k * W)} ${n(mid + thick)}`;
  const band = `<path d="${top} L${n(total)} ${n(mid + thick)}${bottom} Z" fill="${tone}" opacity=".16"/>`;
  const circles = Array.from({ length: count + 1 }, (_, k) => {
    const r = W * (k % 2 ? 0.34 : 0.26);
    return `<circle cx="${n(k * W)}" cy="${n(k % 2 ? H * 0.18 : H * 0.9)}" r="${n(r)}" fill="${tone}" opacity=".12"/>`;
  }).join("");
  return `<svg width="${n(total)}" height="${H}" viewBox="0 0 ${n(total)} ${H}" style="position:absolute;left:${n(-index * W)}px;top:0">${band}${circles}</svg>`;
}

/** A zoomed copy of one region of the screenshot, as a card over the device near where the region is. */
function calloutHtml(i: FrameInput, shot: string, device: Device, dev: { w: number; h: number; left: number; top: number }): string {
  const c = i.callout;
  if (!c || !shot || !(c.w > 0 && c.h > 0)) return "";
  const { width: W, height: H } = i;
  const d = DEVICES[device];
  const b = dev.w * d.bezel;
  const screenW = dev.w - 2 * b, screenH = screenW / d.screen;
  // region's height/width in pixels of the raw image (the raw image has the screen's aspect)
  const ratio = (c.h / c.w) / d.screen;
  let cw = Math.min(W * 0.82, screenW * 1.25);
  let ch = cw * ratio;
  if (ch > H * 0.3) {
    ch = H * 0.3;
    cw = ch / ratio;
  }
  const imgW = cw / c.w, imgH = imgW / d.screen;
  const centre = dev.top + b + (c.y + c.h / 2) * screenH;
  const top = Math.max(H * 0.24, Math.min(H - ch - H * 0.04, centre - ch / 2));
  const radius = Math.round(W * 0.035), edge = Math.max(2, Math.round(W * 0.006));
  return `<div class="callout" style="position:absolute;left:${n((W - cw) / 2)}px;top:${n(top)}px;width:${n(cw)}px;height:${n(ch)}px;border-radius:${radius}px;overflow:hidden;border:${edge}px solid #fff;box-shadow:0 ${Math.round(W * 0.03)}px ${Math.round(W * 0.08)}px rgba(0,0,0,.35);background:#fff">`
    + `<img src="${shot}" alt="" style="position:absolute;width:${n(imgW)}px;height:${n(imgH)}px;left:${n(-c.x * imgW)}px;top:${n(-c.y * imgH)}px;max-width:none"></div>`;
}

function body(i: FrameInput): string {
  const { width: W, height: H } = i;
  const shot = dataUrl(i.screenshot, "screenshot");
  const pad = Math.round(W * 0.07);
  switch (i.template) {
    case "story": {
      // caption on top, the device large and running off the bottom edge, over the set's shared background
      const capH = H * 0.22;
      const dev = fitDevice(i.device, W * (i.device === "ipad" ? 0.86 : 0.8), (H - capH) * 1.12);
      const left = Math.round((W - dev.w) / 2), top = Math.round(capH);
      return panorama(i)
        + caption(i, W - 2 * pad, W * 0.085, "center", `left:${pad}px;top:${Math.round(H * 0.045)}px`)
        + deviceHtml(i.device, shot, dev.w, dev.h, `left:${left}px;top:${top}px`)
        + calloutHtml(i, shot, i.device, { ...dev, left, top });
    }
    case "caption-top":
    case "caption-bottom": {
      const capH = H * 0.24;
      const dev = fitDevice(i.device, W * 0.84, (H - capH) * 1.04);
      const left = Math.round((W - dev.w) / 2);
      const top = i.template === "caption-top";
      return caption(i, W - 2 * pad, W * 0.085, "center", `left:${pad}px;${top ? "top" : "bottom"}:${Math.round(H * 0.05)}px`)
        + deviceHtml(i.device, shot, dev.w, dev.h, `left:${left}px;${top ? `top:${Math.round(capH)}px` : `bottom:${Math.round(capH)}px`}`);
    }
    case "tilted": {
      const dev = fitDevice(i.device, W * 0.82, H * 0.78);
      return caption(i, W - 2 * pad, W * 0.11, "left", `left:${pad}px;top:${Math.round(H * 0.05)}px`)
        + deviceHtml(i.device, shot, dev.w, dev.h, `left:${Math.round(W * 0.56 - dev.w / 2)}px;top:${Math.round(H * 0.3)}px;transform:rotate(-7deg);transform-origin:center top`);
    }
    case "plain": {
      const band = Math.round(H * 0.2);
      return (shot ? `<img src="${shot}" alt="" style="position:absolute;left:0;top:${band}px;width:${W}px;height:${H - band}px;object-fit:cover;object-position:top">` : "")
        + `<div style="position:absolute;left:0;top:0;width:${W}px;height:${band}px;display:flex;align-items:center;justify-content:center">`
        + caption(i, W - 2 * pad, Math.min(W * 0.075, band * 0.32), "center", "position:static")
        + `</div>`;
    }
    case "feature-graphic":
    case "og": {
      const textW = W - 2 * pad;
      return `<div style="position:absolute;left:${pad}px;top:${pad}px;right:${pad}px;bottom:${pad}px;display:flex;flex-direction:column;justify-content:center;gap:${Math.round(H * 0.06)}px">`
        + brand(i, Math.round(H * 0.16))
        + caption(i, textW, H * 0.13, "left", "position:static")
        + `</div>`;
    }
    case "ph-gallery": {
      const dev = fitDevice(i.device, W * 0.42, H * 0.98);
      return `<div style="position:absolute;left:${pad}px;top:0;height:${H}px;width:${Math.round(W * 0.5)}px;display:flex;flex-direction:column;justify-content:center;gap:${Math.round(H * 0.05)}px">`
        + brand(i, Math.round(H * 0.09))
        + caption(i, W * 0.5, H * 0.11, "left", "position:static")
        + `</div>`
        + deviceHtml(i.device, shot, dev.w, dev.h, `right:${pad}px;top:${Math.round(H * 0.1)}px`);
    }
  }
}

/** A full HTML document for the frame; screenshot it at exactly width × height. */
export function frameHtml(i: FrameInput): string {
  const W = Math.round(i.width), H = Math.round(i.height);
  if (!(W > 0 && H > 0)) throw new Error("Frame width and height must be positive");
  const inner = body({ ...i, width: W, height: H });
  const accent = i.accent ? `.cap p{color:${css(i.accent)}}` : "";
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=${W}">`
    + `<style>html{background:#fff}html,body{margin:0;padding:0;width:${W}px;height:${H}px;overflow:hidden}`
    + `body{position:relative;background:${css(i.bg)};color:${css(i.fg)};font-family:${FONT};-webkit-font-smoothing:antialiased}${accent}</style>`
    + `</head><body>${inner}</body></html>`;
}
