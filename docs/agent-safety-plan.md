# Agent safety: stopping dangerous commands before they run

Drafted with the user on 13 Nov 2026. Agents that Drydock runs can run shell commands and edit files. Today nothing but the agent's own permission prompts stands between an agent and `rm -rf`. This plan adds walls in layers, each catching what the one before misses.

## Where things stand

- `agent.run.before` runs once per prompt: it never sees commands.
- When an engine asks permission (ACP `requestPermission`), the request holds the command. Today only the agent's autonomy setting or the user answers it; **packages are not consulted**.
- `agent.run.stream` sees each tool call as it happens, but cannot stop it.
- `tool.call.before` sees Drydock's own package tools, and, through the vendor hook bridge (`bin/drydock-hook.mjs`, Claude Code's `PreToolUse`), every tool call of an agent CLI. The bridge is not installed: it needs the user's `~/.claude/settings.json`, and the user hasn't approved changing it.
- The Claude ACP adapter accepts per-session options (`_meta.claudeCode.options`), including `settings` and `sandbox`. This is read from its code and not yet tried.

## The layers

| Layer | What it stops | Works natively | Works in Docker |
|---|---|---|---|
| 1. Command guard (a check before each call) | Known-dangerous commands, before they run | Yes | Yes |
| 2. Per-session sandbox (the OS refuses) | Anything outside the agent's folder and allowed domains, however it is phrased | Yes: built (Phase B). macOS: files and network. Linux: files; the network is not limited yet | No: bubblewrap needs user namespaces, which a default container refuses (checked). The session says so; Phase E's container per workspace is the wall there |
| 3. Docker install (a wall around everything) | Anything outside the mounted folders, for the daemon, agents and package code alike | — | Yes |
| 4. Stream audit (a record) | Nothing; it notices and alerts | Yes | Yes |

The command guard is the only layer that works in every setup, so it comes first. Pattern checks can be bypassed on purpose (a script written, then run); the sandbox and Docker are what stop that.

## Phase A: the command guard

1. **Packages answer permission requests.** In the permission handler (`host/src/agents.ts`), run `tool.call.before` with the tool, its input (the command) and the session, before autonomy or the user answers. A veto refuses the call, the reason goes into the transcript, and the agent is told why.
   - Verify: a test package vetoes `rm -rf /` from the fake agent's permission request; `ls` still reaches the user.
2. **A pre-command hook for each Drydock session, without touching the user's settings.**
   - Check first, with real Claude Code: a `settings` value passed through `_meta.claudeCode.options` that registers `PreToolUse` → `drydock-hook.mjs`, with the session's own token, actually runs before every tool call, including commands the user has allowlisted.
   - Then wire it in for every Claude Code session. The hook names the session, so `tool.call.before` knows the agent, its scope and its folder.
   - Codex: find out whether `codex-acp` accepts per-session hook config (`-c`); Gemini CLI likewise. Until then they get step 1 only, and the session page says so.
   - Verify: with the hook on, an allowlisted command that a package blocks never runs (real Claude Code, throwaway library).
3. **The command guard**, built into the daemon and on by default:
   - **Rules:**
     - `rm -rf` outside the session's folder, or of `/`, `~` or `..`;
     - `sudo`, `su`, `doas`;
     - downloads piped into a shell (`curl … | sh`);
     - `git push --force`, `git reset --hard`, `git clean -fdx` on a branch the agent did not make;
     - writes to `~/.ssh`, `~/.claude`, `~/.codex`, `~/.drydock`, the keychain or shell profiles;
     - `chmod -R 777`, `dd`, `mkfs`, `kill -9 -1`, `shutdown`;
     - reading secret files (`.env`, `*.pem`, `id_*`) into the network.
   - **Parsing, not just patterns:** split on `&&`, `;`, `|` and subshells; look inside `bash -c`, `sh -c`, `xargs` and `find -exec`; accept flags in any order (`rm -f -r`); tell running a command apart from quoting it as data (`grep "rm -rf"`).
   - **File tools too:** Edit and Write to a path outside the session's folder are refused. This is also what keeps agents from touching each other's workspaces inside Docker.
   - **Allowlist** per workspace (e.g. `rm -rf ./dist`), and a log of what was blocked, on the session's page and in a Settings › Command guard tab. Packages may add rules of their own (`tool.call.before`); they cannot turn the built-in rules off.
   - **Prior art to study** (licences checked before reusing any rules): dcg, Destructive Command Guard (Rust); cc-safety-net (Node); claude-safety-guard; guardhook.
   - Verify: a table of commands, each with blocked or allowed and why, as a unit test; an end-to-end test through the fake agent.
4. **Stream audit.** Every `execute` tool call goes into the session's record. If a command the guard would have blocked ran anyway (a path the hook doesn't cover), the session is stopped (`session/cancel`) and the user is alerted on Home.

### How the guard answers (decided 18 Nov 2026)

Two levels, chosen per rule:
- **Refuse:** what is never right for an agent, whoever asks: deleting `/`, the home folder or a folder above the agent's; formatting a disk (`mkfs`, `dd` onto a device); a fork bomb; writing into `~/.ssh`, `~/.aws`, `~/.gnupg`, `~/.drydock`, `~/.claude`, `~/.codex` or shell profiles; the keychain (`security`). Refused at once, the reason in the transcript, the agent told why.
- **Always ask:** what may be right but is risky: `sudo`; a download piped into a shell; `git push` (forced or not: it publishes); `git reset --hard`, `git clean -f`, `git checkout -- .` outside a Drydock worktree; bringing a branch's work into the project's own checkout (`git merge`, `rebase`, `cherry-pick`, `pull`, `branch -f`, `checkout -B`), which would land it without review; deleting a branch; `rm -r` of anything outside the agent's folder and temp; `chmod -R 777`, `chown -R`; `kill -9`, `killall`, `pkill`; `shutdown`, `reboot`, `launchctl`, `crontab`; publishing (`npm publish`, `gh release create`, `gh repo delete`); reading `~/.ssh` or `.env` files; an edit or a delete outside the agent's folder and temp. These come to the user with the guard's reason on the card, whatever else would have allowed them: the agent's autonomy, the read-only and worktree rules, auto mode. A workspace's allowlist lets named commands (`rm -rf ./dist`) skip asking; nothing skips a refusal.

### Where permissions are answered (decided 4 Dec 2026; built)

A permission card in every chat feed, and the whole session opened from Home for one, pushed the pages about. Now:
- **One permission tray** in a corner of the frame (top right, below the header; on a phone a pill in the top bar that opens to a bar across the bottom), on every page. It shows every permission any agent waits on, the main agent's too, from `agents.waiting` (live sessions' requests, oldest first, with who asks, the project and what in it, and since when). One at a time ("1 of 3", previous and next); it collapses to a pill ("3 permissions waiting") and stays until each is answered. A new one is announced (aria-live), never focused or opened over what the user is doing; the tab's title says how many wait ("(2) Drydock"). Answers go through `agents.permit` with the request's own options.
- **What the guard marks risky** (a request carrying its reason, `guard`) is shown with the reason and its command in full, never cut; other long commands are cut with "Show the whole of it".
- **The chat keeps a line** of what was decided, nothing while it waits: "You allowed <agent> to run …" or "You refused …", with the time, opening to the whole command. The daemon writes the answer on the approval card (`answer`: the option, its kind, `by: you`, when), or `by: stopped` when the run stopped or ended first. A run's page and Live name the request and open the tray.
- **Home and the Overview** still show the line as stopped at the desk; opening a permission there opens the tray on it.
- Shell: `shell/src/components/PermissionTray.tsx`, decided in `shell/src/lib/permissions.ts` (tests beside it). Tests: `test/activity.test.ts` ("the permission tray's source").

The guard sees what the engine asks permission for. Claude Code runs some commands without asking (its own allowlist, read-only ones); step 2's hook closes that gap, until then the guard covers what reaches the permission handler.

### Status

- [x] A1 packages answer permission requests (`tool.call.before`, tool Bash / Edit / Delete / Move as the vendor bridge names them, caller `session:<id>`); a veto refuses
- [ ] A2 the per-session hook (needs a check with real Claude Code and Codex first)
- [x] A3 the guard: rules, parsing, file tools (reads of files with keys refused, and the same files given to Claude Code as deny rules), the two levels, a workspace's allowlist, decisions in the transcript and the daemon's log (`host/src/command-guard.ts`; rules written for Drydock, none copied from dcg or cc-safety-net)
- [ ] A3 Settings › Command guard: the rules, and recent decisions
- [ ] A4 stream audit

### The agents' home, scratch and the safety check (asked for 11 Dec 2026; built)

Most permissions in the first weeks were the guard misreading the agents' own home, not risks (the log: 36 deletes "outside", 14 refused writes, 12 refused reads, against 12 git pushes and landings).

- **~ and $HOME are the agents' home** when the run is sandboxed (`GuardContext.agentHome`): `rm -rf ~/rev` deletes `~/.drydock/agent-home/rev`, and the guard now reads it so. Writing, reading and deleting in the agents' home never ask; its sign-ins (`.claude`, `.ssh`, `.config/gh` and the rest of `SECRET_DIRS`/`KEY_FILES`, relative to it) and the home itself stay refused. The user's own home and the rest of `~/.drydock` are unchanged.
- **Scratch** (`agent-folders.ts`): each sandboxed run gets `DRYDOCK_SCRATCH`, `~/.drydock/agent-home/scratch/<card or workspace>`, and the sandbox note tells agents to put throwaway copies, review checkouts and notes there, never loose in their home. Folders nothing has touched for three days are cleared at start and every six hours, never one a live run uses.
- **Stopping processes**: `kill`/`pkill`/`killall` do not ask when every process they would stop runs (its cwd, by `lsof`) in the agents' home, their worktrees or a temp folder, or when none match. `kill -1` always asks.
- **The safety check** (`safety-check.ts`): a permission that would come to the user (a command or a file change with an allow option) is first read by a light model through `agents.ask`. It sees only the action, where it runs, the agents' folders, the user's project folders and the guard's reason; never the agent's conversation, and text in the action that argues for itself is a reason to ask. It writes `plain: {says, risk, checked}`, shown in the permission tray, the chat card, the summary line and on the phone instead of the bare command (which opens on request). When it answers allow, the request goes ahead only if the guard marked nothing or one of `CHECK_MAY_ALLOW` (delete or edit outside its folder, stopping processes, permission changes, too nested), and never when the action names one of the user's project folders, or changes a file in one outside a worktree. Everything else (publishing, pushing, landing, discarding work, secrets, downloads run, admin rights, deploys, other machines) always comes to the user, explained. Refusals stay refusals. What it allows is in the run's record ("allowed (the safety check: …)") and the daemon log. Any failure leaves the request to the user with the rule's own plain words (`PLAIN`). Off with `safetyCheck: false` in `~/.drydock/config.json` (or `DRYDOCK_SAFETY_CHECK=0`; tests run with it off except `test/safety-check.test.ts`).

## Auto mode (asked for 18 Nov 2026; built)

A switch at the top right of a workspace's header, like Claude Code's auto mode: while it is on, the agents working there (the PM, card and spec agents, vertical teams) run what they ask permission for without asking the user. What the guard refuses is still refused, and what it marks risky still comes to the user, with its reason. It is off by default, per workspace, and remembered.

- The engine stays in its asking mode; Drydock answers its requests. So every request still passes the guard (an engine's own "accept everything" mode would skip it).
- An agent whose autonomy is read-only stays read-only: auto mode answers what would have come to the user, it does not widen what an agent may do.
- With auto mode off, an agent working in a workspace still does not ask inside it (agreed 4 Dec 2026, `docs/agents.md`, "Model and autonomy"): an edit inside the workspace's folder, and a package tool marked `ask: outside` whose arguments name that workspace and its records. It asks outside it, and for commands as before; the guard, a package's veto and a read-only autonomy come first, as for auto mode.
- The header shows it is on (and the chat says so when it changes); every request answered by it is in the run's transcript as "allowed (auto mode)".
- Verify: with auto mode on, the fake agent's `npm install` runs without asking, `git push --force` still comes to the user with the guard's reason, and `rm -rf ~` is refused; off, `npm install` asks again. Built: `test/guard.test.ts`; the switch is at the top right of a workspace, the allowlist in Workspace settings › How work gets done.

## Phase B: the per-session sandbox (native install)

1. **Check with real Claude Code** that the adapter's `sandbox` option turns on Claude Code's own sandbox (Anthropic's sandbox-runtime: Seatbelt on macOS, bubblewrap on Linux) for one session.
2. **Each session's sandbox:**
   - **Filesystem:** writes only in its folder or worktree; reads denied for `~/.ssh`, `~/.claude`, `~/.codex`, `~/.drydock`, the keychain and other workspaces.
   - **Network:** only the domains its workspace allows (package registries, the model provider, what the user adds).
3. **Settings:** a sandbox section on each workspace's Settings, for extra writable folders and allowed domains, with sensible defaults (npm, PyPI, GitHub).
4. **Codex:** run it with `workspace-write` (no network by default), set through `codex-acp`.
5. **Say when it's missing.** When a sandbox can't start (in Docker, or Linux without user namespaces), the session record says "not sandboxed" and its page shows it. The command guard still runs.
6. **Known friction to check:** Docker commands, the keychain, and package installs that need the network. Each gets an allowed path or domain, or a documented way round.

### Tried (18 Nov 2026, macOS 26.5, Claude Code 2.1.327)

Drydock wrapping the whole agent in `sandbox-exec` (not Claude Code's own sandbox, which covers only its Bash), with a profile written for the session and a local proxy for the network:
- **Held, with a real agent:** reading `~/.ssh` (Bash, and a Python script), reading a denied folder with the Read tool (EPERM), writing outside the worktree, `curl` to a domain not on the list (the proxy refused it; the model provider passed). The agent did its task in the worktree.
- **Claude Code's sign-in needs the Keychain:** it reads it with `/usr/bin/security`. With `~/Library/Keychains` or `security` denied, it says "Not logged in". With them open, a value any `security` call stored (Drydock's secrets key, `gh`'s token) is readable from the sandbox: shown with a test item.
- **To fix before this ships:** keep the Keychain closed to agents and give Claude Code its sign-in another way (a `claude setup-token` token held in Drydock's secrets, added by the daemon's proxy so the agent holds only a placeholder; to check against Anthropic's terms for plan use), or move Drydock's own key out of the Keychain if it must stay open. Claude Code also writes `/private/tmp/claude-*`; the user's own MCP servers' domains need the list too.

### Built (30 Nov 2026)

Decided with the user: on an npm install, which most people will use, nothing but the operating system may keep an agent to its workspace (instructions can be ignored; the guard's patterns can be walked round with a script).

- **The whole agent is wrapped**, not only its shell: the ACP adapter, the CLI, its file tools, every script it writes and runs (`host/src/sandbox.ts`). Seatbelt (`sandbox-exec`) on macOS, bubblewrap on Linux, from one policy (an ordered list; the last matching entry wins in both).
- **Files.**
  - Hidden unless opened: the user's home, other users' homes, other volumes, the library, Drydock's home (`~/.drydock`), the workspaces folder and every workspace's folder.
  - Written: the session's own folder (its workspace, or its worktree), the agents' home, the repository's git folder, and folders the workspace adds.
  - Read only: the toolchains under the user's home that are on `PATH` or named by a `*_HOME`/`*_ROOT`/`*_DIR` variable (`~/.nvm`, `~/.cargo`, …), and Drydock's own install.
  - Never written, though inside what is: `.git/hooks` and `.git/config` (git would run them later, outside the sandbox), `<workspace>/.drydock/` (Drydock's records change through its tools), and the agents' own settings (`~/.claude/settings.json`, skills, `.gitconfig` in the agents' home), so one session cannot change how the next behaves.
  - A session in the library (the main agent) reads it, without its `.drydock` data, and writes nothing there: it changes notes and records through Drydock's tools.
- **The agents' home** (`~/.drydock/agent-home`): sandboxed agents run with `HOME` there. Their sign-ins, caches and temp files are theirs; the user's Keychain, `~/.ssh` and other sign-ins are out of reach because nothing of the user's home is readable. This closes the Keychain gap found on 18 Nov without `claude setup-token`.
  - **Signing Codex in** (Settings › Providers and secrets, `host/src/agent-signin.ts`): Drydock runs the CLI's own login there and shows the link it prints; the user opens it in their own browser and types the code it gives. Nothing is opened on the computer Drydock runs on, so it works the same from another machine.
  - **Signing Claude Code in: a token, behind the model gate** (6 Dec 2026, `host/src/model-gate.ts`). Its own login could not work here: on a Mac it saves to a Keychain, the agents' home has none, and macOS asked the user to "Reset To Defaults" (which touches their real keychain). Instead the user runs `claude setup-token` in their own terminal and pastes the token in Settings (`agents.setToken`, `agents.clearToken`). Drydock keeps it as the secret `agent-token:claude`, which no grant, package space or `secrets.set`/`secrets.delete` reaches. A sandboxed Claude session gets `CLAUDE_CODE_OAUTH_TOKEN` set to a placeholder of its own and `ANTHROPIC_BASE_URL` set to the gate, a plain-http server on 127.0.0.1. Claude Code sends the placeholder as its bearer token (seen with Claude Code 2.1.337: `POST <base>/v1/messages?beta=true`, `Authorization: Bearer <placeholder>`, the `oauth-2025-04-20` beta); the gate passes `/v1/` only, swaps in the token, and sends it on to `api.anthropic.com` over https. A placeholder ends with its session. Drydock's own questions to the CLI (models, plan usage) go through the gate too, so the token is in no process but the daemon. A token is the agents' sign-in for as long as it is held (`forAgents`: "Claude subscription, by a token Drydock keeps"). `claude setup-token` needs a terminal, so Drydock cannot run it for the user. Its use for agents on the user's own plan is to check against Anthropic's terms before Drydock is offered to others.
  - The scanner asks each CLI about its sign-in there too (`forAgents` on a CLI); either sign-in makes the agent available.
- **The network (macOS).** The sandbox allows connections to this machine only. The way out is the daemon's proxy (`host/src/egress.ts`), which each session reaches with its own name and password and which lets through: where packages and build tools come from (npm, PyPI, GitHub, crates.io, Go, pub.dev, RubyGems, and since 7 Dec Maven, Google, Gradle, CocoaPods, Rust, Node and Playwright's downloads), the agent's own provider, and the domains its workspace adds. A refused domain is said once in the session's transcript. https passes as a tunnel: the proxy sees the name, never the content.
- **The network (Linux): not limited yet.** bubblewrap can only remove the network whole; limiting it to a list needs a bridge to the proxy (as Anthropic's sandbox-runtime does with socat). Sessions there are marked "sandboxed (files only)".
- **When there can be no sandbox** (no bubblewrap, user namespaces refused, or the agent not signed in for agents): the session is refused, with the reason. The user can choose "run it, and say it is not sandboxed" or "off" (Settings › Providers and secrets; `sandbox` in `~/.drydock/config.json`; `DRYDOCK_SANDBOX` overrides it). Every session's record says `sandbox: on | partial | off`, shown on its page.
- **Tried for real at every start:** a self-test (a write inside works; a hidden read, a write outside and a direct connection are refused), shown in Settings with "Try it again".
- **Per workspace** (Workspace settings › How work gets done): more domains, and more folders agents may write (`workspaces.setSandbox`). An entry is a domain (`*.example.com` for every name under it) or an IPv4 address, such as a server on a tailnet; a pasted address (`http://100.64.0.5:8080/path`) keeps just its host, and the proxy lets any port on it through (7 Dec 2026).
- A session's MCP server is told the daemon's address (`DRYDOCK_MCP_URL`): it cannot read `~/.drydock/daemon.json` from inside.

### Toolchains in the sandbox (built 7 Dec 2026)

Found when a Flutter workspace's agents could not run Flutter (it writes its own `bin/cache`, in Homebrew's folder), then looked at for every language with an outside review (Fable) and tried for real in Seatbelt: npm, Puppeteer's Chrome, Flutter, Xcode builds for the simulator, `simctl` install and launch. The rule: tools keep their state in the agents' home; what the user installed is read, never written; what cannot be moved is copied per workspace; what needs the user's own keys or devices runs outside the sandbox, by the user's hand (`host/src/toolchains.ts`, `host/src/devices.ts`).

- **State in the agents' home.** A sandboxed session's environment leaves out the state folders the user exported (`CARGO_HOME`, `PUB_CACHE`, `GOMODCACHE`, `PLAYWRIGHT_BROWSERS_PATH`, …: they pointed at the user's home, read only here), so each tool falls back to one under `HOME`. It sets `NPM_CONFIG_PREFIX` (global installs; npm's own is Homebrew's), `GOPATH` (it was passed through, at the user's read-only `~/go`), `PNPM_HOME`, `GRADLE_USER_HOME` and `JAVA_TOOL_OPTIONS=-Duser.home=…` (Java finds the home by the user's record, not `HOME`), and puts their `bin` folders first on `PATH`. Location variables (`JAVA_HOME`, `ANDROID_HOME`, `GOROOT`, `NVM_DIR`, `PYENV_ROOT`) still pass: those are read. `RUSTUP_HOME` points at the user's `~/.rustup`, read only, so rustup's proxies find their toolchains.
- **macOS frameworks** find the home folder by the user's record, not `HOME`: Xcode's DerivedData and logs, Chrome's crash reporter. `CFFIXED_USER_HOME` is the agents' home, with its `Library/Application Support`, `Caches` and `Preferences` made.
- **Xcode.** It starts a sandbox of its own for Swift package manifests and plugins, and macOS refuses a sandbox inside another (`sandbox_apply: Operation not permitted`). Flutter runs `xcrun xcodebuild`, not `xcodebuild` from `PATH`, and Xcode does not read its defaults from the agents' home, so Drydock puts `xcrun` and `xcodebuild` wrappers first on the agents' `PATH` (`host/agent-bin/`) that add `-IDEPackageSupportDisableManifestSandbox=YES -IDEPackageSupportDisablePluginExecutionSandbox=YES`: ours holds them. Xcode also writes a few names in the per-user temp folder whatever `TMPDIR` says (`TemporaryItems`, `TemporaryDirectory.*`, Interface Builder's pipes, `xcrun_db`, result bundles, UUID folders); the policy lets a session write those names there (`writeMatch`, a Seatbelt pattern), not the folder. With these, `flutter build ios --simulator` builds a new app inside the sandbox, and `xcrun simctl` boots, installs, launches and takes screenshots (CoreSimulator runs outside).
- **Flutter, a copy per workspace.** Flutter writes next to itself and has no setting to move that. For a workspace with a `pubspec.yaml` (at the top, or a level or two down), the daemon makes `~/.drydock/toolchains/<workspace>/flutter` before the session starts: a clone of the user's (`cp -c`: on APFS it shares the original's blocks, about 10 MB and 6 seconds for 3.8 GB), run once outside the sandbox, again when the user's Flutter changes version, and removed with the workspace. Its sessions get it on `PATH` and as `FLUTTER_ROOT`, writable. One per workspace, so what one workspace's code does to it reaches no other (a shared copy in the agents' home would let one workspace's packages tamper with what another runs).
  - **At the release the project needs.** Homebrew updated the user's Flutter to 3.50.1 and Pikachat's locked packages only resolve on 3.44.x (`riverpod_generator` against 3.50's pinned `test_api`), so a copy of the user's is not always enough. A workspace's setting (Workspace settings › How work gets done › Flutter; `workspaces.setFlutter`, `workspaces.flutter`), else the project's pin (`.fvmrc`, `.fvm/fvm_config.json`, `.tool-versions`, mise), names a release; the copy's own git checkout moves to that tag (fetched from Flutter's repository when the user's has not got it) and its cache is dropped, and the daemon downloads that release's engine outside the sandbox. Only a release number reaches git (`3.44.9`, `3.45.0-0.1.pre`), never a branch or anything read as an option. A pinned copy stays when the user updates theirs. On this Mac: 3.44.9 from the user's 3.50.1 checkout in 74 s and 2.2 GB (a different release shares nothing); on it Pikachat's lockfile resolves unchanged.
  - **Fetched ahead:** the artifacts for the platforms the project has folders for (`flutter precache --ios --android …`), so agents never need Google's download host.
  - Agents are told to ask for another release by adding a `.fvmrc`, never to make their own copy. The three copies Pikachat's agents had made in the agents' home (4.1 GB) were removed.
- **More download sites by default:** Maven Central, Google's Maven and `dl.google.com` (Android SDK), Gradle's plugins and distributions, CocoaPods' CDN, Rust's and Node's downloads, and Playwright's browser downloads.
- **Agents ask for what is refused** (`request_access`, `workspaces.requestAccess`): one folder to write or one domain to reach, and why. It waits on a card in the workspace's Chat and on Home ("Allow access"; on the phone too, `home.item` kind `access`); allowed, it joins the workspace's sandbox list (a domain works at once, a folder from the next run) and the PM is told either way. Never asked for: the user's home itself, or where keys, sign-ins and private records are (`~/.ssh`, `~/.aws`, `~/Library/Keychains`, `~/.drydock`, browser and mail data).
- **Told to the agent** (appended to its instructions when it runs sandboxed): where it writes, that its tools' caches are in its home, its workspace's Flutter, browsers headless with `--no-sandbox` on localhost, and to ask rather than work around (before this, Pikachat's agents copied Flutter into the agents' home three times, 4 GB).
- **A phone: run by the user, outside the sandbox** (Workspace settings › Code › Run on a device; `workspaces.setDeviceCommand`, `devices`, `runOnDevice`, `stopDevice`, `device`). The sandbox keeps agents from USB and Wi-Fi devices (`/var/run/usbmuxd`, device tunnels) and from the signing certificate and profiles in the user's keychain, and should. The user sets a command (suggested for Flutter: `flutter run --release -d {device}`), picks a device from Flutter's or Xcode's list, and presses Run, in the shell or from a paired phone; the daemon runs it in the workspace's folder as the user. `{device}` goes in as a variable, never as text. The command is kept on the workspace record, which only Drydock writes, so no agent can set or start it.
- **Browsers:** Chrome can run inside the sandbox headless with `--no-sandbox` and the home lookup above, against servers on localhost. Outside websites from a browser are still closed: Chrome ignores `HTTPS_PROXY` and cannot send the proxy's per-session password.

Checked: `host/src/toolchains.test.ts` (the environment, the Xcode wrappers and temp names, the Flutter copy made once, again on a new version, and removed); `test/sandbox.test.ts` (a sandboxed agent's tool folders, the Xcode wrapper on its `PATH`, its own writable Flutter while the user's stays as it was, what it is told, and an access request asked, deduplicated, refused for `~/.ssh`, shown on Home and the phone, allowed into the list); `test/devices.test.ts` (the suggestion, the agent refused, the run's folder, home and output, one at a time, stop). By hand on this Mac (7 Dec 2026): a new Flutter app built for the iOS simulator inside the sandbox with the wrappers and temp names, installed, launched and screenshotted; the real Flutter 3.50.1 copied in 6 s for 10 MB.

Still to do here:
- [ ] Chrome reaching outside websites (a local unauthenticated port per session that forwards to the proxy, or Chrome's proxy flag with a per-session port).
- [ ] An Android emulator and Gradle build tried for real in the sandbox (no Android SDK on this Mac yet).
- [ ] A real phone through Run on a device (no phone connected and no signing certificate on this Mac yet).
- [ ] Swift packages a Flutter or iOS project depends on, fetched in the sandbox (the app tried had none).

Checked:
- macOS (`test/sandbox.test.ts`, a stand-in agent whose shell asks no permission, inside the real sandbox): it works in its workspace and commits; it cannot read the user's home (also not with a script it wrote), other workspaces, the library's data or Drydock's home; it cannot write outside, plant a git hook or change `.drydock`; a direct connection is refused, a domain not on the list is refused by the proxy and said in the transcript, an allowed one passes, and the proxy refuses a request without the session's password.
- Linux (bubblewrap in a Debian container given user namespaces, 30 Nov 2026): the same policy held on 20 checks (workspace, worktree and library sessions). In a default Docker container bubblewrap does not start, and Drydock says why.
- Real Claude Code 2.1.333 and its ACP adapter start inside the sandbox with the agents' home, and stop at "Not logged in".

Still to do:
- [ ] **A real agent, signed in for agents, doing work in the sandbox** (needs the user's token): Claude Code through the model gate to the real API, that nothing asks for a Keychain, that plan usage and model lists still answer (a `setup-token` token may not reach the usage endpoint; the gate passes `/v1/` only), and what else it needs opened (its own files, domains). Checked with a stand-in for Anthropic in `test/sandbox.test.ts`.
- [ ] The same for Codex. Its own sandbox would be a sandbox inside ours, which macOS refuses: it may need its own switched off (`danger-full-access`) under Drydock's.
- [ ] The network on Linux, through the proxy.
- [ ] Bringing the user's Claude setup into the agents' home when they ask (global instructions, skills, chosen MCP servers and their domains). Until then sandboxed agents have Drydock's skills and tools, not the user's personal ones.
- [ ] `.env` files inside a workspace are readable from a shell there (the app needs them); only the guard and Claude Code's deny rules keep them from file tools.
- [ ] Windows: no sandbox; WSL2 or Docker.

## Phase C: the Docker install

1. **Listen address:** a `--host` option or `DRYDOCK_HOST`. The default stays `127.0.0.1`; the compose file publishes only to the Mac (`127.0.0.1:7800:7800`).
2. **The secrets key without a keychain:** `DRYDOCK_SECRETS_KEY_FILE`, read from a Docker secret, not an environment variable that `docker inspect` shows.
3. **The folder picker without Finder:** when no dialog is available, the form takes a typed path and says why. A path the container can't see is refused with "mount it first".
4. **Same paths inside and out:** mount the library and each workspace folder at the path it has on the Mac, so existing workspaces keep working and the desktop app's paths match. Write `daemon.json` with the URL the Mac can reach.
5. **The image:**
   - Node, git, Claude Code and Codex, with `better-sqlite3` built for Linux;
   - run as a user that isn't root;
   - `cap_drop: ALL`, `no-new-privileges`, never `--privileged`, **never the Docker socket**.
6. **Mounts:** the library, the chosen workspace folders, and a `drydock-agents` volume holding the agents' home folders (`~/.claude`, `~/.codex`) for sign-ins. Skill folders are read-only unless the user wants Settings › Skills to switch them. Nothing else from the Mac's home folder.
7. **Signing in:** `docker compose exec drydock claude login` (and `codex login`), done once. The login lands in the `drydock-agents` volume, and every workspace container (Phase E) mounts the same volume, so there is no sign-in per workspace. The Mac's own Claude Code login can't be reused: on macOS it is in the Keychain, not a file. Drydock still never reads or touches the credentials; it only mounts the volume.
8. **The rest of the settings check below:** the desktop app only attaches (`DRYDOCK_REMOTE`); `drydock service` explains that Docker restarts it; Settings › Skills says which agent folders aren't mounted.
9. **File watching across the mount:** a periodic rescan backs up `fs.watch`, so an edit made on the Mac is never missed for long.
10. **Network (optional):** an egress proxy with a domain allowlist, in the compose file, for users who want the network closed too.
11. **Verify:**
    - `rm -rf /` inside the container leaves the Mac untouched;
    - an agent cannot read `~/.ssh`;
    - a mounted project is still protected by the command guard;
    - existing workspaces open at the same paths;
    - the desktop app attaches.

## The settings check: what assumes the Mac

Every place Drydock touches the machine, and what it needs under Docker:

| Where | What it does today | Under Docker |
|---|---|---|
| Daemon address (`host/src/server.ts`) | Listens on 127.0.0.1 | `DRYDOCK_HOST`; published to the Mac only (C1) |
| Secrets key (`host/src/secrets.ts`) | The macOS keychain, or `secret-tool` on Linux, or `DRYDOCK_SECRETS_KEY` | `DRYDOCK_SECRETS_KEY_FILE` from a Docker secret (C2) |
| Workspace folder (New workspace, workspace Settings › Folder, Choose…) | Finder's dialog (`osascript`), zenity or kdialog; typed paths are checked with `existsSync` | No dialog: a typed path, which must be a mounted folder. A path that isn't mounted is refused, and the form says to mount it (C3, C4) |
| Agent working folder (Settings › Agents › folder) | Any absolute path | Must be a mounted folder; same check |
| Install a package from a folder (Settings › Packages) | An absolute path on this machine | A path inside the container. Bundled packages and git URLs work as they are |
| Skills (Settings › Skills) | Scans `~/.claude/skills`, `~/.codex/skills`, `~/.gemini/skills`, `~/.agents/skills`, plugins; switching off moves the folder; Install copies into them | Sees only what is mounted; Switch and Install need those mounts writable. The page lists which folders are missing (it shows `exists` today) |
| Providers and secrets (Settings › Providers) | Finds agent CLIs on PATH and in the usual folders; asks each whether it is signed in; reads Claude's and Codex's usage files | The CLIs come with the image; sign in once inside (`docker compose exec drydock claude login`); usage needs `~/.claude` and `~/.codex` mounted |
| Background service (`drydock service install`) | launchd on macOS, systemd on Linux | Not used: the container's restart policy. The command says so |
| `drydock hooks install` (agents run outside Drydock) | Writes the hook into the Mac's agent settings, pointing at `~/.drydock/daemon.json` | The hook runs on the Mac and must reach the container. `daemon.json` holds the URL the Mac can reach (C4) |
| Desktop app (`desktop/main.mjs`) | Attaches to a running daemon, else starts one | Attaches to the container. It must never start a second daemon on the same library: a `DRYDOCK_REMOTE` setting makes it only attach, and say so when the container is down |
| `DRYDOCK_HOME` (`~/.drydock`: token, `daemon.json`, approvals, secrets database) | On the Mac | A volume. The token and `daemon.json` are shared with the Mac, for the desktop app and the CLI |
| File watching (`host/src/watcher.ts`) | `fs.watch`, recursive | Across the mount, events can be missed: a periodic rescan backs it up (C8) |
| Ideaboard's attachments, notes, workspaces' git | Files in the library | No change: the library is mounted |
| Theme, Planning, Tech spec and other package settings | Records in the library | No change |

## Phase D: workspaces kept apart inside Docker

1. **The command guard's path rule** (A3) is the first line: an agent edits and runs commands only in its own session's folder.
2. **Then:** one container per workspace, with only that workspace mounted (Phase E). It is the strongest isolation, and it is also how a workspace's project runs.

## Phase E: a container for each workspace

When Drydock runs in Docker, a workspace's project needs somewhere to run: its dev server, its database, its tests. Each workspace gets its own dev container, and its agents run inside it.

### How the pieces fit

| Container | Holds | Can reach |
|---|---|---|
| `drydock` | The daemon, the shell, the library | The launcher; each workspace container's agents over stdio; the Mac only on port 7800 |
| `drydock-launcher` | The only access to the Docker socket. Starts and stops workspace containers, and nothing else | Docker |
| `dev-<workspace>` | That workspace's folder, its tools (from its devcontainer), its agents (Claude Code, Codex) | The daemon's MCP server and hook endpoint; its own services; the network its workspace allows |
| The workspace's services (database, cache) | From its compose file or devcontainer | Only its own workspace's network |

### The steps

1. **The launcher.** A small service, the only thing given `/var/run/docker.sock`. The daemon asks it to start, stop or rebuild `dev-<workspace>`; it accepts only those requests, with the workspace's own folder as the only mount, and refuses anything else (`--privileged`, other mounts, host networking). The daemon itself still never sees the socket (C5).
2. **What runs in the container.** The workspace's `.devcontainer/devcontainer.json` if it has one (image, features, ports, post-create command); otherwise Drydock's base image (Node, Python, git, Claude Code, Codex). A workspace's services come from its compose file. The workspace's Settings shows the container: running, stopped, rebuild, its log.
3. **Agents run inside.** The ACP agent is started with `docker exec -i dev-<workspace> claude-code-acp` (or `codex-acp`), so stdio works as it does today. The MCP server and the per-session hook (A2) point at the daemon's address on the internal network, with the session's token as now. The command guard (A3) runs in the daemon, as before.
4. **Same paths.** The workspace folder is mounted at the path it has on the Mac, so the file paths agents report, the shell shows and the Mac opens all match.
5. **Worktrees move into the workspace.** Today they are in the library (`data/worktrees`, `host/src/agents.ts`, `host/src/changes.ts`), which the workspace container can't see. They move to `<workspace>/.drydock/worktrees/` (ignored by git), so a delegated agent's worktree is inside its container. Natively they stay where they are.
6. **Signing in.** Every workspace container mounts the shared `drydock-agents` volume (C7). Signed in once, every workspace is signed in. Token refreshes write back to the volume, which every container sees.
7. **Previews.** A dev server in `dev-kusic` on port 3000 is opened at `http://kusic.localhost:7800/`. The daemon proxies it (websockets too, for hot reload), so only port 7800 is published to the Mac, and a port clash between two workspaces doesn't matter. The session's page and the workspace's page list what is listening, with an Open link.
8. **Workspaces kept apart.** Each workspace has its own Docker network with its services; the daemon joins each one. One workspace's container can't reach another's or its database. The network out follows the workspace's allowlist (C10), when that is on.
9. **Starting and stopping.** A workspace's container starts when one of its agents does, or when the user opens a preview, and stops after it has been idle for a while (a setting). Its folder is on the Mac, so stopping loses nothing; packages installed outside the folder come back from the devcontainer's post-create command.
10. **Apple workspaces stay native.** Xcode, the iOS simulator and Swift for Apple platforms need macOS, which no Linux container can run. A workspace can be marked "runs on the Mac": its agents then run natively, as today, with the command guard and the native sandbox (B) as its walls. The workspace's page says it isn't in a container.
11. **Verify:**
    - two workspaces, each with a dev server on port 3000, both open at their own `<workspace>.localhost:7800`;
    - an agent in one workspace can't read the other's folder or reach its database;
    - signed in once, an agent in a new workspace runs without signing in;
    - hot reload works through the preview;
    - the daemon's container has no Docker socket, and the launcher refuses a request for another mount;
    - an Apple workspace runs its agents natively.

### Signing in: the shared volume or a token

The shared volume is the default: one sign-in, and Drydock never handles a credential. Its cost is that every workspace container holds the full login, so an agent in one could read it. That is no worse than a native install, where agents run as the user and can read `~/.claude`. The narrower option, a long-lived token per container (`claude setup-token`, passed as `CLAUDE_CODE_OAUTH_TOKEN`), means Drydock stores and passes a token, which breaks the rule above. It is for the user to decide, and is checked against their subscription first.

## Order and why

1. **A1, then A2's real check** (Claude Code and Codex): small, and they help every install at once.
2. **A3, the command guard:** the actual protection, in every setup.
3. **B1–B5:** the strong wall for native installs, the common case.
4. **C:** the Docker install, for users who want everything contained.
5. **A4 and B6:** audit and polish, once the walls exist.
6. **E:** a container for each workspace, once the Docker install works. E1 (the launcher), E3 (agents inside) and E5 (worktrees) first; previews (E7) and idle stopping (E9) after.

## Decided (13 Nov 2026)

- **The command guard is built in and on by default**, like Skills and Providers: it isn't a package, so it can't be uninstalled or forgotten. Per workspace, it can be relaxed with an allowlist. Packages can still add their own rules through `tool.call.before`. Phase A3 below becomes a core feature, with a Settings › Command guard tab.
- **Docker is an official way to install Drydock.** Every setting that assumes it runs on the Mac must work in the container too (the settings check below).
- **The guard's rules start from dcg and cc-safety-net**, after checking on GitHub that their licences allow it (and crediting them); Drydock's own rules (the session's folder, `~/.drydock`) sit on top.
- **Codex is installed here:** its hook (A2) and sandbox (B4) are checked for real. Gemini CLI and Antigravity: the user will check what they offer.
- **In Docker, each workspace has its own container** (Phase E), started by a launcher that alone holds the Docker socket. Its project runs there, opened at `<workspace>.localhost:7800`. Apple workspaces run natively.
- **One sign-in for all workspace containers**, through the shared `drydock-agents` volume.

## Still to decide

- Network: closed by default with an allowlist of domains, or open with the command guard only?
- How long a workspace's container stays up when idle (E9).
- A token per container instead of the shared sign-in (E, "Signing in"), only if the user wants it narrower.
