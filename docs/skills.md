# Skills module

**What it is:** a Settings tab listing every agent skill on this machine: where each came from, whether it follows the Agent Skills spec, what in it looks dangerous, and controls to approve, turn off, install and review skills.

**How it is built:** a built-in feature, like Providers and secrets, not a package: it cannot be turned off. The daemon finds and checks the skills (it reads and moves folders outside the workspace, which packages may not), the `skills.*` methods are for the owner only, and the shell's Settings › Skills tab (`shell/src/views/SkillsView.tsx`) draws it. Packages can still read the `skills` collection when granted, and react to it (`entity.save.after` on `skills`), e.g. to notify when a risky or changed skill appears.

## Done

- [x] **Finding skills** (`host/src/skills.ts`): Claude Code (`~/.claude/skills`, skills synced from claude.ai, installed plugins: active only when the plugin is enabled, claude.ai plugins, skipping stale copies), Codex (`~/.codex/skills`, built-in `.system`), Gemini CLI (`~/.gemini/skills`), the shared Agent Skills folder (`~/.agents/skills`), Drydock's own (`skills/`). One record each in the core `skills` collection (written by the daemon only), rescanned on start, every 15 minutes and on demand; records are rewritten only when something changed
- [x] **Source and author:** the folder it lives in, the plugin and marketplace (and its GitHub repo), claude.ai sync, "Installed by Drydock from …", the git remote and last author of a folder in a repository, `metadata.author`, the plugin's author, version and license
- [x] **Agent Skills spec** (agentskills.io/specification): `SKILL.md` with YAML frontmatter; `name` 1-64 lowercase letters, digits and single hyphens, matching the folder; `description` 1-1024 characters; `compatibility` up to 500; `metadata` strings only; `allowed-tools` a string. Warnings: Claude Code's extra fields, unknown fields, over 500 lines, references deeper than one level, "anthropic"/"claude" in a name or XML in a description (Claude's API refuses those), frontmatter that is not strict YAML (read leniently, as Claude Code does). Result: pass, warn or fail
- [x] **Danger checks** (`host/src/skill-checks.ts`): hidden and direction-changing characters; telling the agent to drop its instructions or hide things from the user; fake system markers; downloads piped into a shell; decoding and running hidden code; sending keys or credentials out; known data-collection endpoints; reading key and password stores; changing an agent's own settings (code, or instructions that edit them); persistence; destruction; `sudo`; secrets written into the skill (masked in the report); compiled programs; links out of the folder; long encoded blobs. Tuned on the 41 real skills on this machine to no false alarms: a leading byte-order mark, images and fonts, docs that mention a settings file, and quoted examples of injection phrases are not counted as danger
- [x] **Cisco AI Defense's skill-scanner**, when installed (`uv tool install cisco-ai-skill-scanner`): "Scan with Cisco" on a skill, and on everything staged for install; its findings join Drydock's until the skill changes. Its JSON fields are not documented, so they are read leniently; untested until it is installed here
- [x] **Approval and change watch:** Approve remembers the skill's fingerprint (every file); a later change marks it "changed" and puts it under "Needs attention"
- [x] **On and off:** the user's own skills (personal and shared folders) are moved aside into `~/.drydock/skills-off/` and back; never deleted. Plugin, synced, built-in and Drydock skills belong to their agent: the switch says how to turn them off there
- [x] **Install with a check first:** a folder, `owner/repo`, a GitHub folder URL or a git URL is fetched into `~/.drydock/skills-staging/`, every skill in it is checked, and only the ones the user picks are copied into Claude Code's, Codex's, Gemini CLI's or the shared folder, approved as checked; a skill that changed after its check is refused
- [x] **AI review:** the default agent (or one named) reads the skill and answers safe, caution or dangerous with a summary and concerns. It runs with no Drydock tools and every permission refused, the skill's text is passed as data between markers with hidden characters made visible, and Drydock's own findings are included. The review is kept with the fingerprint it read, and marked stale when the skill changes. Verified with real Claude Code on `import-memory`
- [x] **The tab** (built in, Settings › Skills): totals (skills, active, needing attention, breaking the spec), agent filter, needs-attention / not approved / breaks the spec / off, search, one row per skill with risk, spec, review state and a switch; a page per skill with its source, author, folder, fingerprint, findings with file, line and excerpt, the AI review, spec issues and its files. Skill text is shown as text, never as HTML
- [x] Tests: `host/src/skill-checks.test.ts`, `test/skills.test.ts`

## Ideas for later

- **Usage:** which skills agents actually load, from Claude Code's and Codex's transcripts, and how often; flag skills never used
- **Context cost:** tokens each skill's name and description add to every session, the total per agent, and the longest offenders
- **Duplicates and conflicts:** the same skill in several agents (or two versions of it), and names that collide
- **Share across agents:** install one skill for Claude Code, Codex and Gemini CLI at once, or move it into the shared `~/.agents/skills` folder
- **Fix the spec:** offer the rename, the quoted description or the move to `references/` that would make a failing skill pass
- **Updates:** for a skill installed from a repository, show when upstream changed, with the diff and a fresh check, before updating
- **Rules on use:** with the vendor hook bridge, packages could block a session from using a skill marked dangerous
- **Allowed tools audit:** list what each skill pre-approves (`allowed-tools`) and flag broad grants such as all of `Bash`
- **A report:** export every skill, its source, checks and approval as a file (an inventory for a team or an audit)
