# Remote access: Drydock from your phone

Built 6 Dec 2026. The owner's phone (a native launcher page first; any other client the same way) sees Home and answers what waits on them, from anywhere, through a tunnel the user runs in front of Drydock: Tailscale `serve`, Cloudflare Tunnel, a reverse proxy. Drydock knows about no vendor. It still listens on `127.0.0.1` only; there is no option to listen elsewhere. Push notifications are not part of this.

## What is built

- **Remote hostnames** (`remote.ts`), off by default. `~/.drydock/config.json` holds `remote.hosts`, the names Drydock may be reached at through a tunnel. Empty by default: for everyone who does not add one, nothing changes. Set them in Settings › Remote access, with `drydock remote add <host>`, or with `remote.addHost` / `remote.removeHost` / `remote.hosts`. A name is a plain lowercase DNS name, with the tunnel's port when it serves Drydock on one (`mac.your-tailnet.ts.net:8240`; `:443` is dropped): no scheme, wildcard or IP address, nothing under `.localhost`. A request's `Host` is matched by name, with or without the port; pairing links and the allowed browser origin carry the port. Names edited into the file by hand are read when Drydock starts.
- **Devices** (`auth.ts`): a new kind of caller, `device`, with a token of its own, paired by a one-time code shown as a QR code, revocable. Tokens are kept as SHA-256 in `~/.drydock/devices.json` (0600), like MCP connections, and compared in constant time.
- **`home.summary`** (`summary.ts`): Home in one call.
- **`home.item {kind, id}`**: the detail behind one thing on Home, with the calls that answer it.
- **Resuming live updates** (`live.ts`): every WebSocket notification carries a cursor; `events.since {cursor}` replays what came after it.
- **Settings › Remote access** in the shell: the hostnames, Pair a device (QR code and the code as text, with its expiry), the paired devices with Revoke (confirmed in place). The QR code is drawn in the browser by [uqr](https://github.com/unjs/uqr) (MIT, no dependencies, a port of Project Nayuki's generator); nothing is sent anywhere to make it.
- **CLI**: `drydock remote add <host[:port]> | remove <host> | list | pair | devices | revoke <id>`. `pair` prints the code and links, for a Drydock with no screen (Docker).

## The security rules

1. **Loopback only.** The daemon binds `127.0.0.1`. A tunnel on the same machine passes requests on to it.
2. **A remote hostname is a device's door, and nothing else.** A request whose `Host` is one of the remote names:
   - authenticates with a device token only (`Authorization: Bearer dev_…`). The session cookie, the local token (`~/.drydock/token`), package and agent tokens and MCP connection tokens all count as nobody there (`Auth.resolve(…, remote)`);
   - reaches `POST /rpc` and the `/ws` WebSocket only. `/session` (the web app's cookie handshake), `/app/` (the web app), `/pkg/…` (packages' pages) and `/` answer 404. Previews (`<slug>.localhost`) cannot be reached: a remote name is never under `.localhost`, and a preview is matched by that suffix alone;
   - without a token, may call `devices.pair` and nothing else. `GET /ping` (`{"app":"drydock","hostApi":…}`) and `GET /pair` (a line of text saying it is a pairing link) are the only other answers;
   - may not act as a package (`x-drydock-package` is refused for anyone but the user on loopback).
3. **HTTPS only.** Drydock sits behind the tunnel on plain loopback and cannot see TLS itself. A remote request whose `X-Forwarded-Proto` is there and is not `https` is refused; one without the header is let through, since some tunnels do not send it. **The tunnel must end HTTPS**: that is the tunnel's job, and Drydock cannot check it. Pairing links are always `https://<host>/…`.
4. **The tunnel must pass the original `Host` on.** A request under a loopback name (`localhost`, `127.0.0.1`, `[::1]`) that carries a forwarding proxy's headers (`X-Forwarded-For`, `X-Forwarded-Host`, `Forwarded`, `X-Real-IP`, `CF-Connecting-IP`, `Tailscale-User-Login`) is refused, with "came through a proxy under this machine's own name". A tunnel that rewrote the Host to `localhost` would otherwise reach everything loopback may (anyone can forge an `Origin` header outside a browser, and the session handshake trusts it). This cannot catch a proxy that rewrites the Host *and* adds none of those headers (nginx's default `proxy_pass` sends `Host: 127.0.0.1:7800` and no forwarding headers): never put Drydock behind one like that. Check with `curl https://<host>/ping`.
5. **A device may call a fixed list of methods, and nothing else** (`DEVICE_METHODS` in `api.ts`): one table, checked in `dispatch` before anything else, so a method added later is refused for devices until it is put on the list. A device's allowed call runs as the user. The list:
   - read: `home.summary`, `home.item`, `events.since`, `home.feed`, `agents.waiting`, `changes.get`, `changes.diff`, `workspaces.state`, `workspaces.activity`, `home.working`, `workspaces.tasks`, `workspaces.processes`, `appearance.get` (how Drydock looks, so a phone can match: docs/themes.md), `workspaces.device`, `workspaces.devices`, and `subscribe` on the WebSocket;
   - act: `home.send` and `workspaces.send` (no attachments: those are files on the computer), `home.answer`, `agents.permit`, `agents.prompt`, `agents.cancel`, `agents.close`, `changes.approve`, `changes.reject`, `changes.comment` (asking for changes is a comment: it goes back to the worker), `workspaces.decideMember`, `workspaces.decideVertical`, `workspaces.approveBrief`, `profiles.decide` and `workspaces.decideChecks` (the PM's proposed members and verticals, the Brief, what agents want to remember, and a workspace's checks: only what Drydock suggests, or none, never a command the phone wrote; added 6 Dec 2026: asking for changes to the Brief is `workspaces.send` to the PM), `workspaces.decideAccess` (what an agent asked its sandbox to let it do) and `workspaces.device`, `workspaces.devices`, `workspaces.runOnDevice`, `workspaces.stopDevice` (running the app on a phone or simulator with the command the user set on the computer; the phone cannot set it; added 7 Dec 2026), and `tools.call` for `plan.approve`, `plan.send_back`, `plan.start_phase`, `plan.roadmap`, `techspec.approve`, `techspec.send_back` and `board.list` only, with no `presence`, `standing` or `parent`. `board.list {workspace, all?, done?}` (the Board package, 0.15.0; reads only) is a workspace's board as its tab shows it: each lane in order with its total and its cards (the active phases' and the last `done` done ones, 20 by default), each with its description, criteria and their evidence, size, kind, vertical, phase, time in its lane and whether it is stuck, the agent on it (live or last) and its change's status. Moving cards stays on the computer. `plan.roadmap {workspace}` (the Plan package, 0.6.0, added 10 Dec 2026; reads only) is the project's roadmap: its steps in order (`name`, `status` planned / ready / active / done, `done` of `total` tasks, `after`: the steps it waits for) and `waiting`, what waits on the user: a proposed plan or changes to it (`starts`: the steps approving starts, `tasks`, `dropping`) or a step that waits to be started (`plan.start_phase {phase}`).
   - Never: secrets, providers, passwords, passkeys, settings, packages, skills, agents' profiles, the sandbox, git in your folder (`workspaces.git*`), file reads (`workspaces.readFile`, `files`, `search`, `findFiles`), deploys, devices and remote access themselves, writing records (`entities.*`).
   - Live updates: a device hears `entity.changed` for what Home is drawn from (workspaces, posts, sessions, changesets, cards, specs, plans, phases, assignments, agent profiles and proposals), never notes, and `agent.update`; `events.since` filters the same way. No `tool.progress`.
   - Device tokens work from loopback too (for tests and local clients), held to the same list.
6. **Passkeys (presence).** Only the deploy package asks for a passkey (`confirmProtected` in `packages/deploy/src/util.ts`, on its protected releases and teardowns, through `tools.call`). None of the actions on a device's list asks for one: `agents.permit`, `changes.approve` and the plan and spec decisions check that the user made the call, not that a passkey proved it. A device cannot show a passkey (WebAuthn is bound to Drydock's own page), so: deploy tools are not on its list, a device's `tools.call` may not carry a presence token (refused: "a device's tool call carries no passkey"), and so a tool that asks for presence never sees `verified` from a device. Nothing is let through in silence: an action that needs a passkey is done on the computer.
7. **Pairing.** `devices.pairBegin` (the owner only, so never through a remote name) makes a code of 20 characters (100 random bits, Crockford base32, typed in any case, dashes optional), good once, for five minutes. A new code replaces the last. `devices.pair {code, name}` trades it for the device's token, shown once. Wrong codes are counted together (behind a tunnel every request comes from the same loopback address): five in a row end the code and lock pairing for 15 minutes, or until the user starts again on the computer. The code rides in the link's fragment (`https://<host>/pair#<code>`), which browsers and proxies do not send on.
8. **Revoking** (`devices.revoke`) stops the token at once and closes that device's open WebSockets (close code 4001).
9. **Seen.** Each device's last call (to the minute) and where from (the first `X-Forwarded-For` address the tunnel gave, said to be "through the tunnel" without one, or "this computer") show in Settings. The address is what the tunnel says: informational, not proof.
10. Every call a device makes is in the audit log as `device:<id>`.

## Setting it up, with Tailscale serve

Tailscale keeps Drydock inside your tailnet: only your own signed-in devices reach it at all. A public tunnel (a Cloudflare quick tunnel, a public reverse proxy) works the same way, but then anyone can reach `/ping` and try codes; the code and the lockout are what stand in the way.

1. Install Tailscale on the computer that runs Drydock and on your phone; sign both in to your tailnet. Turn on HTTPS certificates for the tailnet (admin console › DNS › HTTPS Certificates).
2. On the computer, serve Drydock's port over HTTPS to the tailnet (Drydock's port is 7800 unless you changed it):
   ```bash
   tailscale serve --bg 7800
   ```
   `tailscale serve status` shows the address, e.g. `https://mac.your-tailnet.ts.net/`. If port 443 is taken by something else, serve on another port: `tailscale serve --bg --https=8240 7800`, at `https://mac.your-tailnet.ts.net:8240/`.
3. Tell Drydock that name, with the port if it has one (Settings › Remote access, or):
   ```bash
   drydock remote add mac.your-tailnet.ts.net        # or mac.your-tailnet.ts.net:8240
   ```
4. Check from the phone's browser, or any machine on the tailnet: `https://mac.your-tailnet.ts.net/ping` answers `{"app":"drydock",…}`. `unknown host` means the name is not added (or the tunnel changed it); `came through a proxy under this machine's own name` means the tunnel rewrote the Host header (see rule 4).
5. Pair: Settings › Remote access › Show a pairing code, and scan it with the app you are pairing (or `drydock remote pair` and type the code).

Unverified here: the rules above were checked against requests made as a tunnel passes them on (tests in `test/remote.test.ts`), not through a real Tailscale or Cloudflare tunnel. That Tailscale serve passes the Host header on and sends `X-Forwarded-Proto: https` is expected, not yet seen. Try step 4 first.

## The API a device client implements

All calls are JSON-RPC 2.0, `POST https://<host>/rpc` with `Authorization: Bearer <token>` (except pairing), or over the WebSocket at `wss://<host>/ws` (the same header on the handshake). Method schemas are in `sdk/schemas/methods/`.

**Pairing.** Scan `https://<host>/pair#<code>`; the host is where Drydock is, the fragment is the code. Then, without a token:
```json
{"jsonrpc":"2.0","id":1,"method":"devices.pair","params":{"code":"7KQ2M-…","name":"Pixel 9"}}
→ {"result":{"device":"d1a2b3c4d5e6","token":"dev_…"}}
```
Keep the token in the platform's secure storage (Android Keystore, iOS Keychain). A refusal says why: wrong or used code, expired, or locked.

**Home.** `home.summary` returns, in Home's order (stopped lines first, the longest waiting first; then moving; then quiet; the main agent's line only when something waits there):
- `headline` (`desk`, `work`: Home's own line over the page) and `counts` (`decisions`, `stopped`, `working`, `running`, `doneToday`);
- `lines`: per project its `id`, `name`, `state` (stopped, moving, quiet), `status` ("Ada working"), `phase`, `starter` steps, `cards` per Board lane, `pm`, `happened` (the last three things), `waiting` (what waits on you, most important first), `gate` (the desk button's words), `waited`, `working` (runs at work: agent, what on, what it is doing), `next` (what comes next) and `messages` (the PM's last three);
- `outside`: what waits on you outside any project (the main agent's questions, permissions, reviews, memories);
- `running`: every agent at work anywhere;
- `cursor`: give it to `events.since` to hear what changes after this.

Each waiting item has a stable `kind` and `id`, its `title` (Home's words), `gate`, `who`, `since`, `waited`, `source`, and `detail` (whether `home.item` explains it). Kinds: `permission`, `question`, `access` (with detail: the folder or domain an agent asks for and why, with Allow / Refuse through `workspaces.decideAccess`), `change`, `plan`, `spec`, `team`, `vertical`, `brief`, `memories`, `checks` (with detail; checks' (id: the workspace) is what Drydock suggests from the project, with Use these (when it suggests any) and No checks, through `workspaces.decideChecks`; memories' (id `learnings`) is every proposal still waiting, each with its agent, kind, text, why, workspace, the risk Drydock's check found and its own Keep / Turn down through `profiles.decide`; a team's is its members and Add / Turn down for each still proposed, then Add all, through `workspaces.decideMember`; a vertical's is its name and why, with Add / Turn down through `workspaces.decideVertical`; the Brief's, with the workspace as its id, is its text and whether it is approved, with Approve (`workspaces.approveBrief`) and Ask for changes (`workspaces.send`, the client filling `text`)); `chat`, `checks`, `stuck`, `phase`, `memories`, `other` (decided on the computer, or by answering in Chat with `workspaces.send`).

**The detail.** `home.item {kind, id}`; `kind: "agent"` with a session id (from `running` or a line's `working`) for a run at work. Each answer has `actions`: `{label, method, params, fill}`, the call that answers it, where `fill` names what the client fills in (`answers`, `text`, `args.comments`).
- `permission`: the agent, project, what it works on, the command or tool input in full, the guard's reason, the options; actions `agents.permit {session, request, optionId}` per option, and Refuse (`optionId: null`).
- `question`: the questions with their options; action `home.answer {post, answers}` (`answers`: per question `{picked: [...], text}`).
- `change` (an id, or several joined by commas for a phase): per change its title, status, version, worker, files with lines added and removed, what the reviewer said, comments, checks, conflicts; actions `changes.approve {ids}`, `changes.reject {ids}` (while ready), `changes.comment {id, text}`. `changes.diff {id, path}` reads one file's diff.
- `plan`: title, status, by, points, why, phases (name, goal, after which, cards with sizes); actions `tools.call` `plan.approve {plan}` and `plan.send_back {plan, comments}`.
- `spec`: title, status, by, summary, its Open questions section, findings, decisions, what the reviewer said; actions `tools.call` `techspec.approve {spec}` and `techspec.send_back {spec, comments}`.
- `agent`: who, on what, where, since when, its last step, the permissions it waits on; actions `agents.cancel {session}` (stop the turn) and `agents.close {session}` (end the run).

Unknown kinds, and kinds with no detail, are refused with a message that says so.

**Saying something.** `home.send {text}` to the main agent; `workspaces.send {id, text}` to a project's PM; `agents.prompt {session, prompt}` to a run that is ready.

**Live updates.** Open the WebSocket and send `{"jsonrpc":"2.0","id":1,"method":"subscribe","params":{}}`; the answer carries the `cursor`. Notifications (`entity.changed`, `agent.update`, `library.changed`) each carry `params.cursor`. Keep the last cursor you saw. After a gap (the phone slept, the connection dropped): subscribe again, then call `events.since {cursor}`; it returns the events after it (`events`, each with its cursor) and the newest `cursor`. Events may come twice across that seam: skip a cursor already seen. `reset: true` means the cursor is too old (the last 1000 are kept) or from before Drydock restarted: read `home.summary` again. Notifications say only what changed (a collection and an id), so a client re-reads `home.summary` (or the item it shows) when one arrives.

**Unpaired.** A revoked device's calls answer `a token is required` (-32001) and its socket closes with 4001: forget the token and pair again.

### Launcher widgets

What the shell's live views show, a widget reads in the same calls (`docs/plain-language-plan.md`, R2). Home is only what is under way; what comes next and what finished belong to each project.

- **Working now, every project** (Home): `home.working {}` gives `tasks` (each agent at work: `project`, `agent`, `title`, `why`, `doing`, `waiting` (it waits for your answer), `started`, `criteria {done, total, next}`, `said {text, at}`, its latest update) and `others` (other work running or waiting on you: tests on a change, a toolchain download, a run on a device, an access request: `title`, `state`, `say`, `figure`, `progress`). Waiting first.
- **One project** (a widget per project): `workspaces.tasks {id, next?: 4, done?: 12, before?}` gives `now` (as above), `next` (the queue in order: `title`, `why`, `size`, `criteria`), `done` (finished, newest first: `finished`, `criteria`, and the `changes` that made it, each openable with `changes.get`), `doneTotal` and `doneThisWeek`. For the page after, pass the last `finished` you have as `before`.
- **The rest of a project's work**: `workspaces.processes {id}`, the full Also running list, ended items included.
- Every text there is in plain words; technical detail is in `detail` where there is one, for a tap to open.
- **Refreshing.** There is no push. While the app is open, the WebSocket says when `sessions`, `posts`, `cards` or `changesets` change: read the call again then. A widget the system wakes on its own schedule reads the call again on each wake; each is one request.

## What is left

- The web Home still assembles its lines in the browser (`shell/src/lib/home.ts`); `summary.ts` is a port of the same rules. They must be kept in step until the web Home reads `home.summary` too.
- A real phone through a real tunnel, end to end.
- Push notifications.
