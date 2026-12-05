// Agent skills on this machine (Claude Code, Codex, Gemini CLI, the shared
// ~/.agents folder, Drydock's own): the daemon finds them, checks each against
// the Agent Skills spec and for danger, fingerprints it, and keeps one record
// per skill in the core's `skills` collection.
import { z } from 'zod';
import type { CollectionSchema } from './entities.js';

export const SkillAgent = z.enum(['claude', 'codex', 'gemini', 'shared', 'drydock']);
export type SkillAgent = z.infer<typeof SkillAgent>;

/** personal: the user's own folder; synced: from the user's claude.ai account; plugin: from a Claude Code plugin; system: shipped with the agent; drydock: Drydock's own; package: shipped with a Drydock package that is on */
export const SkillScope = z.enum(['personal', 'synced', 'plugin', 'system', 'drydock', 'package']);
export type SkillScope = z.infer<typeof SkillScope>;

export const Severity = z.enum(['info', 'low', 'medium', 'high', 'critical']);
export type Severity = z.infer<typeof Severity>;

export const SkillFinding = z.object({
  engine: z.enum(['drydock', 'cisco']),
  rule: z.string(),
  severity: Severity,
  /** what it means, in plain words */
  message: z.string(),
  /** relative to the skill folder */
  file: z.string().nullable(),
  line: z.number().int().nullable(),
  /** the matching text, shortened, secrets masked */
  excerpt: z.string().nullable(),
});
export type SkillFinding = z.infer<typeof SkillFinding>;

export const AiReview = z.object({
  verdict: z.enum(['safe', 'caution', 'dangerous']),
  summary: z.string(),
  concerns: z.array(z.string()),
  /** the agent option that reviewed it */
  by: z.string(),
  at: z.string(),
  /** the fingerprint it reviewed: stale when the skill changed since */
  hash: z.string(),
});
export type AiReview = z.infer<typeof AiReview>;

/** How good a skill is at teaching an agent its job, by Drydock's rules (0-100); separate from risk. */
export const SkillQuality = z.object({
  score: z.number().int(),
  /** under the threshold */
  needsWork: z.boolean(),
  /** what is weak and what would fix it, the costliest first */
  findings: z.array(z.string()),
});
export type SkillQuality = z.infer<typeof SkillQuality>;

/** The core's `skills` collection, written by the daemon only. Findings and the AI review are kept on the record as JSON. */
export const SKILLS_SCHEMA: CollectionSchema = {
  name: 'skills',
  title: 'Agent skills',
  owner: 'core',
  version: 3,
  views: [],
  fields: {
    name: { type: 'text', required: true, multiple: false, description: 'Its name' },
    description: { type: 'text', required: false, multiple: false, description: 'What it does and when to use it' },
    agent: { type: 'select', required: true, options: [...SkillAgent.options], multiple: false, description: 'The agent that loads it' },
    scope: { type: 'select', required: true, options: [...SkillScope.options], multiple: false, description: 'Where it comes from' },
    path: { type: 'text', required: true, multiple: false, description: 'Its folder' },
    active: { type: 'boolean', required: true, multiple: false, description: 'The agent loads it' },
    inactiveReason: { type: 'text', required: false, multiple: false, description: 'Why it is not active' },
    toggleable: { type: 'boolean', required: true, multiple: false, description: 'Drydock can turn it on and off (the user’s own folders only)' },
    source: { type: 'text', required: true, multiple: false, description: 'Where it was added from' },
    package: { type: 'text', required: false, multiple: false, description: 'The Drydock package it ships with' },
    author: { type: 'text', required: false, multiple: false, description: 'Who wrote it' },
    version: { type: 'text', required: false, multiple: false, description: 'Its version' },
    license: { type: 'text', required: false, multiple: false, description: 'Its license' },
    repository: { type: 'text', required: false, multiple: false, description: 'Where its source lives' },
    spec: { type: 'select', required: true, options: ['pass', 'warn', 'fail'], multiple: false, description: 'Follows the Agent Skills spec' },
    specIssues: { type: 'text', required: false, multiple: true, description: 'What breaks or bends the spec' },
    risk: { type: 'select', required: true, options: ['none', ...Severity.options.filter((s) => s !== 'info')], multiple: false, description: 'The worst finding' },
    hash: { type: 'text', required: true, multiple: false, description: 'Fingerprint of its files' },
    review: { type: 'select', required: true, options: ['new', 'approved', 'changed'], multiple: false, description: 'new: never approved; changed: its files changed since it was approved' },
    approvedAt: { type: 'text', required: false, multiple: false, description: 'When the user approved it' },
    files: { type: 'number', required: true, multiple: false, description: 'Files in it' },
    lines: { type: 'number', required: true, multiple: false, description: 'Lines in SKILL.md' },
    scripts: { type: 'boolean', required: true, multiple: false, description: 'It ships code (scripts, binaries)' },
    modifiedAt: { type: 'text', required: false, multiple: false, description: 'Newest file change' },
    quality: { type: 'number', required: false, multiple: false, description: 'How good it is at teaching an agent its job, 0-100 (rules, not safety)' },
    needsWork: { type: 'boolean', required: false, multiple: false, description: 'Its quality is under the threshold' },
    qualityFindings: { type: 'text', required: false, multiple: true, description: 'What would make it better' },
  },
};

/** A skill found in something about to be installed (a skill, or a package's), with its checks. */
export const StagedSkill = z.object({
  dir: z.string(),
  name: z.string(),
  description: z.string().nullable(),
  spec: z.enum(['pass', 'warn', 'fail']),
  specIssues: z.array(z.string()),
  risk: z.string(),
  findings: z.array(SkillFinding),
  quality: SkillQuality,
  hash: z.string(),
});
export type StagedSkill = z.infer<typeof StagedSkill>;
