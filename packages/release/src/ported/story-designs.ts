// The designs a story's screenshot set can be rendered in (Release › Screenshots). Pure: Release renders these
// with Chrome on this machine (src/render.ts).
//
// Every frame is laid out in two units so one design works at every store size: U is 1% of the width (horizontal
// placement) and T is 1% of min(width, height × 0.46) (type and vertical placement). On a 6.9" iPhone both are the
// same; on shorter or wider canvases (Play phone, iPad) T is smaller, so captions and spacing shrink to fit.
// Fonts ship with the package (fonts/, fetched once by tools/fetch-release-fonts.py, OFL) and come in as `fontCss`,
// @font-face rules with the files inlined: the page loads nothing. Everything else is inline too.
import { escapeHtml } from "./frames.js";

export const STORY_DESIGNS = [
  { id: "edit", name: "Editorial", blurb: "Warm paper, a large serif headline with an italic keyword, a frameless screen on alternate sides and an enlarged detail. The last frame is dark.", fonts: ["Instrument+Serif:ital@0;1", "Inter:wght@400;500;600"] },
  { id: "mesh", name: "Soft Mesh", blurb: "Soft pastel colour that drifts each frame, a bold headline with the keyword in colour and a light phone running off the bottom.", fonts: ["Plus+Jakarta+Sans:wght@500;800", "Inter:wght@400;500;600"] },
  { id: "note", name: "Annotated", blurb: "The real screen on graph paper with a red marker ring around the detail and a handwritten sticky note.", fonts: ["Archivo:wght@600;800", "Caveat:wght@600;700", "Inter:wght@400;500;600"] },
  { id: "band", name: "Split", blurb: "A brand-colour band with a curved edge carries the headline; the screen sits large on warm white over it.", fonts: ["Outfit:wght@700", "Inter:wght@400;500;600"] },
  { id: "talk", name: "Bubble", blurb: "The headline is a chat message in a white speech bubble on soft blue, pointing at the screen below.", fonts: ["Figtree:wght@800", "Inter:wght@400;500;600"] },
  { id: "night", name: "Midnight", blurb: "Deep green-black, the light screen in a thin gold frame and the headline underneath with a gold keyword.", fonts: ["Sora:wght@600", "Inter:wght@400;500;600"] },
  { id: "stack", name: "Stack", blurb: "The screen is the top sheet of a small fanned stack of coloured sheets; heavy headline with a mint highlight.", fonts: ["Hanken+Grotesk:wght@800", "Inter:wght@400;500;600"] },
  { id: "clay", name: "Clay", blurb: "One soft pastel per frame and a chunky rounded slab holding the screen; rounded heavy headline.", fonts: ["Nunito:wght@700;800;900", "Inter:wght@400;500;600"] },
] as const;

export type StoryDesign = (typeof STORY_DESIGNS)[number]["id"];
export const STORY_DESIGN_IDS = STORY_DESIGNS.map((d) => d.id) as [StoryDesign, ...StoryDesign[]];
export const DEFAULT_DESIGN: StoryDesign = "edit";
/** Designs that use the frame's marked region (the zoomed detail or the marker ring). */
export const USES_CALLOUT: StoryDesign[] = ["edit", "mesh", "note"];

export type Box = { x: number; y: number; w: number; h: number };

export type StoryFrameInput = {
  design: StoryDesign;
  width: number;
  height: number;
  store: "apple" | "play";
  tablet: boolean;
  kind: "intro" | "story";
  /** place in the whole set, the intro included (0-based) */
  index: number;
  /** place among the story frames and how many there are (the intro doesn't count) */
  storyIndex: number;
  storyCount: number;
  /** "*word*" marks the keyword */
  headline: string;
  sub?: string;
  /** a short handwritten line (Annotated) */
  note?: string;
  /** the raw screenshot: a data: URL, or the dashboard's own /api/files/raw URL for previews */
  screenshot: string;
  /** the raw screenshot's width / height */
  aspect: number;
  callout?: Box | null;
  appName: string;
  icon?: string;
  /** Split's band colour (hex) */
  brand?: string;
  /** @font-face rules for the design's fonts (Drydock ships them: nothing is fetched while rendering) */
  fontCss?: string;
  /** the intro frame's tags and three screens */
  intro?: { tags: string[]; screens: string[] };
};

const GRAIN = `url("data:image/svg+xml,%3Csvg xmlns='http://www.w3.org/2000/svg' width='160' height='160'%3E%3Cfilter id='n'%3E%3CfeTurbulence type='fractalNoise' baseFrequency='.85' numOctaves='2' stitchTiles='stitch'/%3E%3C/filter%3E%3Crect width='100%25' height='100%25' filter='url(%23n)'/%3E%3C/svg%3E")`;

const r1 = (v: number) => (Number.isFinite(v) ? Math.round(v * 10) / 10 : 0);
const px = (v: number) => `${r1(v)}px`;

/** A screenshot URL we are willing to put in a page: base64 data, or the dashboard's own raw-file route. */
function imgUrl(v: string | undefined): string {
  if (!v) return "";
  if (/^data:image\/[a-z+.-]+;base64,[A-Za-z0-9+/=]+$/i.test(v) || /^\/api\/files\/raw\?path=[^"'<>\s()\\]+$/.test(v)) return escapeHtml(v);
  throw new Error("Screenshots must be base64 data:image URLs");
}

const HEX = /^#[0-9a-f]{3,8}$/i;

/** Escapes the headline and turns its one "*keyword*" into <em>. Stray asterisks are dropped. */
export function keywordHtml(text: string): string {
  const parts = text.split("*");
  return parts.map((p, i) => (i % 2 === 1 && i < parts.length - 1 ? `<em>${escapeHtml(p)}</em>` : escapeHtml(p))).join("");
}

/** The headline without its keyword marks. */
export const plainHeadline = (text: string) => text.replace(/\*/g, "");

type Ctx = StoryFrameInput & { W: number; H: number; U: number; T: number; shot: string };

function units(i: StoryFrameInput): Ctx {
  const W = Math.round(i.width), H = Math.round(i.height);
  if (!(W > 0 && H > 0)) throw new Error("Frame width and height must be positive");
  const aspect = i.aspect > 0.2 && i.aspect < 3 ? i.aspect : 0.46;
  return { ...i, aspect, W, H, U: W / 100, T: Math.min(W, H * 0.46) / 100, shot: imgUrl(i.screenshot) };
}

/** A screen box: `left`/`width` in U, `top` in T; narrower on tablets (their screenshots are wide), same centre. */
function box(c: Ctx, left: number, top: number, width: number): Box {
  const s = c.tablet ? 0.8 : 1;
  const w = width * c.U * s;
  return { x: left * c.U + (width * c.U - w) / 2, y: top * c.T, w, h: w / c.aspect };
}

const screenDiv = (c: Ctx, b: Box, cls: string, style = "", url = c.shot) =>
  `<div class="sc ${cls}" style="left:${px(b.x)};top:${px(b.y)};width:${px(b.w)};height:${px(b.h)};background-image:url('${url}');${style}"></div>`;

/** The marked region, enlarged into a card near where it sits on the screen. */
function card(c: Ctx, sb: Box, x: number, w: number, cls = "crop"): string {
  const r = c.callout;
  if (!r || !(r.w > 0.02 && r.h > 0.01) || !c.shot) return "";
  const ratio = (r.w / r.h) * c.aspect;
  const h = w / ratio;
  const centre = sb.y + (r.y + r.h / 2) * sb.h;
  const top = Math.max(sb.y + 4 * c.T, Math.min(c.H - h - 6 * c.T, centre - h / 2));
  const posX = r.w >= 1 ? 0 : (r.x / (1 - r.w)) * 100, posY = r.h >= 1 ? 0 : (r.y / (1 - r.h)) * 100;
  return `<div class="${cls}" style="left:${px(x)};top:${px(top)};width:${px(w)};height:${px(h)};background-image:url('${c.shot}');background-size:${r1(100 / r.w)}% auto;background-position:${r1(posX)}% ${r1(posY)}%"></div>`;
}

const cap = (c: Ctx, withSub: boolean, style = "", cls = "cap") =>
  `<div class="${cls}" style="${style}"><span class="h">${keywordHtml(c.headline)}</span>${withSub && c.sub ? `<span class="s">${escapeHtml(c.sub)}</span>` : ""}</div>`;

// ---- intro frame pieces ----

function iconDiv(c: Ctx, size: number, left: number, top: number, style = ""): string {
  const url = imgUrl(c.icon);
  const common = `left:${px(left)};top:${px(top)};width:${px(size)};height:${px(size)};${style}`;
  return url
    ? `<div class="icon" style="${common};background-image:url('${url}')"></div>`
    : `<div class="icon mark" style="${common};font-size:${px(size * 0.5)}">${escapeHtml((c.appName.trim()[0] ?? "?").toUpperCase())}</div>`;
}

function fan(c: Ctx): string {
  const screens = (c.intro?.screens ?? []).filter(Boolean).slice(0, 3);
  if (!screens.length) return "";
  while (screens.length < 3) screens.push(screens[screens.length - 1]);
  const fw = (c.tablet ? 40 : 50) * c.T, fh = fw / c.aspect;
  const x2 = c.W / 2 - fw / 2;
  const at = [
    { x: x2 - 0.62 * fw, y: 110 * c.T, rot: -10, z: 3 },
    { x: x2, y: 100 * c.T, rot: 0, z: 4 },
    { x: x2 + 0.62 * fw, y: 110 * c.T, rot: 10, z: 3 },
  ];
  return at.map((a, k) => `<div class="fan" style="left:${px(a.x)};top:${px(a.y)};width:${px(fw)};height:${px(fh)};z-index:${a.z};${a.rot ? `transform:rotate(${a.rot}deg);` : ""}background-image:url('${imgUrl(screens[k])}')"></div>`).join("");
}

function tags(c: Ctx, style: string): string {
  const t = (c.intro?.tags ?? []).map((x) => x.trim()).filter(Boolean).slice(0, 4);
  return t.length ? `<div class="tags" style="${style}">${t.map((x) => `<span>${escapeHtml(x)}</span>`).join("")}</div>` : "";
}

/** Icon, name, promise, tags, three screens: placed per design. `centred` puts icon and name in the middle. */
function intro(c: Ctx, o: { centred: boolean; iconTop: number; nameTop: number; capTop: number; tagsTop: number; iconSize?: number; capStyle?: string; capCls?: string; iconStyle?: string; extra?: string }): string {
  const size = (o.iconSize ?? 17) * c.T;
  const left = o.centred ? (c.W - size) / 2 : 7 * c.U;
  const nameStyle = o.centred ? `left:0;right:0;top:${px(o.nameTop * c.T)};text-align:center` : `left:${px(left + size + 4 * c.T)};top:${px(o.nameTop * c.T)}`;
  const capStyle = o.capStyle ?? `left:${px(7 * c.U)};right:${px(7 * c.U)};top:${px(o.capTop * c.T)}${o.centred ? ";text-align:center" : ""}`;
  const tagStyle = `left:${px(6 * c.U)};right:${px(6 * c.U)};top:${px(o.tagsTop * c.T)}${o.centred ? ";justify-content:center" : ""}`;
  return (o.extra ?? "") + iconDiv(c, size, left, o.iconTop * c.T, o.iconStyle) + `<div class="name" style="${nameStyle}">${escapeHtml(c.appName)}</div>`
    + cap(c, false, capStyle, o.capCls ?? "cap") + tags(c, tagStyle) + fan(c);
}

// ---- per-frame colour sets ----
const CLAY = [["#e7e0fb", "#a995f0", "#4326b8"], ["#fde2d2", "#f5a27c", "#a8360f"], ["#dcf1e3", "#7fcba0", "#145c3b"], ["#dbe9fb", "#86b4f2", "#1846a3"], ["#fbefc4", "#f0c95a", "#6f4b00"], ["#fbdde7", "#f29bb8", "#9c1a4e"]];
const STACK = ["#f0b454", "#ef8f6b", "#8fb8ee", "#c7a6f2", "#7fcba0"];

// ---- designs ----

function editorial(c: Ctx): { css: string; body: string } {
  const { U, T } = c;
  const dark = c.kind === "story" && c.storyCount > 2 && c.storyIndex === c.storyCount - 1;
  const css = `
.l{background:radial-gradient(70% 40% at 80% 18%,${dark ? "rgba(194,86,47,.28)" : "rgba(242,201,160,.45)"},transparent 70%),${dark ? "#1f1b16" : "#f4efe6"}}
.g{opacity:${dark ? ".06" : ".08"};${dark ? "mix-blend-mode:screen;" : ""}}
.cap{color:${dark ? "#f4ede2" : "#221d17"};font-family:"Instrument Serif",Georgia,serif}
.h{font-size:${px(10.2 * T)};font-weight:400;letter-spacing:-.01em;line-height:1.02}
.h em{font-style:italic;color:${dark ? "#f0a27e" : "#c2562f"}}
.s{font-family:Inter,system-ui,sans-serif;font-size:${px(3.5 * T)};color:${dark ? "#b7ab9c" : "#6b6258"};max-width:${px(70 * U)};margin-top:${px(3 * T)}}
.sc{border-radius:${px(5 * U)};box-shadow:0 0 0 ${px(0.3 * U)} rgba(0,0,0,.06),0 ${px(18 * U)} ${px(30 * U)} rgba(60,40,20,.18)}
.crop{border-radius:${px(4 * U)};box-shadow:0 0 0 ${px(0.4 * U)} rgba(0,0,0,.06),0 ${px(12 * U)} ${px(24 * U)} rgba(60,40,20,.28)}
.name{font-family:"Instrument Serif",serif;font-size:${px(6.5 * T)};color:#221d17}
.tags span{background:rgba(194,86,47,.1);color:#8a3b1f}`;
  if (c.kind === "intro") return { css, body: intro(c, { centred: false, iconTop: 8.5, nameTop: 13.5, capTop: 32, tagsTop: 88, capStyle: `left:${px(8 * U)};right:${px(10 * U)};top:${px(32 * T)}` }) };
  const left = c.storyIndex % 2 === 0;
  const sb = box(c, left ? -12 : 28, 60, 84);
  return { css, body: cap(c, true, `left:${px(8 * U)};right:${px(10 * U)};top:${px(8.5 * T)}`) + screenDiv(c, sb, "") + card(c, sb, (left ? 30 : 6) * U, 64 * U) };
}

function mesh(c: Ctx): { css: string; body: string } {
  const { U, T } = c;
  const css = `
.l{background:radial-gradient(60% 34% at 18% 30%,rgba(201,184,255,.75),transparent 70%),radial-gradient(55% 30% at 86% 52%,rgba(255,194,220,.7),transparent 70%),radial-gradient(70% 34% at 40% 92%,rgba(255,211,184,.75),transparent 70%),#fafafc;filter:hue-rotate(${c.index * 24}deg)}
.cap{text-align:center;color:#111318;font-family:"Plus Jakarta Sans",Inter,sans-serif}
.h{font-size:${px(8.2 * T)};font-weight:800;letter-spacing:-.02em}
.h em{color:#6a46ff}
.s{font-family:Inter,system-ui,sans-serif;font-size:${px(3.6 * T)};color:#555b66;margin-top:${px(3 * T)}}
.ph{position:absolute;z-index:3;background:#f4f4f6;box-shadow:0 0 0 ${px(0.5 * U)} #d9dae0,0 ${px(14 * U)} ${px(26 * U)} rgba(30,20,70,.16),0 ${px(2 * U)} ${px(4 * U)} rgba(0,0,0,.08)}
.island{position:absolute;z-index:4;background:#050507}
.sc.flat{border-radius:${px(5 * U)};box-shadow:0 0 0 ${px(0.4 * U)} rgba(0,0,0,.06),0 ${px(14 * U)} ${px(26 * U)} rgba(30,20,70,.16)}
.crop{border-radius:${px(4.5 * U)};box-shadow:0 0 0 ${px(2 * U)} #fff,0 ${px(10 * U)} ${px(22 * U)} rgba(30,20,70,.22)}
.name{font-family:"Plus Jakarta Sans",Inter,sans-serif;font-size:${px(4.6 * T)};font-weight:800;color:#111318}
.tags span{background:rgba(255,255,255,.75);color:#3d3470}`;
  if (c.kind === "intro") return { css, body: intro(c, { centred: true, iconTop: 9, nameTop: 29, capTop: 40, tagsTop: 82 }) };
  const capHtml = cap(c, true, `left:${px(7 * U)};right:${px(7 * U)};top:${px(8.5 * T)}`);
  const outer = box(c, 10, 66, 80);
  // Google Play discourages device frames, so Play gets the bare screen in the same place
  if (c.store === "play") return { css, body: capHtml + screenDiv(c, outer, "flat") + card(c, outer, 12 * U, 76 * U) };
  const pad = (c.tablet ? 2 : 2.3) * U;
  const inner: Box = { x: outer.x + pad, y: outer.y + pad, w: outer.w - 2 * pad, h: (outer.w - 2 * pad) / c.aspect };
  const radius = (c.tablet ? 5 : 12) * U, innerR = (c.tablet ? 3.5 : 9.8) * U;
  const island = c.tablet ? "" : `<div class="island" style="left:${px(inner.x + inner.w / 2 - 11 * U)};top:${px(inner.y + 2.4 * U)};width:${px(22 * U)};height:${px(6.2 * U)};border-radius:${px(5 * U)}"></div>`;
  return {
    css,
    body: capHtml + `<div class="ph" style="left:${px(outer.x)};top:${px(outer.y)};width:${px(outer.w)};height:${px(inner.h + 2 * pad)};border-radius:${px(radius)}"></div>`
      + screenDiv(c, inner, "", `border-radius:${px(innerR)}`) + island + card(c, inner, 12 * U, 76 * U),
  };
}

function annotated(c: Ctx): { css: string; body: string } {
  const { U, T } = c;
  const css = `
.l{background-color:#fbfaf6;background-image:linear-gradient(rgba(47,107,79,.09) 1px,transparent 1px),linear-gradient(90deg,rgba(47,107,79,.09) 1px,transparent 1px);background-size:${px(5.4 * U)} ${px(5.4 * U)}}
.g{display:none}
.cap{color:#17211c;font-family:Archivo,Inter,sans-serif}
.h{font-size:${px(8.8 * T)};font-weight:800;letter-spacing:-.02em}
.h em{color:#2f6b4f}
.sc{border-radius:${px(5 * U)};box-shadow:0 0 0 ${px(0.5 * U)} #17211c,${px(1.6 * U)} ${px(1.6 * U)} 0 ${px(0.5 * U)} #17211c}
.ring,.arrow{position:absolute;z-index:7;overflow:visible}
.ring path,.arrow path{fill:none;stroke:#e5482d;stroke-linecap:round;stroke-linejoin:round;vector-effect:non-scaling-stroke}
.ring path{stroke-width:${px(1.1 * U)}}
.arrow{z-index:9}
.arrow path{stroke-width:${px(1 * U)}}
.sticky{position:absolute;z-index:9;box-sizing:border-box;width:${px(52 * U)};padding:${px(3 * T)} ${px(3.4 * U)};background:#ffe772;color:#1e2420;font-family:Caveat,cursive;font-size:${px(6.4 * T)};font-weight:700;line-height:1.02;box-shadow:0 ${px(4 * U)} ${px(8 * U)} rgba(0,0,0,.18)}
.sticky::before{content:"";position:absolute;top:${px(-2.2 * T)};left:50%;width:${px(18 * U)};height:${px(4.4 * T)};transform:translateX(-50%) rotate(-3deg);background:rgba(255,255,255,.55)}
.icon{box-shadow:0 0 0 ${px(0.5 * U)} #17211c,${px(1 * U)} ${px(1 * U)} 0 ${px(0.5 * U)} #17211c}
.name{font-family:Caveat,cursive;font-size:${px(8 * T)};font-weight:700;color:#2f6b4f}
.fan{box-shadow:0 0 0 ${px(0.5 * U)} #17211c,${px(1.4 * U)} ${px(1.4 * U)} 0 ${px(0.5 * U)} #17211c}
.tags span{background:#ffe772;color:#1e2420;font-family:Caveat,cursive;font-size:${px(5 * T)};font-weight:700;border-radius:${px(1 * U)};transform:rotate(-2deg)}`;
  if (c.kind === "intro") return { css, body: intro(c, { centred: false, iconTop: 8.5, nameTop: 12, capTop: 34, tagsTop: 86 }) };
  const sb = box(c, 12, 58, 76);
  let marks = "";
  const text = (c.note || c.sub || "").trim();
  const r = c.callout;
  const sx = (c.storyIndex % 2 ? 6 : 42) * U;
  const rot = c.storyIndex % 2 ? -3 : 3;
  if (r && r.w > 0.02 && r.h > 0.01) {
    const bx = sb.x + r.x * sb.w, by = sb.y + r.y * sb.h, bw = r.w * sb.w, bh = r.h * sb.h, pad = 2.5 * U;
    marks += `<svg class="ring" viewBox="0 0 100 100" preserveAspectRatio="none" style="left:${px(bx - pad)};top:${px(by - pad)};width:${px(bw + 2 * pad)};height:${px(bh + 2 * pad)}"><path d="M52 3 C 82 2, 99 18, 98 50 C 97 84, 76 98, 48 97 C 18 96, 2 80, 2 50 C 2 22, 20 5, 56 7"/></svg>`;
    if (text) {
      const below = r.y + r.h / 2 < 0.55;
      const sTop = Math.max(sb.y, Math.min(c.H - 30 * T, below ? by + bh + 16 * T : by - 40 * T));
      const ax = sx + 26 * U;
      const ay = below ? by + bh + pad : sTop + 26 * T;
      const aH = Math.max(6 * T, below ? sTop - ay : by - pad - ay);
      marks += `<svg class="arrow" viewBox="0 0 20 100" preserveAspectRatio="none" style="left:${px(ax - 5 * U)};top:${px(ay)};width:${px(10 * U)};height:${px(aH)};${below ? "" : "transform:scaleY(-1)"}"><path d="M10 98 C 2 70, 18 40, 10 4 M3 16 L10 3 L17 14"/></svg>`;
      marks += `<div class="sticky" style="left:${px(sx)};top:${px(sTop)};transform:rotate(${rot}deg)">${escapeHtml(text)}</div>`;
    }
  } else if (text) {
    marks += `<div class="sticky" style="left:${px(sx)};top:${px(c.H - 40 * T)};transform:rotate(${rot}deg)">${escapeHtml(text)}</div>`;
  }
  return { css, body: cap(c, false, `left:${px(7 * U)};right:${px(7 * U)};top:${px(8.5 * T)}`) + screenDiv(c, sb, "") + marks };
}

function split(c: Ctx): { css: string; body: string } {
  const { U, T } = c;
  const band = c.brand && HEX.test(c.brand) ? c.brand : "#245a43";
  const css = `
.l{background:#fbf8f1}
.g{display:none}
.top{position:absolute;z-index:2;left:0;right:0;top:0;background:${band};border-radius:0 0 50% 50% / 0 0 ${px(9 * T)} ${px(9 * T)}}
.cap{color:#fbf8f1;font-family:Outfit,Inter,system-ui,sans-serif}
.h{font-size:${px(9.4 * T)};font-weight:700;letter-spacing:-.02em;line-height:1.04}
.h em{color:#ffd98a}
.s{font-family:Inter,system-ui,sans-serif;font-weight:500;font-size:${px(3.5 * T)};color:#e9efe6;margin-top:${px(3 * T)}}
.sc{border-radius:${px(5.5 * U)};box-shadow:0 0 0 ${px(0.4 * U)} rgba(20,40,30,.14),0 ${px(10 * U)} ${px(22 * U)} rgba(15,40,28,.3)}
.icon{box-shadow:0 0 0 ${px(0.8 * U)} rgba(251,248,241,.3)}
.name{font:700 ${px(5.6 * T)}/1.2 Outfit,Inter,sans-serif;color:#fbf8f1}
.tags span{color:#fbf8f1;box-shadow:inset 0 0 0 ${px(0.4 * U)} rgba(251,248,241,.6)}
.fan{box-shadow:0 0 0 ${px(0.4 * U)} rgba(20,40,30,.14),0 ${px(10 * U)} ${px(20 * U)} rgba(15,40,28,.3)}`;
  const top = (h: number) => `<div class="top" style="height:${px(h * T)}"></div>`;
  if (c.kind === "intro") return { css, body: intro(c, { centred: false, iconTop: 8.5, nameTop: 13.5, capTop: 33, tagsTop: 70, extra: top(100) }) };
  return { css, body: top(86) + cap(c, true, `left:${px(7 * U)};right:${px(7 * U)};top:${px(8.5 * T)}`) + screenDiv(c, box(c, 12, 55, 76), "") };
}

function bubble(c: Ctx): { css: string; body: string } {
  const { U, T } = c;
  const css = `
.l{background:#dbe6f7}
.g{display:none}
.cap{box-sizing:border-box;padding:${px(5 * T)} ${px(6 * U)} ${px(5.4 * T)};background:#fff;border-radius:${px(8 * U)};color:#101828;font-family:Figtree,Inter,system-ui,sans-serif;box-shadow:0 ${px(5 * U)} ${px(12 * U)} rgba(30,60,120,.16)}
.cap::after{content:"";position:absolute;left:${px(12 * U)};bottom:${px(-3 * T)};width:${px(7.5 * T)};height:${px(7.5 * T)};background:#fff;border-radius:0 0 ${px(1.8 * U)} 0;transform:rotate(45deg)}
.h,.s{position:relative;z-index:1}
.h{font-size:${px(8.8 * T)};font-weight:800;letter-spacing:-.02em;line-height:1.05}
.h em{color:#2456e6}
.s{font-family:Inter,system-ui,sans-serif;font-weight:500;font-size:${px(3.5 * T)};color:#475467;margin-top:${px(2.6 * T)}}
.sc{border-radius:${px(5.5 * U)} ${px(5.5 * U)} 0 0;box-shadow:0 0 0 ${px(0.4 * U)} rgba(30,60,120,.12),0 ${px(8 * U)} ${px(18 * U)} rgba(30,60,120,.2)}
.name{font:800 ${px(5.6 * T)}/1.2 Figtree,Inter,sans-serif;color:#101828}
.tags span{background:#2456e6;color:#fff}
.fan{box-shadow:0 0 0 ${px(0.4 * U)} rgba(30,60,120,.12),0 ${px(10 * U)} ${px(20 * U)} rgba(30,60,120,.22)}`;
  const side = `left:${px(6 * U)};right:${px(6 * U)}`;
  if (c.kind === "intro") return { css, body: intro(c, { centred: false, iconTop: 7, nameTop: 11, capTop: 27, tagsTop: 75, iconSize: 15, capStyle: `${side};top:${px(27 * T)}` }) };
  // the bubble grows upwards from just above the screen, so long captions never cover it
  return { css, body: cap(c, true, `${side};bottom:${px(c.H - 59 * T)}`) + screenDiv(c, box(c, 15, 65, 70), "") };
}

function midnight(c: Ctx): { css: string; body: string } {
  const { U, T } = c;
  const css = `
.l{background:linear-gradient(180deg,#18221e,#0d1311)}
.g{mix-blend-mode:screen;opacity:.05}
.cap{color:#f6f2e7;text-align:center;font-family:Sora,Inter,system-ui,sans-serif}
.h{font-size:${px(8.6 * T)};font-weight:600;letter-spacing:-.03em;line-height:1.08}
.h em{color:#e8c77e}
.s{font-family:Inter,system-ui,sans-serif;font-weight:500;font-size:${px(3.5 * T)};color:#c3cac4;margin-top:${px(2.6 * T)}}
.sc{border-radius:${px(5 * U)};outline:${px(0.5 * U)} solid #d9b56a;outline-offset:${px(2.2 * U)};box-shadow:0 ${px(10 * U)} ${px(20 * U)} rgba(0,0,0,.5)}
.icon{box-shadow:0 0 0 ${px(0.5 * U)} #0d1311,0 0 0 ${px(1 * U)} #d9b56a}
.name{font:600 ${px(5.2 * T)}/1.2 Sora,Inter,sans-serif;color:#f6f2e7}
.tags span{color:#e8c77e;box-shadow:inset 0 0 0 ${px(0.4 * U)} #d9b56a}
.fan{box-shadow:0 0 0 ${px(0.5 * U)} #d9b56a,0 ${px(10 * U)} ${px(20 * U)} rgba(0,0,0,.5)}`;
  if (c.kind === "intro") return { css, body: intro(c, { centred: true, iconTop: 10, nameTop: 31, capTop: 42, tagsTop: 76 }) };
  // the screen shrinks to leave the caption its space at the bottom
  const capH = 48 * T, top = 9 * T;
  const limit = c.H - capH - 8 * T;
  const want = box(c, 15, 9, 70);
  const w = Math.min(want.w, Math.max(20 * U, (limit - top) * c.aspect));
  const sb: Box = { x: (c.W - w) / 2, y: top, w, h: w / c.aspect };
  return {
    css,
    body: screenDiv(c, sb, "") + cap(c, true, `left:${px(6 * U)};right:${px(6 * U)};top:${px(c.H - capH - 4 * T)};bottom:${px(4 * T)};display:flex;flex-direction:column;justify-content:center`),
  };
}

function stack(c: Ctx): { css: string; body: string } {
  const { U, T } = c;
  const back = STACK[c.index % STACK.length];
  const css = `
.l{background:#f5f3ee}
.g{display:none}
.cap{color:#14161a;font-family:"Hanken Grotesk",Inter,system-ui,sans-serif}
.h{font-size:${px(9.2 * T)};font-weight:800;letter-spacing:-.03em;line-height:1.05}
.h em{background:#bfe9cd;padding:0 ${px(1.2 * U)};margin:0 ${px(-1.2 * U)};border-radius:${px(1.2 * U)};-webkit-box-decoration-break:clone;box-decoration-break:clone}
.s{font-family:Inter,system-ui,sans-serif;font-weight:500;font-size:${px(3.5 * T)};color:#4a4f57;margin-top:${px(3 * T)}}
.sheet{position:absolute;border-radius:${px(5.5 * U)}}
.sc{border-radius:${px(5.5 * U)};box-shadow:0 0 0 ${px(0.4 * U)} rgba(20,22,26,.12),0 ${px(6 * U)} ${px(14 * U)} rgba(20,22,26,.2)}
.name{font:800 ${px(5.6 * T)}/1.2 "Hanken Grotesk",Inter,sans-serif;color:#14161a}
.tags span{color:#14161a;box-shadow:inset 0 0 0 ${px(0.4 * U)} #14161a}
.fan{box-shadow:0 0 0 ${px(0.4 * U)} rgba(20,22,26,.12),0 ${px(8 * U)} ${px(18 * U)} rgba(20,22,26,.22)}`;
  if (c.kind === "intro") return { css, body: intro(c, { centred: false, iconTop: 8.5, nameTop: 13.5, capTop: 33, tagsTop: 71 }) };
  const sb = box(c, 10, 59, 72);
  const at = `left:${px(sb.x)};top:${px(sb.y)};width:${px(sb.w)};height:${px(sb.h)}`;
  const sheets = `<div class="sheet" style="${at};z-index:1;background:${back};transform:translate(${px(10 * U)},${px(-4.4 * T)}) rotate(5.2deg)"></div>`
    + `<div class="sheet" style="${at};z-index:2;background:#2f6b4f;transform:translate(${px(5 * U)},${px(-2.4 * T)}) rotate(2.6deg)"></div>`;
  return { css, body: sheets + cap(c, true, `left:${px(7 * U)};right:${px(7 * U)};top:${px(8.5 * T)}`) + screenDiv(c, sb, "") };
}

function clay(c: Ctx): { css: string; body: string } {
  const { U, T } = c;
  const [bg, slab, deep] = CLAY[c.index % CLAY.length];
  const css = `
.l{background:radial-gradient(120% 60% at 15% 0%,rgba(255,255,255,.6),transparent 65%),${bg}}
.g{display:none}
.cap{text-align:center;color:#1d1b2e;font-family:Nunito,Inter,system-ui,sans-serif}
.h{font-size:${px(9.6 * T)};font-weight:900;letter-spacing:-.02em;line-height:1.06}
.h em{color:${deep}}
.s{font-family:Nunito,Inter,system-ui,sans-serif;font-weight:700;font-size:${px(3.6 * T)};color:#45425c;margin-top:${px(2.6 * T)}}
.slab{position:absolute;z-index:2;border-radius:${px(13 * U)};background:${slab};box-shadow:inset ${px(1.2 * U)} ${px(1.6 * U)} ${px(2.6 * U)} rgba(255,255,255,.6),inset ${px(-1.6 * U)} ${px(-1.6 * U)} ${px(3 * U)} rgba(0,0,0,.16),0 ${px(10 * U)} ${px(18 * U)} rgba(50,35,90,.26),0 ${px(2 * U)} ${px(4 * U)} rgba(50,35,90,.16)}
.sc{border-radius:${px(8.5 * U)} ${px(8.5 * U)} 0 0;box-shadow:0 0 0 ${px(0.5 * U)} rgba(0,0,0,.1)}
.icon{border-radius:${px(5 * U)};box-shadow:0 0 0 ${px(1.4 * U)} ${slab},0 ${px(5 * U)} ${px(9 * U)} ${px(1 * U)} rgba(50,35,90,.26)}
.name{font:900 ${px(5.6 * T)}/1.2 Nunito,Inter,sans-serif;color:#1d1b2e}
.tags span{font-family:Nunito,Inter,sans-serif;font-weight:800;background:#fff;color:${deep};box-shadow:0 ${px(1.2 * U)} ${px(2.4 * U)} rgba(50,35,90,.16)}
.fan{border-radius:${px(7 * U)};box-shadow:0 0 0 ${px(2 * U)} ${slab},0 ${px(10 * U)} ${px(18 * U)} ${px(2 * U)} rgba(50,35,90,.26)}`;
  if (c.kind === "intro") return { css, body: intro(c, { centred: true, iconTop: 9, nameTop: 30, capTop: 41, tagsTop: 76 }) };
  const sb = box(c, 14, 62, 72);
  const slabDiv = `<div class="slab" style="left:${px(sb.x - 5 * U)};top:${px(sb.y - 5 * T)};width:${px(sb.w + 10 * U)};height:${px(c.H)}"></div>`;
  return { css, body: slabDiv + cap(c, true, `left:${px(7 * U)};right:${px(7 * U)};top:${px(8.5 * T)}`) + screenDiv(c, sb, "") };
}

const BUILD: Record<StoryDesign, (c: Ctx) => { css: string; body: string }> = { edit: editorial, mesh, note: annotated, band: split, talk: bubble, night: midnight, stack, clay };


/** A full HTML document for one frame of a story set; screenshot it at exactly width × height. */
export function storyFrameHtml(input: StoryFrameInput): string {
  const c = units(input);
  const design = BUILD[c.design] ? c.design : DEFAULT_DESIGN;
  const { css, body } = BUILD[design](c);
  const { U, T } = c;
  return `<!doctype html><html><head><meta charset="utf-8"><meta name="viewport" content="width=${c.W}">`
    + (input.fontCss ? `<style>${input.fontCss.replace(/<\//g, "<\\/")}</style>` : "")
    + `<style>html,body{margin:0;padding:0;width:${c.W}px;height:${c.H}px;overflow:hidden}`
    + `body{position:relative;isolation:isolate;background:#fff;font-family:Inter,system-ui,sans-serif;-webkit-font-smoothing:antialiased}`
    + `.l{position:absolute;inset:0;z-index:0}.g{position:absolute;inset:0;z-index:1;pointer-events:none;background-image:${GRAIN};background-size:${px(12 * U)};mix-blend-mode:multiply;opacity:.05}`
    + `.cap{position:absolute;z-index:8}.h{display:block;line-height:1.06}.h em{font-style:normal}.s{display:block;line-height:1.32}`
    + `.sc{position:absolute;z-index:3;background-size:cover;background-position:top center}.crop{position:absolute;z-index:6;background-repeat:no-repeat}`
    + `.icon{position:absolute;z-index:8;border-radius:${px(4 * U)};background-size:cover;background-position:center;box-shadow:0 ${px(3 * U)} ${px(6 * U)} rgba(0,0,0,.18)}`
    + `.icon.mark{display:flex;align-items:center;justify-content:center;background:#2f6b4f;color:#fff;font-weight:800}`
    + `.name{position:absolute;z-index:8;font-size:${px(4.6 * T)};font-weight:700}`
    + `.tags{position:absolute;z-index:8;display:flex;flex-wrap:wrap;gap:${px(1.8 * U)}}.tags span{font:600 ${px(3.4 * T)}/1.2 Inter,system-ui,sans-serif;border-radius:${px(99 * U)};padding:${px(1.1 * T)} ${px(2.6 * U)}}`
    + `.fan{position:absolute;background-size:cover;background-position:top center;border-radius:${px(5 * U)};box-shadow:0 0 0 ${px(0.4 * U)} rgba(0,0,0,.08),0 ${px(10 * U)} ${px(20 * U)} rgba(0,0,0,.22)}`
    + css.replace(/\n/g, "")
    + `</style></head><body><div class="l"></div><div class="g"></div>${body}</body></html>`;
}
