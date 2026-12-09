// The data inventory (docs/release-requirements.md §10, §13): what the project's dependency, permission and
// privacy-manifest files say the app handles. Pure functions over file texts; index.ts does the reading.
// The parsers are tolerant line matchers: a missed dependency is the risk, so unknown and unreadable things are
// listed for the user rather than dropped.
import { createHash } from 'node:crypto';
import { IGNORE, SDKS, SUSPECT, WEBVIEWS, type Sdk } from './sdks.js';
import { DATA_TYPES, isDataType, type DataType, type Purpose } from './taxonomy.js';

export interface Evidence { file: string; line?: number; text?: string }
export interface Datum {
  type: DataType;
  purposes: Purpose[];
  collected: boolean | null;
  linked: boolean | null;
  tracking: boolean | null;
  shared: boolean | null;
  optional: boolean | null;
  ephemeral: boolean | null;
}
export interface Row {
  id: string;
  source: 'sdk' | 'permission' | 'manifest' | 'own' | 'manual';
  name: string;
  vendor?: string;
  party: 'first' | 'third';
  evidence: Evidence[];
  why?: string;
  note?: string;
  data: Datum[];
  state: 'proposed' | 'confirmed' | 'disputed' | 'removed';
  by: string;
  sure: boolean;
  gone?: boolean;
  docs?: string;
  ads?: boolean;
}
type Eco = 'npm' | 'pub' | 'pod' | 'gradle';
export interface Dep { eco: Eco; name: string; file: string; line: number; text: string }
export interface Found { deps: Dep[]; perms: { key: string; file: string; line: number }[]; manifest: { type: string; linked: boolean; tracking: boolean; purposes: string[]; file: string; line: number }[]; tracksIos: boolean }

const lineOf = (text: string, index: number) => text.slice(0, index).split('\n').length;
const empty = (): Found => ({ deps: [], perms: [], manifest: [], tracksIos: false });

/** package.json: its dependencies (not devDependencies). */
export function parsePackageJson(text: string, file: string): Dep[] {
  let deps: Record<string, unknown> = {};
  try {
    deps = JSON.parse(text).dependencies ?? {};
  } catch {
    return [];
  }
  return Object.keys(deps).map((name) => {
    const i = text.indexOf(`"${name}"`);
    return { eco: 'npm' as const, name, file, line: i < 0 ? 1 : lineOf(text, i), text: `"${name}"` };
  });
}

/** pubspec.yaml's dependencies, or every package in pubspec.lock. */
export function parsePubspec(text: string, file: string): Dep[] {
  const lines = text.split(/\r?\n/);
  const out: Dep[] = [];
  const lock = file.endsWith('.lock');
  let inside = false;
  lines.forEach((l, i) => {
    if (/^\S/.test(l)) inside = lock ? /^packages:/.test(l) : /^dependencies:/.test(l);
    else if (inside) {
      const m = /^ {2}([a-z0-9_]+):/.exec(l);
      if (m) out.push({ eco: 'pub', name: m[1]!, file, line: i + 1, text: l.trim() });
    }
  });
  return out;
}

/** Podfile.lock's PODS: list; a subspec counts as its pod and as itself (Firebase/Analytics). */
export function parsePodfileLock(text: string, file: string): Dep[] {
  const out: Dep[] = [];
  let inside = false;
  text.split(/\r?\n/).forEach((l, i) => {
    if (/^\S/.test(l)) inside = /^PODS:/.test(l);
    else if (inside) {
      const m = /^ {2}- "?([A-Za-z0-9_.+-]+(?:\/[A-Za-z0-9_.+-]+)?)/.exec(l);
      if (m) out.push({ eco: 'pod', name: m[1]!, file, line: i + 1, text: l.trim() });
    }
  });
  return out;
}

/** Package.resolved, version 1 (object.pins[].package) or 2 and 3 (pins[].identity). */
export function parsePackageResolved(text: string, file: string): Dep[] {
  let pins: any[] = [];
  try {
    const j = JSON.parse(text);
    pins = j.pins ?? j.object?.pins ?? [];
  } catch {
    return [];
  }
  return pins.flatMap((p) => {
    const name = String(p.identity ?? p.package ?? '');
    const url = String(p.location ?? p.repositoryURL ?? '');
    const repo = /\/([^/]+?)(\.git)?$/.exec(url)?.[1] ?? '';
    const i = text.indexOf(`"${p.identity ? name : p.package}"`);
    return [...new Set([name, repo].filter(Boolean))].map((n) => ({ eco: 'pod' as const, name: n, file, line: i < 0 ? 1 : lineOf(text, i), text: url || name }));
  });
}

/** build.gradle(.kts): implementation and api coordinates. */
export function parseGradle(text: string, file: string): Dep[] {
  const out: Dep[] = [];
  const re = /\b(?:implementation|api)\s*(?:\(\s*)?(?:platform\s*\(\s*)?["']([\w.-]+:[\w.-]+)(?::[^"']*)?["']/g;
  for (const m of text.matchAll(re)) out.push({ eco: 'gradle', name: m[1]!, file, line: lineOf(text, m.index!), text: m[0] });
  return out;
}

/** gradle/libs.versions.toml: the [libraries] modules. */
export function parseVersionCatalog(text: string, file: string): Dep[] {
  const out: Dep[] = [];
  let inside = false;
  text.split(/\r?\n/).forEach((l, i) => {
    const sec = /^\s*\[([\w.-]+)\]/.exec(l);
    if (sec) return void (inside = sec[1] === 'libraries');
    if (!inside) return;
    const mod = /module\s*=\s*"([\w.-]+:[\w.-]+)"/.exec(l) ?? /^\s*[\w.-]+\s*=\s*"([\w.-]+:[\w.-]+)(?::[^"]*)?"/.exec(l);
    const ga = /group\s*=\s*"([\w.-]+)".*name\s*=\s*"([\w.-]+)"/.exec(l);
    const name = mod?.[1] ?? (ga ? `${ga[1]}:${ga[2]}` : null);
    if (name) out.push({ eco: 'gradle', name, file, line: i + 1, text: l.trim() });
  });
  return out;
}

/** Info.plist: the permission texts (NS…UsageDescription). */
export function parseInfoPlist(text: string, file: string) {
  return [...text.matchAll(/<key>\s*(NS\w+UsageDescription)\s*<\/key>/g)].map((m) => ({ key: m[1]!, file, line: lineOf(text, m.index!) }));
}

/** AndroidManifest.xml: uses-permission names, short for android.permission.*. */
export function parseAndroidManifest(text: string, file: string) {
  return [...text.matchAll(/<uses-permission(?:-sdk-23)?\b[^>]*android:name\s*=\s*"([^"]+)"/g)].map((m) => ({ key: m[1]!.replace(/^android\.permission\./, ''), file, line: lineOf(text, m.index!) }));
}

/** The app's own PrivacyInfo.xcprivacy: what it says it collects. */
export function parsePrivacyManifest(text: string, file: string): Found['manifest'] {
  const out: Found['manifest'] = [];
  const at = text.indexOf('NSPrivacyCollectedDataTypes');
  if (at < 0) return out;
  for (const m of text.slice(at).matchAll(/<dict>([\s\S]*?)<\/dict>/g)) {
    const d = m[1]!;
    const type = /NSPrivacyCollectedDataType<\/key>\s*<string>NSPrivacyCollectedDataType(\w+)<\/string>/.exec(d)?.[1];
    if (!type) continue;
    const flag = (k: string) => new RegExp(`${k}</key>\\s*<true\\s*/>`).test(d);
    const purposes = [...d.matchAll(/<string>NSPrivacyCollectedDataTypePurpose(\w+)<\/string>/g)].map((p) => p[1]!);
    out.push({ type, linked: flag('NSPrivacyCollectedDataTypeLinked'), tracking: flag('NSPrivacyCollectedDataTypeTracking'), purposes, file, line: lineOf(text, at + m.index!) });
  }
  return out;
}

/** app.json / app.config.json (Expo): plugins, iOS plist keys and Android permissions. */
export function parseExpo(text: string, file: string): Found {
  const f = empty();
  let j: any;
  try {
    j = JSON.parse(text);
  } catch {
    return f;
  }
  const e = j.expo ?? j;
  const at = (s: string) => Math.max(1, lineOf(text, Math.max(0, text.indexOf(s))));
  for (const p of e.plugins ?? []) {
    const name = Array.isArray(p) ? p[0] : p;
    if (typeof name === 'string') f.deps.push({ eco: 'npm', name, file, line: at(`"${name}"`), text: name });
  }
  for (const k of Object.keys(e.ios?.infoPlist ?? {})) if (/^NS\w+UsageDescription$/.test(k)) f.perms.push({ key: k, file, line: at(k) });
  for (const k of e.android?.permissions ?? []) if (typeof k === 'string') f.perms.push({ key: k.replace(/^android\.permission\./, ''), file, line: at(k) });
  return f;
}

/** Which parser reads a file, by its name. */
export function parseFile(path: string, text: string): Found {
  const name = path.split('/').pop() ?? '';
  const f = empty();
  if (name === 'package.json') f.deps = parsePackageJson(text, path);
  else if (name === 'pubspec.yaml' || name === 'pubspec.lock') f.deps = parsePubspec(text, path);
  else if (name === 'Podfile.lock') f.deps = parsePodfileLock(text, path);
  else if (name === 'Package.resolved') f.deps = parsePackageResolved(text, path);
  else if (/^build\.gradle(\.kts)?$/.test(name)) f.deps = parseGradle(text, path);
  else if (name === 'libs.versions.toml') f.deps = parseVersionCatalog(text, path);
  else if (name === 'Info.plist') {
    f.perms = parseInfoPlist(text, path);
    f.tracksIos = f.perms.some((p) => p.key === 'NSUserTrackingUsageDescription');
  } else if (name === 'AndroidManifest.xml') f.perms = parseAndroidManifest(text, path);
  else if (name === 'PrivacyInfo.xcprivacy') f.manifest = parsePrivacyManifest(text, path);
  else if (name === 'app.json' || name === 'app.config.json') return parseExpo(text, path);
  return f;
}

/** The files the scan reads: by name, in the project's top folder, app folders, and ios/ or android/ below them. */
export const SCAN_NAMES = new Set(['package.json', 'pubspec.yaml', 'pubspec.lock', 'Podfile.lock', 'Package.resolved', 'build.gradle', 'build.gradle.kts', 'libs.versions.toml', 'Info.plist', 'AndroidManifest.xml', 'PrivacyInfo.xcprivacy', 'app.json', 'app.config.json']);
export const SKIP_DIRS = new Set(['node_modules', 'Pods', 'build', '.dart_tool', '.gradle', '.git', '.drydock', 'DerivedData', '.symlinks', 'ephemeral', '.build', 'dist', 'Carthage', 'test', 'tests', 'RunnerTests', 'androidTest', 'debug']);

// ── permissions ───────────────────────────────────────────────────────────────

interface Perm { slug: string; name: string; ios: string[]; android: string[]; types: DataType[]; tracking?: boolean; none?: string }
export const PERMISSIONS: Perm[] = [
  { slug: 'camera', name: 'Camera', ios: ['NSCameraUsageDescription'], android: ['CAMERA'], types: ['photos-videos'] },
  { slug: 'photos', name: 'Photo library', ios: ['NSPhotoLibraryUsageDescription', 'NSPhotoLibraryAddUsageDescription'], android: ['READ_MEDIA_IMAGES', 'READ_MEDIA_VIDEO'], types: ['photos-videos'] },
  { slug: 'storage', name: 'Shared storage', ios: [], android: ['READ_EXTERNAL_STORAGE', 'WRITE_EXTERNAL_STORAGE', 'MANAGE_EXTERNAL_STORAGE'], types: ['photos-videos', 'files'] },
  { slug: 'microphone', name: 'Microphone', ios: ['NSMicrophoneUsageDescription', 'NSSpeechRecognitionUsageDescription'], android: ['RECORD_AUDIO'], types: ['audio'] },
  { slug: 'location', name: 'Location', ios: ['NSLocationWhenInUseUsageDescription', 'NSLocationAlwaysAndWhenInUseUsageDescription', 'NSLocationAlwaysUsageDescription'], android: ['ACCESS_FINE_LOCATION', 'ACCESS_COARSE_LOCATION', 'ACCESS_BACKGROUND_LOCATION'], types: ['location-precise'] },
  { slug: 'contacts', name: 'Contacts', ios: ['NSContactsUsageDescription'], android: ['READ_CONTACTS'], types: ['contacts'] },
  { slug: 'calendar', name: 'Calendar', ios: ['NSCalendarsUsageDescription', 'NSCalendarsFullAccessUsageDescription', 'NSRemindersUsageDescription', 'NSRemindersFullAccessUsageDescription'], android: ['READ_CALENDAR'], types: ['calendar'] },
  { slug: 'health', name: 'Health', ios: ['NSHealthShareUsageDescription', 'NSHealthUpdateUsageDescription'], android: ['BODY_SENSORS'], types: ['health', 'fitness'] },
  { slug: 'motion', name: 'Motion and fitness', ios: ['NSMotionUsageDescription'], android: ['ACTIVITY_RECOGNITION'], types: ['fitness'] },
  { slug: 'tracking', name: 'Tracking permission (advertising ID)', ios: ['NSUserTrackingUsageDescription'], android: ['com.google.android.gms.permission.AD_ID'], types: ['device-id'], tracking: true },
  { slug: 'sms', name: 'SMS and call log', ios: [], android: ['READ_SMS', 'READ_CALL_LOG'], types: ['sms'] },
  { slug: 'installed-apps', name: 'Installed apps', ios: [], android: ['QUERY_ALL_PACKAGES'], types: ['installed-apps'] },
  { slug: 'nearby', name: 'Bluetooth and local network', ios: ['NSBluetoothAlwaysUsageDescription', 'NSLocalNetworkUsageDescription'], android: ['BLUETOOTH_SCAN', 'NEARBY_WIFI_DEVICES'], types: [], none: 'No data type: mention it in the policy if devices are identified' },
  { slug: 'biometrics', name: 'Face ID or fingerprint', ios: ['NSFaceIDUsageDescription'], android: ['USE_BIOMETRIC', 'USE_FINGERPRINT'], types: [], none: 'Stays on the device' },
];

// the manifest's type names (after NSPrivacyCollectedDataType) → canonical
const MANIFEST_TYPES: Record<string, DataType> = Object.fromEntries(
  Object.entries(DATA_TYPES)
    .filter(([, v]) => v.apple[2])
    .map(([k, v]) => [String(v.apple[1]).replace(/[^A-Za-z]/g, ''), k as DataType]),
);
Object.assign(MANIFEST_TYPES, { EmailAddress: 'email', PhysicalAddress: 'address', OtherUserContactInfo: 'contact-other', PaymentInfo: 'payment-info', CreditInfo: 'credit-info', EmailsOrTextMessages: 'messages', PhotosorVideos: 'photos-videos', PhotosOrVideos: 'photos-videos', AudioData: 'audio', OtherDataTypes: 'other' });
const MANIFEST_PURPOSES: Record<string, Purpose> = { ThirdPartyAdvertising: 'third-party-ads', DeveloperAdvertising: 'own-marketing', Analytics: 'analytics', ProductPersonalization: 'personalization', AppFunctionality: 'functionality', Other: 'other' };

const datum = (type: DataType, d: Partial<Datum> = {}): Datum => ({ type, purposes: [], collected: null, linked: null, tracking: null, shared: null, optional: null, ephemeral: null, ...d });

/** A dependency's SDK in the table, matched by the identifiers of its ecosystem. */
export function sdkOf(dep: Pick<Dep, 'eco' | 'name'>): Sdk | undefined {
  const n = dep.name.toLowerCase();
  return SDKS.find((s) => {
    if (dep.eco === 'gradle') return (s.gradle ?? []).some((g) => (g.endsWith(':') || g.endsWith('-') ? n.startsWith(g.toLowerCase()) : n === g.toLowerCase()));
    if (dep.eco === 'pod') return (s.pod ?? []).some((p) => p.toLowerCase() === n || p.toLowerCase() === n.split('/')[0]) && !(s.id === 'firebase-analytics' && n === 'firebase');
    return (s[dep.eco] ?? []).some((x) => x.toLowerCase() === n);
  });
}

export interface ScanResult { rows: Row[]; unknown: { name: string; file: string }[]; webview: boolean; tracksIos: boolean }

/** From what the files say to rows: one per SDK, permission group and privacy-manifest type. */
export function rowsOf(found: Found[]): ScanResult {
  const rows = new Map<string, Row>();
  const unknown = new Map<string, { name: string; file: string }>();
  let webview = false;
  const add = (r: Row, ev: Evidence) => {
    const cur = rows.get(r.id) ?? (rows.set(r.id, r), r);
    if (!cur.evidence.some((e) => e.file === ev.file && e.line === ev.line)) cur.evidence.push(ev);
    return cur;
  };
  for (const f of found)
    for (const d of f.deps) {
      if (WEBVIEWS.has(d.name)) webview = true;
      const sdk = sdkOf(d);
      if (sdk) {
        add({ id: `sdk:${sdk.id}`, source: 'sdk', name: sdk.name, ...(sdk.vendor ? { vendor: sdk.vendor } : {}), party: 'third', evidence: [], data: sdk.data.map((t) => datum(t, { purposes: [...sdk.purposes], collected: true, linked: sdk.linked, tracking: sdk.tracking, shared: sdk.shared, optional: false, ephemeral: false })), state: 'proposed', by: 'scan', sure: sdk.sure, ...(sdk.docs ? { docs: sdk.docs } : {}), ...(sdk.note ? { note: sdk.note } : {}), ...(sdk.ads ? { ads: true } : {}) }, { file: d.file, line: d.line, text: d.text });
        continue;
      }
      const base = d.name.split('/')[0]!.toLowerCase();
      if (!IGNORE.has(base) && SUSPECT.test(d.name) && !unknown.has(base)) unknown.set(base, { name: d.name, file: d.file });
    }
  for (const f of found)
    for (const p of f.perms) {
      const perm = PERMISSIONS.find((x) => x.ios.includes(p.key) || x.android.includes(p.key));
      if (!perm) continue;
      const r = add({ id: `perm:${perm.slug}`, source: 'permission', name: perm.name, party: 'first', evidence: [], data: perm.types.map((t) => datum(t, perm.tracking ? { tracking: true } : {})), state: 'proposed', by: 'scan', sure: false, ...(perm.none ? { note: perm.none } : { note: `The app can reach this. Does what it gets leave the device?` }) }, { file: p.file, line: p.line, text: p.key });
      if (perm.slug === 'location' && p.key === 'ACCESS_COARSE_LOCATION' && !r.data.some((x) => x.type === 'location-coarse') && !r.evidence.some((e) => e.text === 'ACCESS_FINE_LOCATION' || e.text?.startsWith('NSLocation'))) r.data = [datum('location-coarse')];
    }
  for (const f of found)
    for (const m of f.manifest) {
      const type = MANIFEST_TYPES[m.type];
      if (!type) continue;
      add({ id: `manifest:${m.type}`, source: 'manifest', name: `${DATA_TYPES[type].label} (the app’s privacy manifest)`, party: 'first', evidence: [], data: [datum(type, { collected: true, linked: m.linked, tracking: m.tracking, purposes: m.purposes.map((p) => MANIFEST_PURPOSES[p]).filter(Boolean) as Purpose[] })], state: 'proposed', by: 'scan', sure: true }, { file: m.file, line: m.line, text: `NSPrivacyCollectedDataType${m.type}` });
    }
  return { rows: [...rows.values()], unknown: [...unknown.values()], webview, tracksIos: found.some((f) => f.tracksIos) };
}

/** A rescan over the saved rows: the user's edits stay on rows still found, missing ones are marked gone, new ones added. */
export function mergeRows(saved: Row[], scanned: Row[]): { rows: Row[]; added: string[]; gone: string[] } {
  const now = new Map(scanned.map((r) => [r.id, r]));
  const added: string[] = [];
  const gone: string[] = [];
  const out: Row[] = [];
  for (const r of saved) {
    const s = now.get(r.id);
    if (s) {
      out.push({ ...r, evidence: s.evidence, gone: false });
      now.delete(r.id);
    } else if (['sdk', 'permission', 'manifest'].includes(r.source) && r.by === 'scan') {
      if (!r.gone && r.state !== 'removed') gone.push(r.name);
      out.push({ ...r, gone: true });
    } else out.push(r);
  }
  for (const r of now.values()) {
    out.push(r);
    added.push(r.name);
  }
  return { rows: out, added, gone };
}

// ── the developer's own questions (§10.3) ───────────────────────────────────────

export interface Question { id: string; question: string; options?: [string, string][]; multi?: boolean; text?: boolean; when?: (a: Answers) => boolean }
export type Answers = Record<string, { value: unknown; by: string; reason?: string }>;
const val = (a: Answers, k: string) => a[k]?.value;

export const QUESTIONS: Question[] = [
  { id: 'offDevice', question: 'Does anything a person types, makes or does in the app leave their device, to your server or anyone’s?', options: [['no', 'No'], ['yes', 'Yes']] },
  { id: 'accounts', question: 'Can people create an account?', options: [['no', 'No'], ['password', 'Yes, with email and password'], ['username', 'Yes, with a user name'], ['oauth', 'Yes, with a third-party sign-in'], ['other', 'Yes, another way']] },
  { id: 'accountData', question: 'What do you keep about an account?', multi: true, options: [['name', 'Name'], ['email', 'Email'], ['phone', 'Phone'], ['address', 'Address'], ['personal-other', 'Date of birth or other'], ['user-id', 'A user ID']], when: (a) => !!val(a, 'accounts') && val(a, 'accounts') !== 'no' },
  { id: 'content', question: 'What that people make or upload do you store on a server?', multi: true, options: [['photos-videos', 'Photos'], ['videos', 'Videos'], ['audio', 'Audio'], ['files', 'Files'], ['messages', 'Messages between people'], ['content-other', 'Notes or other text'], ['none', 'None']] },
  { id: 'location', question: 'Does the app send location to a server?', options: [['no', 'No'], ['coarse', 'Rough (city)'], ['precise', 'Exact']] },
  { id: 'sensitive', question: 'Does it collect health, fitness, financial, contacts, calendar, or sensitive personal data (race, beliefs, orientation)?', multi: true, options: [['health', 'Health'], ['fitness', 'Fitness'], ['financial-other', 'Financial'], ['contacts', 'Contacts'], ['calendar', 'Calendar'], ['sensitive', 'Sensitive personal data'], ['none', 'None']] },
  { id: 'payments', question: 'Who takes payment?', options: [['nobody', 'Nobody'], ['stores', 'Only the App Store and Google Play'], ['provider', 'A payment provider in the app'], ['own', 'Your own form']] },
  { id: 'encrypted', question: 'Is everything sent over HTTPS?', options: [['yes', 'Yes'], ['no', 'No'], ['unsure', 'Not sure']] },
  { id: 'deletion', question: 'Can people ask for their data to be deleted?', options: [['app', 'Yes, in the app'], ['web', 'Yes, on a web page'], ['email', 'Yes, by email'], ['auto', 'No, but it is deleted within 90 days'], ['no', 'No']] },
  { id: 'deletionUrl', question: 'The web page where someone can ask for their account and data to be deleted', text: true, when: (a) => !!val(a, 'accounts') && val(a, 'accounts') !== 'no' },
  { id: 'retention', question: 'How long do you keep data after someone stops using the app?', text: true },
  { id: 'tracking', question: 'Do you, or anything in the app, combine data about a person with data from other companies’ apps or sites for advertising, or pass it to a data broker?', options: [['no', 'No'], ['yes', 'Yes'], ['unsure', 'Not sure']] },
  { id: 'sold', question: 'Do you give or sell people’s data to another company for its own use?', options: [['no', 'No'], ['yes', 'Yes']] },
  { id: 'children', question: 'Is the app aimed at children under 13?', options: [['no', 'No'], ['yes', 'Yes'], ['mixed', 'Mixed audience']] },
];

/** Check one answer against its question: the message when it doesn't fit. */
export function answerProblem(q: Question, v: unknown): string | null {
  if (q.text) return typeof v === 'string' && v.trim() ? (q.id === 'deletionUrl' && !/^https:\/\/\S+$/.test(v.trim()) ? 'deletionUrl must be an https:// address' : null) : `${q.id} takes text`;
  const ok = (q.options ?? []).map(([k]) => k);
  if (q.multi) return Array.isArray(v) && v.length && v.every((x) => ok.includes(x)) ? null : `"${q.id}" takes a list of ${ok.join(', ')}`;
  return ok.includes(v as string) ? null : `"${q.id}" takes ${ok.join(', ')}`;
}

/** The questions that apply now (some only follow a Yes). */
export const questionsFor = (a: Answers) => QUESTIONS.filter((q) => !q.when || q.when(a));

/** The developer's own server, as rows, from their answers (§13.3). */
export function ownRows(a: Answers, by: string): Row[] {
  const list = (k: string) => (Array.isArray(val(a, k)) ? (val(a, k) as string[]).filter((x) => x !== 'none' && isDataType(x)) : []) as DataType[];
  const row = (slug: string, name: string, types: DataType[], purposes: Purpose[]): Row => ({ id: `own:${slug}`, source: 'own', name, party: 'first', evidence: [], data: types.map((t) => datum(t, { purposes, collected: true, linked: true, tracking: val(a, 'tracking') === 'yes', shared: val(a, 'sold') === 'yes', optional: false, ephemeral: false })), state: by === 'user' ? 'confirmed' : 'proposed', by, sure: true, why: 'From your answers' });
  const out: Row[] = [];
  if (val(a, 'accounts') && val(a, 'accounts') !== 'no') out.push(row('account', 'Accounts on your server', list('accountData').length ? list('accountData') : ['user-id'], ['functionality', 'account']));
  if (list('content').length) out.push(row('content', 'What people store on your server', list('content'), ['functionality']));
  if (val(a, 'location') === 'coarse' || val(a, 'location') === 'precise') out.push(row('location', 'Location sent to your server', [val(a, 'location') === 'precise' ? 'location-precise' : 'location-coarse'], ['functionality']));
  if (list('sensitive').length) out.push(row('sensitive', 'Sensitive data on your server', list('sensitive'), ['functionality']));
  if (val(a, 'payments') === 'own') out.push(row('payments', 'Payments through your own form', ['payment-info'], ['functionality']));
  return out;
}

/** What still keeps the user from approving. */
export function approvalProblems(rows: Row[], a: Answers, platforms: string[]): string[] {
  const out: string[] = [];
  for (const r of rows) {
    if (r.state === 'removed' || r.gone) continue;
    if (r.state === 'proposed') out.push(`Keep or remove: ${r.name}`);
    if (r.state === 'disputed') out.push(`Settle: ${r.name}${r.why ? ` (${r.why})` : ''}`);
    if (!r.data.length && r.source !== 'permission') out.push(`${r.name}: say what data it handles, or remove it`);
    for (const d of r.data) {
      const what = `${r.name}, ${DATA_TYPES[d.type].label}`;
      if (d.collected === null) out.push(`${what}: does it leave the device?`);
      else if (d.collected) {
        const unset = (['linked', 'tracking', 'shared', 'optional'] as const).filter((k) => d[k] === null);
        if (unset.length) out.push(`${what}: answer ${unset.join(', ')}`);
        if (!d.purposes.length) out.push(`${what}: what is it for?`);
      }
    }
  }
  for (const q of questionsFor(a)) {
    const v = a[q.id];
    if (!v || v.by !== 'user') out.push(`Answer: ${q.question}`);
    else if (v.value === 'unsure') out.push(`Find out before approving: ${q.question} An agent can check the code.`);
  }
  if (val(a, 'accounts') && val(a, 'accounts') !== 'no' && platforms.includes('android') && !val(a, 'deletionUrl')) out.push('Google Play needs a web page for deleting an account');
  return [...new Set(out)];
}

/** What approval is made of: kept rows and the answers, so any change shows. */
export function inventoryHash(rows: Row[], a: Answers): string {
  const kept = rows.filter((r) => r.state !== 'removed' && !r.gone).map((r) => ({ id: r.id, data: r.data })).sort((x, y) => x.id.localeCompare(y.id));
  const answers = Object.fromEntries(Object.entries(a).sort(([x], [y]) => x.localeCompare(y)).map(([k, v]) => [k, v.value]));
  return createHash('sha256').update(JSON.stringify({ kept, answers })).digest('hex').slice(0, 16);
}

/** What a privacy policy must agree with (limits.ts policyChecks). */
export function policyFacts(rows: Row[], a: Answers, contact?: string) {
  const kept = rows.filter((r) => r.state === 'confirmed' && !r.gone);
  const collected = kept.flatMap((r) => r.data.filter((d) => d.collected));
  return {
    thirdParties: kept.filter((r) => r.party === 'third' && r.data.some((d) => d.collected)).map((r) => [r.name, ...(r.vendor ? [r.vendor] : []), r.name.split(/[\s(]/)[0]!].filter((x) => x.length > 2)),
    types: [...new Set(collected.map((d) => DATA_TYPES[d.type].label.toLowerCase()))],
    collects: collected.length > 0,
    deletion: ['app', 'web', 'email'].includes(String(val(a, 'deletion'))),
    ...(typeof val(a, 'deletionUrl') === 'string' ? { deletionUrl: String(val(a, 'deletionUrl')) } : {}),
    tracking: collected.some((d) => d.tracking),
    children: ['yes', 'mixed'].includes(String(val(a, 'children'))),
    ...(typeof val(a, 'retention') === 'string' ? { retention: String(val(a, 'retention')) } : {}),
    ...(contact ? { contact } : {}),
  };
}

/** The approved inventory in words, for a writer (§13.4). No paths, no file contents. */
export function inventoryText(rows: Row[], a: Answers, approvedAt: string): string {
  const kept = rows.filter((r) => r.state === 'confirmed' && !r.gone);
  const yn = (b: boolean | null) => (b ? 'yes' : 'no');
  const line = (r: Row) => {
    const c = r.data.filter((d) => d.collected);
    if (!c.length) return null;
    const purposes = [...new Set(c.flatMap((d) => d.purposes))].join(', ');
    return `- ${r.name}${r.vendor ? ` (${r.vendor})` : ''}: ${c.map((d) => DATA_TYPES[d.type].label.toLowerCase()).join(', ')}. For ${purposes || 'unstated purposes'}. Linked to the person: ${yn(c.some((d) => d.linked))}. Used for tracking: ${yn(c.some((d) => d.tracking))}.`;
  };
  const third = kept.filter((r) => r.party === 'third').map(line).filter(Boolean);
  const own = kept.filter((r) => r.party === 'first').map(line).filter(Boolean);
  const local = kept.flatMap((r) => r.data.filter((d) => d.collected === false).map((d) => DATA_TYPES[d.type].label.toLowerCase()));
  const label = (k: string) => QUESTIONS.find((q) => q.id === k)?.options?.find(([v]) => v === val(a, k))?.[1] ?? String(val(a, k) ?? 'not said');
  return [
    `Data inventory (approved by the developer on ${approvedAt.slice(0, 10)}):`,
    third.length ? `Third parties:\n${third.join('\n')}` : 'Third parties: none that collect data.',
    own.length ? `The developer's own server:\n${own.join('\n')}` : "The developer's own server: collects nothing.",
    local.length ? `On the device only (not collected): ${[...new Set(local)].join(', ')}.` : '',
    `Accounts: ${label('accounts')}. Deletion: ${label('deletion')}${val(a, 'deletionUrl') ? `, at ${val(a, 'deletionUrl')}` : ''}.`,
    val(a, 'retention') ? `Kept for: ${val(a, 'retention')}.` : '',
    `Everything is sent over HTTPS: ${label('encrypted').toLowerCase()}.`,
    val(a, 'children') && val(a, 'children') !== 'no' ? `Aimed at children: ${label('children').toLowerCase()}.` : '',
  ]
    .filter(Boolean)
    .join('\n');
}
