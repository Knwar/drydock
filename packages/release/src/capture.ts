// Automated capture (docs/release-requirements.md §7.3): Release asks an agent in the workspace to capture
// the storyline's screens with the project's own integration test, and the files it hands back attach
// themselves to their frames by name ("iphone-6.9_01-hook.png" or "01-hook.png").
import { SHOT_TARGETS, type ShotTarget } from './ported/sizes.js';
import { parseShotName } from './ported/story.js';
import type { ReleaseProps, StoryFrame } from './release.js';

/** No screens two hours after asking: the request is shown as stale. */
export const CAPTURE_STALE_MS = 2 * 3600_000;

/** The capture device a store size is taken on, as the file names say it: apple-iphone-69 → iphone-6.9. */
export function deviceOf(t: ShotTarget): string {
  const m = /^apple-(iphone|ipad)-(\d)(\d+)?$/.exec(t.id);
  if (m) return m[1] === 'iphone' ? `iphone-${m[2]}.${m[3] ?? '0'}` : `ipad-${m[2]}${m[3] ?? ''}`;
  if (t.id === 'apple-iphone-duo') return 'iphone-duo';
  return t.id.replace(/^play-/, 'android-');
}

/** The screenshot sizes a capture can be asked for: the release's own, iPhone/iPad and Play phone/tablets. */
export function captureTargets(r: ReleaseProps, asked?: string[]): ShotTarget[] {
  const mine = SHOT_TARGETS.filter((t) => r.targets.includes(t.id) && !['play-feature', 'play-icon'].includes(t.id) && (t.store === 'apple' || t.store === 'play'));
  const picked = asked?.length ? mine.filter((t) => asked.includes(t.id)) : mine;
  // one capture serves every size of the same device class: the largest of each is enough
  const seen = new Set<string>();
  return picked.filter((t) => {
    const key = `${t.store}-${/ipad|tablet/.test(t.id) ? 'tablet' : 'phone'}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/** What an agent is asked: one scene per frame, the file names, a clean status bar, made-up data, then release.screens. */
export function captureBrief(r: ReleaseProps, frames: StoryFrame[], targets: ShotTarget[], note?: string): string {
  const devices = targets.map((t) => `- ${deviceOf(t)}: a ${t.store === 'apple' ? 'simulator' : 'emulator'} whose screen is ${t.width}×${t.height} px, or the same shape (${t.label})`);
  return [
    `Release asks for the app's screens for ${r.appName || 'the app'} ${r.version}: one screenshot per frame of its storyline${r.storyTitle ? ` ("${r.storyTitle}")` : ''}, on each device below. Whoever works on the app's code takes this; if that is not you, hand it on.`,
    ...(note?.trim() ? ['', `The user adds: ${note.trim()}`] : []),
    '',
    'How:',
    '- Write (or extend) an integration test in this project that, for each frame, sets up its demo data, opens the screen in the state described and saves a screenshot. Run it on each device.',
    `- Name each file <device>_<frame id>.png, for example ${deviceOf(targets[0] ?? SHOT_TARGETS[0])}_${frames[0]?.id ?? '01-hook'}.png, and keep them in one folder of the project (screenshots/release/ is fine).`,
    '- Clean status bar first. iOS: `xcrun simctl status_bar booted override --time 9:41 --batteryState charged --batteryLevel 100 --cellularBars 4 --wifiBars 3`. Android: `adb shell settings put global sysui_demo_allowed 1`, then the `com.android.systemui.demo` broadcasts (clock 0941, full battery, full signal, notifications hidden). These commands are standard but not checked against current Xcode and Android: if one fails, say so.',
    '- Made-up demo data only: no real names, emails, phone numbers or photos of people. Remove it afterwards.',
    '- No debug banners, no developer menus, no keyboard unless the frame says so.',
    '- When the files are there, call the Release tool `release.screens` with their paths (relative to the project folder). It attaches each to its frame by name.',
    '- If you cannot capture them, call `release.capture` with `failed` set to why, in a sentence the user can act on.',
    '',
    'Devices:',
    ...devices,
    '',
    'Frames:',
    ...frames.flatMap((f) => [`## ${f.id} (${f.role})`, `- Caption: ${f.headline.replace(/\*/g, '')}${f.sub ? ` / ${f.sub}` : ''}`, `- Screen: ${f.screen}`, `- Demo data: ${f.data || 'none'}`, '']),
  ].join('\n');
}

/** Frames given the screens whose names say which frame they are; a frame that has one keeps it unless `replace`. */
export function attachShots(frames: StoryFrame[], added: string[], replace = false): { frames: StoryFrame[]; attached: Record<string, string> } {
  const attached: Record<string, string> = {};
  const byId = new Map<string, string>();
  for (const p of added) {
    const name = p.split('/').pop()!;
    const id = parseShotName(name.replace(/\.jpe?g$/i, '.png'))?.frameId ?? /^(\d{2}-[a-z0-9-]+)\.(png|jpe?g)$/i.exec(name)?.[1]?.toLowerCase();
    if (id && !byId.has(id)) byId.set(id, p);
  }
  const out = frames.map((f) => {
    const p = byId.get(f.id);
    if (!p || (f.file && !replace) || f.file === p) return f;
    attached[f.id] = p;
    return { ...f, file: p };
  });
  return { frames: out, attached };
}

/** How a captured screen fits the sizes it is for: off in shape by more than 3%, or smaller (it would be scaled up). */
export function fitWarnings(width: number, height: number, targets: ShotTarget[]): string[] {
  if (!width || !height) return [];
  const out: string[] = [];
  for (const t of targets) {
    const want = Math.min(t.width, t.height) / Math.max(t.width, t.height);
    const have = Math.min(width, height) / Math.max(width, height);
    if (Math.abs(have - want) / want > 0.03) out.push(`${width}×${height} is a different shape from ${t.label} (${t.width}×${t.height}): it will be fitted, with space around it`);
    else if (Math.min(width, height) < Math.min(t.width, t.height)) out.push(`${width}×${height} is smaller than ${t.label} (${t.width}×${t.height}): it will be scaled up and may look soft`);
  }
  return out;
}

/** The capture as the page shows it. */
export function captureView(r: ReleaseProps, frames: StoryFrame[], nowMs = Date.now()) {
  const have = frames.filter((f) => f.file).length;
  const status = r.captureStatus ?? 'none';
  const stale = status === 'asked' && !!r.captureAskedAt && nowMs - Date.parse(r.captureAskedAt) > CAPTURE_STALE_MS;
  return { status, askedAt: r.captureAskedAt ?? null, note: r.captureNote ?? null, have, of: frames.length, stale, targets: captureTargets(r).map((t) => ({ id: t.id, label: t.label, device: deviceOf(t) })) };
}
