// The privacy forms, made by code from the approved inventory (docs/release-requirements.md §14): Apple's App
// Privacy answers (text and fastlane's JSON) and Play's Data safety CSV, filled into a template row for row.
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import type { Answers, Row } from './inventory.js';
import { APPLE_CATEGORY_ORDER, DATA_TYPES, PURPOSES, type DataType, type Purpose } from './taxonomy.js';

// ── CSV, with quoted cells that may hold commas, quotes and line breaks ──────────

export function parseCsv(text: string): string[][] {
  const rows: string[][] = [];
  let row: string[] = [];
  let cell = '';
  let quoted = false;
  const t = text.replace(/^﻿/, '');
  for (let i = 0; i < t.length; i++) {
    const c = t[i]!;
    if (quoted) {
      if (c === '"' && t[i + 1] === '"') (cell += '"'), i++;
      else if (c === '"') quoted = false;
      else cell += c;
    } else if (c === '"') quoted = true;
    else if (c === ',') row.push(cell), (cell = '');
    else if (c === '\n' || c === '\r') {
      if (c === '\r' && t[i + 1] === '\n') i++;
      row.push(cell), rows.push(row), (row = []), (cell = '');
    } else cell += c;
  }
  if (cell !== '' || row.length) row.push(cell), rows.push(row);
  return rows;
}
const cellOut = (c: string) => (/[",\r\n]/.test(c) ? `"${c.replace(/"/g, '""')}"` : c);
export const writeCsv = (rows: string[][]) => rows.map((r) => r.map(cellOut).join(',')).join('\r\n') + '\r\n';

export const CSV_HEADER = ['Question ID (machine readable)', 'Response ID (machine readable)', 'Response value', 'Answer requirement', 'Human-friendly question label'];
export const BUNDLED_TEMPLATE = () => readFileSync(join(import.meta.dirname, '..', 'data', 'data-safety-template.csv'), 'utf8');

// ── what was collected, grouped ─────────────────────────────────────────────────

interface Use { type: DataType; purposes: Set<Purpose>; linked: boolean; tracking: boolean; shared: boolean; sharePurposes: Set<Purpose>; ephemeral: boolean; optional: boolean; from: string[] }
/** Confirmed rows' data that leaves the device, merged by type. */
function uses(rows: Row[]): Map<DataType, Use> {
  const out = new Map<DataType, Use>();
  for (const r of rows) {
    if (r.state !== 'confirmed' || r.gone) continue;
    for (const d of r.data) {
      if (!d.collected && !d.shared) continue;
      const u = out.get(d.type) ?? { type: d.type, purposes: new Set(), linked: false, tracking: false, shared: false, sharePurposes: new Set(), ephemeral: true, optional: true, from: [] };
      d.purposes.forEach((p) => u.purposes.add(p));
      u.linked ||= !!d.linked;
      u.tracking ||= !!d.tracking;
      if (d.shared) (u.shared = true), d.purposes.forEach((p) => u.sharePurposes.add(p));
      u.ephemeral &&= !!d.ephemeral;
      u.optional &&= !!d.optional;
      if (!u.from.includes(r.name)) u.from.push(r.name);
      out.set(d.type, u);
    }
  }
  return out;
}

// ── Apple ───────────────────────────────────────────────────────────────────────

export interface AppleType { category: string; type: string; id: string | null; purposes: string[]; linked: boolean; tracking: boolean; from: string[] }
export interface ApplePrivacy { collects: boolean; types: AppleType[]; label: { track: string[]; linked: string[]; notLinked: string[] }; warnings: string[] }

export function applePrivacy(rows: Row[], o: { tracksIos?: boolean } = {}): ApplePrivacy {
  const byApple = new Map<string, AppleType>();
  for (const u of uses(rows).values()) {
    const [category, type, id] = DATA_TYPES[u.type].apple;
    const t = byApple.get(type) ?? { category, type, id, purposes: [], linked: false, tracking: false, from: [] };
    for (const p of u.purposes) if (!t.purposes.includes(PURPOSES[p].apple[0])) t.purposes.push(PURPOSES[p].apple[0]);
    t.linked ||= u.linked;
    t.tracking ||= u.tracking;
    for (const f of u.from) if (!t.from.includes(f)) t.from.push(f);
    byApple.set(type, t);
  }
  const types = [...byApple.values()].sort((a, b) => APPLE_CATEGORY_ORDER.indexOf(a.category) - APPLE_CATEGORY_ORDER.indexOf(b.category) || a.type.localeCompare(b.type));
  const warnings: string[] = [];
  if (types.some((t) => t.tracking) && o.tracksIos === false) warnings.push('Tracking is declared but the app has no tracking permission text (NSUserTrackingUsageDescription).');
  for (const t of types) if (!t.purposes.length) warnings.push(`${t.type}: no purpose given`);
  return { collects: types.length > 0, types, label: { track: types.filter((t) => t.tracking).map((t) => t.type), linked: types.filter((t) => t.linked).map((t) => t.type), notLinked: types.filter((t) => !t.linked).map((t) => t.type) }, warnings };
}

/** fastlane's app_privacy_details.json. */
export function applePrivacyJson(p: ApplePrivacy): unknown[] {
  if (!p.collects) return [{ data_protections: ['DATA_NOT_COLLECTED'] }];
  const purposeId = (label: string) => Object.values(PURPOSES).find((x) => x.apple[0] === label)!.apple[1];
  return p.types
    .filter((t) => t.id)
    .map((t) => ({ category: t.id, purposes: [...new Set(t.purposes.map(purposeId))].sort(), data_protections: [t.linked ? 'DATA_LINKED_TO_YOU' : 'DATA_NOT_LINKED_TO_YOU', ...(t.tracking ? ['DATA_USED_TO_TRACK_YOU'] : [])].sort() }))
    .sort((a, b) => String(a.category).localeCompare(String(b.category)));
}

/** The walk-through, in App Store Connect's order. */
export function applePrivacyText(p: ApplePrivacy): string {
  const out = ['App Store Connect › your app › App Privacy. Apple has no import: enter it type by type.', ''];
  if (!p.collects) return [...out, 'Do you or your third-party partners collect data from this app? No, we do not collect data from this app.', ''].join('\n');
  out.push('Do you or your third-party partners collect data from this app? Yes, we collect data from this app.', '', 'Tick these data types:');
  for (const t of p.types) out.push(`- ${t.category} › ${t.type}`);
  out.push('', 'Then, for each one:');
  for (const t of p.types) out.push('', `${t.type} (from ${t.from.join(', ')})`, `  Used for: ${t.purposes.join(', ')}`, `  Linked to the user's identity: ${t.linked ? 'Yes' : 'No'}`, `  Used for tracking: ${t.tracking ? 'Yes' : 'No'}`);
  out.push('', 'The label will read:', `  Data Used to Track You: ${p.label.track.join(', ') || 'none'}`, `  Data Linked to You: ${p.label.linked.join(', ') || 'none'}`, `  Data Not Linked to You: ${p.label.notLinked.join(', ') || 'none'}`);
  if (p.types.some((t) => !t.id)) out.push('', `Not in fastlane's list, so only here: ${p.types.filter((t) => !t.id).map((t) => t.type).join(', ')}.`);
  out.push('', 'Apple lets you leave out data that meets all four of its optional-disclosure conditions. Release lists everything collected; remove a type yourself only if you are sure.', ...p.warnings.map((w) => `! ${w}`), '');
  return out.join('\n');
}

// ── Google Play ─────────────────────────────────────────────────────────────────

export interface DataSafety {
  csv: string | null;
  problems: string[];
  warnings: string[];
  summary: { collected: boolean; shared: boolean; encrypted: string; deletion: string; types: { label: string; collected: boolean; shared: boolean; purposes: string[]; optional: boolean }[]; notOnPlay: string[]; unanswered: string[]; rows: number; template: 'own' | 'bundled' };
}

const T = 'TRUE';
const F = 'FALSE';

export function dataSafety(rows: Row[], a: Answers, template: string, which: 'own' | 'bundled'): DataSafety {
  const table = parseCsv(template).filter((r) => r.length > 1 || r[0]);
  const problems: string[] = [];
  const warnings: string[] = [];
  const header = table[0] ?? [];
  if (header.join('|') !== CSV_HEADER.join('|')) problems.push(`The template's header is not Play's: ${header.slice(0, 5).join(', ')}`);
  const body = table.slice(1);
  const known = new Set(body.map((r) => `${r[0]}|${r[1] ?? ''}`));
  const values = new Map<string, string>();
  const set = (qid: string, rid: string, v: string) => {
    if (!known.has(`${qid}|${rid}`)) return void warnings.push(`The template has no row ${qid}${rid ? ` / ${rid}` : ''}: left out`);
    values.set(`${qid}|${rid}`, v);
  };
  const all = [...uses(rows).values()];
  const notOnPlay = all.filter((u) => !DATA_TYPES[u.type].play).map((u) => DATA_TYPES[u.type].label);
  // Play types: several canonical types fall into one
  const play = new Map<string, { q: string; r: string; collected: boolean; shared: boolean; purposes: Set<Purpose>; sharePurposes: Set<Purpose>; ephemeral: boolean; optional: boolean }>();
  for (const u of all) {
    const p = DATA_TYPES[u.type].play;
    if (!p) continue;
    const k = p[1];
    const cur = play.get(k) ?? { q: p[0], r: p[1], collected: false, shared: false, purposes: new Set(), sharePurposes: new Set(), ephemeral: true, optional: true };
    cur.collected = true;
    cur.shared ||= u.shared;
    u.purposes.forEach((x) => cur.purposes.add(x));
    u.sharePurposes.forEach((x) => cur.sharePurposes.add(x));
    cur.ephemeral &&= u.ephemeral;
    cur.optional &&= u.optional;
    play.set(k, cur);
  }
  const val = (k: string) => a[k]?.value;
  const any = play.size > 0;
  set('PSL_DATA_COLLECTION_COLLECTS_PERSONAL_DATA', '', any ? T : F);
  if (any) {
    set('PSL_DATA_COLLECTION_ENCRYPTED_IN_TRANSIT', '', val('encrypted') === 'yes' ? T : F);
    if (known.has('PSL_DATA_COLLECTION_USER_REQUEST_DELETE|')) set('PSL_DATA_COLLECTION_USER_REQUEST_DELETE', '', val('deletion') === 'no' ? F : T);
    for (const t of play.values()) {
      set(t.q, t.r, T);
      const base = `PSL_DATA_USAGE_RESPONSES:${t.r}`;
      set(`${base}:PSL_DATA_USAGE_COLLECTION_AND_SHARING`, 'PSL_DATA_USAGE_ONLY_COLLECTED', T);
      if (t.shared) set(`${base}:PSL_DATA_USAGE_COLLECTION_AND_SHARING`, 'PSL_DATA_USAGE_ONLY_SHARED', T);
      set(`${base}:PSL_DATA_USAGE_EPHEMERAL`, '', t.ephemeral ? T : F);
      set(`${base}:DATA_USAGE_USER_CONTROL`, t.optional ? 'PSL_DATA_USAGE_USER_CONTROL_OPTIONAL' : 'PSL_DATA_USAGE_USER_CONTROL_REQUIRED', T);
      for (const p of t.purposes) {
        const id = PURPOSES[p].play;
        if (id) set(`${base}:DATA_USAGE_COLLECTION_PURPOSE`, id, T);
        else warnings.push("Play has no 'other' purpose: pick one");
      }
      for (const p of t.sharePurposes) if (PURPOSES[p].play) set(`${base}:DATA_USAGE_SHARING_PURPOSE`, PURPOSES[p].play!, T);
      if (!t.purposes.size) problems.push(`${t.r}: no purpose given`);
    }
  }
  // accounts and deletion: asked of every app in current templates
  const acm = { no: 'PSL_ACM_NONE', password: 'PSL_ACM_USER_ID_PASSWORD', username: 'PSL_ACM_USER_ID_PASSWORD', oauth: 'PSL_ACM_OAUTH', other: 'PSL_ACM_OTHER' }[String(val('accounts'))];
  if (acm && known.has(`PSL_SUPPORTED_ACCOUNT_CREATION_METHODS|${acm}`)) set('PSL_SUPPORTED_ACCOUNT_CREATION_METHODS', acm, T);
  if (val('accounts') === 'other' && known.has('PSL_ACM_SPECIFY|')) warnings.push('Say how accounts are made in PSL_ACM_SPECIFY yourself');
  if (typeof val('deletionUrl') === 'string') for (const qid of ['PSL_ACCOUNT_DELETION_URL', 'PSL_DATA_DELETION_URL']) if (known.has(`${qid}|`)) set(qid, '', String(val('deletionUrl')));
  const del = val('deletion') === 'no' ? 'DATA_DELETION_NO' : val('deletion') === 'auto' ? 'DATA_DELETION_NO_AUTO_DELETED' : val('deletion') ? 'DATA_DELETION_YES' : null;
  if (any && del && known.has(`PSL_SUPPORT_DATA_DELETION_BY_USER|${del}`)) set('PSL_SUPPORT_DATA_DELETION_BY_USER', del, T);

  const out = [header, ...body.map((r) => [r[0] ?? '', r[1] ?? '', values.get(`${r[0]}|${r[1] ?? ''}`) ?? '', r[3] ?? '', r[4] ?? ''])];
  // self-checks: one answer to each single choice, and the template's rows, unchanged
  const single = new Map<string, number>();
  for (const r of out.slice(1)) if (r[3] === 'SINGLE_CHOICE' && r[2] === T) single.set(r[0]!, (single.get(r[0]!) ?? 0) + 1);
  for (const [qid, n] of single) if (n > 1) problems.push(`${qid} has ${n} answers; it takes one`);
  for (const t of play.values()) if (!out.some((r) => r[0] === `PSL_DATA_USAGE_RESPONSES:${t.r}:DATA_USAGE_COLLECTION_PURPOSE` && r[2] === T)) problems.push(`${t.r}: Play needs at least one purpose`);
  if (out.length !== table.length) problems.push('The row count changed');
  const answered = new Set(values.keys());
  const unanswered = [...new Set(body.filter((r) => ['REQUIRED', 'MAYBE_REQUIRED'].includes(r[3] ?? '') && !answered.has(`${r[0]}|${r[1] ?? ''}`)).map((r) => r[0]!))].filter((qid) => !/^PSL_DATA_USAGE_RESPONSES:/.test(qid) && (any || qid === 'PSL_DATA_COLLECTION_COLLECTS_PERSONAL_DATA'));
  const label = (k: string) => String(val(k) ?? 'not said');
  return {
    csv: problems.length ? null : writeCsv(out),
    problems,
    warnings: [...new Set(warnings)],
    summary: {
      collected: any,
      shared: [...play.values()].some((t) => t.shared),
      encrypted: label('encrypted'),
      deletion: label('deletion'),
      types: [...play.values()].map((t) => ({ label: body.find((r) => r[0] === t.q && r[1] === t.r)?.[4] ?? t.r, collected: t.collected, shared: t.shared, purposes: [...t.purposes].map((p) => PURPOSES[p].label), optional: t.optional })),
      notOnPlay,
      unanswered,
      rows: body.length,
      template: which,
    },
  };
}

export function dataSafetySummaryText(d: DataSafety): string {
  const s = d.summary;
  return [
    'Google Play Console › your app › App content › Data safety › Import from CSV.',
    'Importing replaces every answer already in the form.',
    '',
    `Template: ${s.template === 'own' ? 'your own export' : 'the one that comes with Release'} (${s.rows} rows). Format checked against Google's sample and recent Console exports, not yet against a real import.`,
    '',
    `Collects or shares data: ${s.collected ? 'Yes' : 'No'}`,
    s.collected ? `Shared with others: ${s.shared ? 'Yes' : 'No'}` : '',
    s.collected ? `Encrypted in transit: ${s.encrypted}` : '',
    s.collected ? `People can ask for deletion: ${s.deletion}` : '',
    ...s.types.map((t) => `- ${t.label}: ${t.shared ? 'collected and shared' : 'collected'}, ${t.optional ? 'optional' : 'required'}; for ${t.purposes.join(', ')}`),
    s.notOnPlay.length ? `\nNot on Play's form: decide yourself: ${s.notOnPlay.join(', ')}` : '',
    s.unanswered.length ? `\nNot answered by Release: ${s.unanswered.join(', ')}` : '',
    ...d.warnings.map((w) => `! ${w}`),
    '',
  ]
    .filter((l) => l !== '')
    .join('\n');
}
