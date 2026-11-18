# Deployments: running a workspace's project, here and on servers

Asked for on 18 Nov 2026. Mockups: the design canvas (https://claude.ai/artifact/DmRRLFGb9QexELr9qCj89j), row "Deployments". Decisions marked **(to decide)** are the user's; the plan says what it assumes until then.

**Status (18 Nov 2026): built, D1 to D12.** Packages `deploy`, `deploy-local`, `deploy-ssh`, `deploy-digitalocean`, `deploy-gcp`, `deploy-aws`; tests `test/deploy*.test.ts`, `test/processes.test.ts`. Each phase below says what was built and what was left. Left for the user: checking each provider against a real account or server (the tests use pretend ones: Docker isn't running on this machine), and the decisions in D0. Not built: the per-session sandbox (agent-safety plan, Phase B; the warning shows instead), AWS's IAM Identity Center sign-in, and a dot on Deployments in the sidebar.

## 1. What it is

A workspace whose project can run (a web app, an API, a site) gets environments: **Local** (on this machine, opened in the browser), and any number of remote ones (**Staging**, **Production**) on a provider the user attaches: a server reached over SSH, DigitalOcean, AWS or Google Cloud. A **Deployment centre**, a top-level place in the sidebar, watches every environment of every workspace: what is live, whether it is up, how fast it answers, what was deployed when, its logs, and what went wrong.

### 1.1 In scope (version 1)
- Finding out whether, and how, a project runs (its **run profile**).
- A local environment: start, stop, restart, open, logs, health.
- Attaching providers (credentials through Settings) and defining remote environments.
- Deploying a commit to an environment, with a live log, a health check before it counts as live, and rollback.
- Watching: uptime checks, response time, incidents, and notifications in the workspace and on Home.
- Logs: build and release logs kept per deployment; live logs from the running app.
- Agents: read status and logs, start local, propose deploys; deploying anywhere but Local needs the user.

### 1.2 Not in version 1
- App stores (TestFlight, Play Console) for mobile projects such as Pikachat: a "Release" module later, its own plan.
- Kubernetes, Terraform-managed infrastructure, multi-region, autoscaling settings, databases as managed services (the plan leaves room: a provider can create them later).
- Metrics beyond uptime and response time (CPU, memory) and billing data: a later phase, where providers offer them.
- Watching while this machine is off (see 9.6).

### 1.3 Principles (each one rules out a class of blunder)
1. **Every deploy is of a commit, never of a working folder.** What runs can always be found again: the commit, and the image or archive built from it. A dirty folder can't be deployed remotely (Local may run the folder as it is, saying so).
2. **Nothing reaches beyond this machine without the user.** A remote deploy, a rollback, a destroy, attaching a provider: a click by the user, in the UI. Agents prepare and propose. Production asks for the environment's name typed, the first time each session.
3. **Keys are out of every model's reach (11).** Values go in only through the screen and never come out, not even to the shell. Provider packages use them through the daemon without reading them. Credentials that aren't stored keys are offered first. Protected actions need the user present. The OS sandbox is the wall; the guard is only a speed bump. Logs and errors are redacted for every value before they are written or shown.
4. **The least a provider needs.** For each provider the plan names the narrowest token, role or policy, and the shell shows it (copyable) when connecting.
5. **One deploy at a time per environment;** others queue. A deploy can be cancelled before release; after release it is rolled back instead.
6. **Health decides "live".** A release counts only when its health check passes within a time limit; otherwise the previous release stays (or is put back) and the deploy is marked failed.
7. **Records are files.** Environments, deployments and incidents are records in the workspace (`.drydock/`), connections in the library; logs are files. The index can be rebuilt; nothing lives only in memory.
8. **A package.** Deployments is a package (`deploy`), and each provider another (`deploy-local`, `deploy-ssh`, `deploy-digitalocean`, `deploy-aws`, `deploy-gcp`), switchable, built only on the public package format (CLAUDE.md). The core gains only what any package could use (8.1).

## 2. Words

| Word | Meaning |
|---|---|
| Run profile | How a workspace's project builds and runs: its kind, build command, start command, port, health path, the environment variables it reads, the services it needs. Detected, then confirmed by the user |
| Provider | A package that can run a project somewhere: Local, SSH, DigitalOcean, AWS, Google Cloud |
| Connection | An attached account or server of a provider, with its credentials: "DigitalOcean (personal team)", "ssh deploy@203.0.113.7". Library-wide, usable by any workspace the user allows |
| Environment | A named place a workspace's project runs: Local, Staging, Production. Bound to a connection and that provider's settings (region, size), with its variables, domain and health check |
| Release | What one commit built into: a container image digest, or an archive's checksum. Kept so a rollback needs no rebuild |
| Deployment | One attempt to put a release into an environment: who started it, its steps, its log, how it ended |
| Check | One health probe of a live environment: when, status code, response time |
| Incident | A stretch of time an environment was down or failing its checks, opened and closed by the checks |

## 3. Where it appears (the mockups, place by place)

| Place | What | Mockup |
|---|---|---|
| Sidebar, top level | **Deployments**, under Home, with a dot when something is down and a count deploying | Deployment centre |
| Deployment centre | Every environment of every workspace, incidents, deploys under way, recent activity | Deployment centre |
| An environment's page | Status, URL, release, uptime, checks, deploy history, live logs, settings, actions | Environment |
| A workspace's sidebar | **Deploy**, after Code, when the project is deployable (or "Set up deploy" when it might be) | Workspace Deploy |
| A workspace's Deploy page | Its environments as cards (Local, Staging, Production), what is deployed where, deploy and promote | Workspace Deploy |
| Deploy dialog | Pick what (commit), where (environment), review (what changes, variables), deploy, live steps | Deploy dialog |
| Settings › Deployment providers | Attach and manage connections: a card per provider, its status, what it may be used for | Providers |
| Workspace settings › Deploy | The run profile, environments, variables, domains, auto-deploy, who may deploy | Workspace Deploy (settings tab) |
| Overview | The Ship step shows live environments and their status; Needs you lists deploys waiting for approval and open incidents | (Overview, existing) |
| Inbox | A production deploy waiting for you; an incident; a failed deploy | (Inbox, existing) |
| Chat | Cards: "Deploy to staging?" (from an agent), "Production is down", "Deployed v… to Staging" | (Chat, existing) |
| ⌘K | Deploy…, Open deployment centre, Restart local, Tail logs of… | — |

## 4. Run profile: is this project deployable, and how

### 4.1 Detection (package `deploy`, tool `deploy.detect`, read-only)
Read in this order; the first that answers decides the kind, the rest add to it:
1. `drydock.deploy.yaml` in the folder: the user's own profile, used as is.
2. `Dockerfile` (or `Containerfile`): kind **container**; port from `EXPOSE`; start is the image's own.
3. `docker-compose.yml` / `compose.yaml`: kind **compose**; which service is the app (the one with `ports` and a `build`), which are services (postgres, redis, mysql, mongo: named by image).
4. `package.json`: kind **node**. Framework from dependencies: Next.js (`next build`, `next start`, port 3000), Vite (`vite build`, static `dist/` or `vite preview`), Remix, Nuxt, SvelteKit, Express/Fastify/Nest (`start` script). Package manager from the lock file (npm, pnpm, yarn, bun). Node version from `engines` or `.nvmrc`.
5. `pyproject.toml` / `requirements.txt`: kind **python**: Django (`manage.py`, gunicorn), FastAPI/Flask (uvicorn/gunicorn on the app module found), port 8000.
6. `go.mod`: kind **go** (`go build`, the binary, port from `PORT`). `Cargo.toml` with a bin: **rust**. `Gemfile` with rails: **ruby**.
7. Only static files (`index.html` at the top or in `public/`, `dist/`, `build/`): kind **static**.
8. `pubspec.yaml` with no `web/`, an Xcode project, an Android project: **not deployable here** ("a mobile app: releasing it to the stores is a later module"). Flutter with `web/`: static after `flutter build web`.
- **Variables:** names from `.env.example`, `.env.sample`, `.env.template`; names read in code (`process.env.X`, `os.environ["X"]`, `os.Getenv("X")`) found by a search, offered as "seen in code".
- **Health path:** `/health`, `/healthz`, `/api/health` if a route for it is found; else `/`.
- Result: a run profile **draft**, each line with where it came from ("from Dockerfile line 12").

### 4.2 Confirming
- The workspace's Deploy page shows the draft as a form (kind, build, start, port, health path, variables, services) with "Looks right" or edits. Saved as the workspace's run profile (record `run_profiles/<workspace>`), and offered to be written to `drydock.deploy.yaml` in the folder (committed by the user's choice, so teammates and other machines share it).
- The PM can be asked to fill gaps (an agent reads the code); its answer is a proposal the user confirms.
- **(to decide)** Whether "deployable" shows the Deploy place even before a profile is confirmed (assumed: yes, as "Set up deploy").

### 4.3 Blunders this section prevents
- Guessing a start command and deploying it: nothing deploys on a draft profile.
- Running a mobile project's build as a server: not deployable is a result, said plainly.
- Variables missed: the review step (6.3) lists every name the profile has, each set or not set per environment.

## 5. Providers and connections

### 5.1 The contract every provider package fulfils
Tools, each with a JSON schema, called by `deploy` only (not by agents directly):
| Tool | Does | Returns |
|---|---|---|
| `<p>.check` | Tests a connection's credentials and reach | ok, the account or host, what the credentials allow, problems |
| `<p>.options` | What can be chosen for an environment (regions, sizes, existing apps) | lists with labels and prices where known |
| `<p>.plan` | What a deploy of this release to this environment would do, without doing it | steps, resources to create, an estimated monthly cost when known |
| `<p>.build` | Builds the release from a commit (or says the provider builds it) | release id (image digest or archive checksum) |
| `<p>.release` | Puts a release live (create or update) | the URL, the provider's own deployment id |
| `<p>.status` | The environment's state at the provider | running, stopped, failing, missing; the release live |
| `<p>.logs` | Logs since a time, or a follow stream | lines with time and source |
| `<p>.control` | restart, stop, start | — |
| `<p>.destroy` | Removes what it created for the environment (never the connection) | what was removed |
A provider declares itself with a contribution to `deploy`'s slot `deploy.providers` (label, icon, connection form view, environment settings view) and its secrets in `provides.credentials`. Steps report progress through `ctx.host` events the deploy log shows.

### 5.2 Local (`deploy-local`)
- **Runs:** the profile's start command in the folder (dev: the dev command, e.g. `npm run dev`), or `docker compose up` for compose, or the image for container. A process kept by the daemon (or the workspace's container when Drydock runs in Docker, agent-safety plan E).
- **Address:** `http://<workspace>.localhost:7800/`, proxied by the daemon to the port the app listens on (websockets kept, for hot reload); the port itself is chosen free per workspace so two workspaces don't clash. (Builds on agent-safety plan E7; built here for the native install first.)
- **Variables:** from the workspace's Local variables (encrypted store), passed in the process environment, never written to a file unless the user asks for `.env.local`.
- **Services:** compose services start with it; for node/python profiles needing postgres/redis, Drydock offers a compose file for them (written only when the user says so).
- **Health:** the same check as remote, every 30 s while running.
- **Stops:** on demand, when the workspace is archived, when the daemon stops (said in the log), after idle hours (setting, default off).
- **Risk:** low (nothing leaves the machine), so agents may start and stop Local (their commands still pass the guard).

### 5.3 SSH server (`deploy-ssh`)
- **Connection:** host, port, user; the user's ssh-agent first (`SSH_AUTH_SOCK` of the daemon, never of agents; nothing stored; 1Password's agent asks with Touch ID; in Docker, the host's agent socket forwarded into the daemon's container only), or a private key pasted into Settings as the fallback (stored encrypted, 11.3 L3). Host key: shown on first connect with its fingerprint, the user accepts it, it is pinned; a changed key stops every deploy with a warning, never auto-accepted.
- **Check:** connects, runs `uname -a`, `docker --version`, free disk, whether the user may run docker; says what is missing ("Docker isn't installed: run the setup" with the exact commands shown).
- **Setup (optional, user-run):** installs Docker and Caddy (TLS) from their official packages; shown as a script to read, then run with a click.
- **Deploy:** the release is a container image: built on this machine (`docker build`, for the server's architecture) and sent (`docker save | ssh docker load`), or built on the server from the commit's archive (setting). Runs as `docker run` with a fixed name per environment (`drydock-<workspace>-<env>`), restart policy, variables from an env file written with mode 600 in `~/.drydock-deploy/<workspace>-<env>/`. Caddy routes the domain to it and gets the certificate. Old container kept stopped until the new one passes health, then removed (zero-downtime by switching Caddy's upstream).
- **Logs:** `docker logs --since … --follow` over the connection.
- **Status:** `docker inspect` state and the health check.
- **Least privilege:** a `deploy` user in the docker group; no root login; the plan says so in the form.

### 5.4 DigitalOcean (`deploy-digitalocean`)
- **Connection:** a personal access token with the scopes App Platform and Container Registry need (named in the form: `app:create, app:read, app:update, app:delete, registry:*`; full-access tokens are accepted with a warning), with an expiry (90 days suggested; none is flagged amber). Or a password-manager reference (11.3 L3).
- **Product:** App Platform from a container image in DigitalOcean Container Registry (a registry created on first deploy, named `drydock-<account>` unless one exists). (Droplets are covered by the SSH provider.)
- **Deploy:** build the image here, push to the registry, create or update the app's spec (service, instance size, region, port, health path, env vars as encrypted `SECRET` type), wait for the deployment's phase to be ACTIVE, then Drydock's own health check.
- **Logs and status:** the apps API (deployments, logs: build, deploy, run).
- **Cost:** shown from the chosen instance size before the first deploy.

### 5.5 AWS (`deploy-aws`)
- **Connection:** first, IAM Identity Center sign-in (device flow in the browser) to a permission set with the policy the form shows. Drydock holds hour-long role credentials and renews them while the sign-in lasts. Fallback: an access key of an IAM user made for Drydock with that policy (App Runner create/update/describe/delete, ECR repository and push, CloudWatch Logs read, IAM pass-role for the App Runner access role only). Region. Root keys refused.
- **Product:** App Runner from an ECR image (simplest managed container service). **(to decide)** Lightsail containers as a cheaper option later.
- **Deploy:** ECR repository per workspace, build and push here, create or update the App Runner service (CPU, memory, port, health check path, env vars; secrets always through Secrets Manager, 11.3 L2), wait for RUNNING, then Drydock's check.
- **Logs:** CloudWatch log groups of the service. **Status:** describe-service.

### 5.6 Google Cloud (`deploy-gcp`)
- **Connection:** a service account key (JSON, pasted into Settings) with roles Cloud Run Admin, Artifact Registry Writer, Service Account User, Logs Viewer; project id; region. The form shows the `gcloud` commands that create it, and one that sets a key expiry. Drydock mints short-lived access tokens from the key in the daemon; the package never reads it (11.3 L2). Variables go into Secret Manager.
- **Product:** Cloud Run from an Artifact Registry image.
- **Deploy:** repository per project, build and push here (or Cloud Build when local Docker is missing), deploy a revision with traffic 100% after it is ready, then Drydock's check; rollback moves traffic to the previous revision (no rebuild).
- **Logs:** Cloud Logging for the service. **Status:** the service's conditions.

### 5.7 Building images on this machine
- Needs Docker (Docker Desktop, OrbStack, colima). `deploy` checks once and says what's missing; providers that can build remotely (GCP Cloud Build, SSH on the server) offer that instead.
- Builds run in a clean checkout of the commit (a worktree under `.drydock/deploy/builds/<sha>`), never the user's folder, so uncommitted files never get in. Removed after the build.
- Architecture: built for the target's (`linux/amd64` by default; `linux/arm64` when the provider says so), with buildx.
- A build is cached per commit and profile: deploying the same commit to Production after Staging reuses the release (promote), it doesn't rebuild.

### 5.8 Attaching a provider (Settings › Deployment providers)
1. A card per installed provider package; "Connect" opens its form (the provider's view). First it asks how the key is held, safest first (11.3 L3): sign-in or ssh-agent, then a password-manager reference, then a stored key. Then the fields, the narrowest permissions with a copy button, and a link to where the token is made.
2. Saving needs a user session and, once a passkey is registered, a presence check (11.3 L4). It stores the secrets (encrypted, named per connection, write-only), then runs `<p>.check` and shows the result inline (account, region, what's allowed, what's missing, when it expires).
3. A connection lists the workspaces using it and their environments; it can be limited to some workspaces (default: all).
4. Removing a connection refuses while environments use it (they are listed, with "move" or "destroy").

## 6. Deploying

### 6.1 Environments (per workspace)
- **Local:** always there once the profile is confirmed.
- **Remote:** "Add environment": name (Staging, Production, or any), connection, the provider's settings (region, size), domain (optional; the provider's URL otherwise), health path and timeout, variables, auto-deploy, protection (Production: confirmation typed; who may deploy: the user only).
- Variables: per environment, each name from the profile with set or not set; values stored encrypted per environment; "copy from Staging"; a value is shown masked, revealed only on a click, never to agents.

### 6.2 The deploy dialog (from the workspace's Deploy page, an environment, the centre, ⌘K, an agent's card)
1. **What:** a commit: the target branch's head (default), a recent commit, or "the release now on Staging" (promote: no rebuild). Uncommitted changes are listed as not included.
2. **Where:** the environment (one).
3. **Review:** what will happen (`<p>.plan`): build or reuse, resources created, cost when known, variables not set (deploy blocked until set or marked optional), the release now live and what changes since (commits listed).
4. **Confirm:** Deploy; for a protected environment, its name typed.
5. **Live:** the steps with times (Check out → Build → Push → Release → Health check → Live), the log streaming under them, Cancel until Release, and on failure: the error, the step, the log line, and "Roll back" or "Retry".

### 6.3 The deployment's steps (a state machine, kept in the record)
`queued → preparing → building → pushing → releasing → verifying → live` or `failed` or `cancelled` or `rolled_back`. Each step has a start, an end, a result and its log range. Timeouts per step (build 20 min, release 10 min, verify 3 min; settings). A daemon restart mid-deploy marks it `interrupted` and checks the provider's status before saying what is live (never assumes).

### 6.4 Rollback
- "Roll back to <release>" on an environment or a failed deploy: releases the previous live release (no rebuild), runs the health check, records a deployment of kind rollback.
- The last 10 releases per environment are kept (images in the registry; settings); older ones are deleted from the registry after confirmation.

### 6.5 Triggers
- **Manual:** the user, from any of the places in 6.2.
- **On landing (auto-deploy):** per environment, off by default: when approved work lands on the target branch, deploy it. Never on Production unless the user turns it on there, typed.
- **Agent proposal:** an agent calls `deploy.propose` (environment, commit, why); a card in the workspace chat with Deploy (opens the dialog at Review) and Not now. Agents never deploy remote themselves.
- **(to decide)** Scheduled deploys: not in version 1.

## 7. Watching: status, uptime, incidents

### 7.1 Checks
- Every live remote environment: an HTTP GET of its health path every 60 s (setting: 30 s to 10 min), timeout 10 s; up = a 2xx/3xx in time; the response time recorded. Local: every 30 s while running.
- Two failures in a row open an incident; two passes in a row close it. The time between is downtime.
- Uptime: the share of checks up over 24 h, 7 d and 30 d; response time: median and 95th percentile per hour.
- Stored as compact daily files per environment (`.drydock/deploy/checks/<env>/<date>.jsonl`), summarised per hour for charts; 90 days kept.

### 7.2 Status shown (one word, one colour, everywhere)
| Status | When |
|---|---|
| Live | Last check up, no incident |
| Degraded | Up but slow (95th percentile over the environment's threshold, default 2 s) or some checks failing |
| Down | An open incident |
| Deploying | A deployment between queued and verifying |
| Failed | The last deploy failed and nothing is live |
| Stopped | Stopped on purpose |
| Not watched | Drydock wasn't running for part of the time (gaps shown as grey in charts, never counted as up or down) |

### 7.3 Notifications
- An incident opens: a card in the workspace chat ("Production is down: 503 since 14:02"), Needs you on Overview and Home, the dot on Deployments in the sidebar; the PM is woken to look (logs, recent deploys) and report, never to deploy.
- It closes: a line in the chat with the downtime.
- A deploy fails: a card with the step and the log line, Retry and Roll back.
- **(to decide)** Notifications outside Drydock (email, Slack, push to a phone): a later phase, through packages.

## 8. Where things live

### 8.1 Core additions (usable by any package; small)
- **Processes for packages:** a capability `processes` (approved with the package) letting a package run commands in a workspace's folder or a build worktree, every command passing the command guard, output streamed to the package. Today only agents run commands.
- **Proxy:** the daemon proxies `<workspace>.localhost:7800` to a port a package registers (`ctx.host.preview(workspace, port)`), with websockets.
- **Network allowlist per package:** already in the manifest (`network`); providers list their API domains (`api.digitalocean.com`, `*.amazonaws.com`, `run.googleapis.com`…).
- **Requests with a key, without reading it** (11.3 L2): `ctx.host.request(connection, req)` and `ctx.host.ssh(connection, command, stdin)`, where the daemon adds the auth only for the connection's provider domains. Any package can use them; the AI providers' keys can move to the same path later.
- **Presence check** (11.3 L4): passkeys registered in Settings; RPC methods marked `presence` need a fresh assertion.
- **Long jobs:** a package tool may run for minutes, reporting progress (`ctx.host.progress`) and stopping when cancelled; the ext-host keeps it alive across the call.

### 8.2 Records
| Collection | Where | Fields |
|---|---|---|
| `deploy_connections` | library | provider, label, account or host, region, held by (agent, sign-in, reference, stored), the reference when there is one, secret names, expires, allowed workspaces, last check result, created |
| `run_profiles` | workspace | kind, build, start, dev, port, health path, variables (name, required, seen where), services, source lines, confirmed |
| `environments` | workspace | name, provider, connection, settings (provider's), domain, url, health path and thresholds, variable names set, auto-deploy, protected, status, live release, stopped |
| `releases` | workspace | commit, built at, image digest or checksum, size, profile hash, kept |
| `deployments` | workspace | environment, release, kind (deploy, rollback, promote, restart), started by (user, auto, agent proposal accepted by user), steps (name, start, end, result, log range), status, error, url, duration |
| `incidents` | workspace | environment, opened, closed, first error, checks failed, downtime |
- Logs: `.drydock/deploy/logs/<deployment>.log` (redacted, 5 MB cap per deployment); live logs are streamed, not stored, except the last 1000 lines per environment for the page.
- Secrets: in the encrypted store, named `deploy:<connection>:<field>` and `deploy:<workspace>:<env>:<VAR>`.

### 8.3 API, tools and hooks (package `deploy`)
- Tools (user, via the shell): `deploy.detect`, `deploy.saveProfile`, `deploy.addEnvironment`, `deploy.updateEnvironment`, `deploy.setVariable`, `deploy.plan`, `deploy.run`, `deploy.cancel`, `deploy.rollback`, `deploy.control` (restart, stop, start), `deploy.destroy`, `deploy.logs`, `deploy.checks`.
- Tools for agents (`ask: false`, read or local only): `deploy.status`, `deploy.logs` (redacted), `deploy.propose`, `deploy.local` (start, stop, restart Local). `deploy.run` refuses an agent caller for any environment but Local.
- Hook points: `deploy.before` (filter: a package may veto, e.g. "not on Fridays"), `deploy.after` (event), `deploy.incident.opened` / `.closed` (events), `deploy.check` (event, every check; for monitoring packages).
- Slots it provides: `deploy.providers` (provider packages), `deploy.environment.panels` (extra panels on an environment's page, e.g. a database's).
- `workspace.status` items: production deploy waiting for approval, open incident, failed deploy, variables missing.
- The command guard gains rules (ask): `doctl apps create|update|delete`, `aws apprunner|ecs|ec2 run-instances`, `gcloud run deploy|services delete`, `kubectl apply|delete`, `terraform apply|destroy`, `fly deploy`, `vercel --prod`, `docker push`, `ssh <host> …` (anything run on another machine).

## 9. The pages, section by section

### 9.1 Deployment centre (`#/deploy`)
1. **Header:** "Deployments", the count live, Deploy… (opens the dialog with a workspace picker), filter (workspace, provider, status), search.
2. **Summary strip:** four tiles: Live (n), Down or degraded (n, red/amber when not 0), Deploying now (n, with a spinner), Uptime 30 d (all production environments, weighted by checks).
3. **Needs attention** (only when something does): incidents open, failed deploys, deploys waiting for approval, variables missing: each with its action (Open, Roll back, Approve, Set).
4. **Environments table:** a row per environment: workspace, environment, provider and region, status (7.2), URL, release (short commit and message), last deploy (when, by whom), uptime 7 d with a 30-bar sparkline, response time p95, actions (Deploy, Logs, ⋯). Sorted: problems first, then production, then by workspace. Rows open the environment's page.
5. **Activity:** the last 50 deployments across workspaces: status icon, workspace · environment, commit, by, duration, when; and incidents opened and closed.
6. **Empty state:** no provider: "Attach a provider" (Settings) and "Run a workspace locally" (workspaces with a profile); no deployable workspace: says so, with how detection works.
7. **Phone:** tiles in two columns, the table becomes cards (workspace · environment, status, URL, actions in a ⋯ menu).

### 9.2 An environment's page (`#/deploy/<workspace>/<env>`)
1. **Header:** workspace › environment, status, URL (open, copy), provider · region, actions: Deploy, Roll back (menu of releases), Restart, Stop/Start, ⋯ (Destroy, typed).
2. **Now:** the live release (commit, message, author, built when, image digest short), deployed when and by whom, how long up.
3. **Uptime:** 90 bars (one a day) coloured by uptime, 24 h / 7 d / 30 d numbers, response time chart (p50, p95) for 24 h or 7 d, incidents marked.
4. **Checks:** the last 20 (time, status, ms), the health path and thresholds (edit).
5. **Deployments:** history (status, kind, commit, by, duration, when), each opening its steps and stored log.
6. **Logs:** live tail (pause, follow, level filter, search, wrap, download); stored lines of the last 1000 when not live.
7. **Settings tab:** provider settings, domain, variables (masked), health, auto-deploy, protection.
8. **Incidents:** open and past, with downtime and the first error.

### 9.3 A workspace's Deploy page (`#/workspaces/<id>/deploy`)
1. **Run profile strip:** kind and how it runs ("Next.js · npm · port 3000 · health /api/health"), Edit; when not confirmed: the draft with Looks right.
2. **Environments as cards in a row** (Local, Staging, Production, + Add): status, URL, release (commit), deployed when, uptime 7 d, buttons (Local: Start/Stop/Open/Logs; remote: Deploy/Logs/⋯). Between cards, "Promote →" when the right one runs an older release than the left one.
3. **Recent deployments** of this workspace (as in 9.1 §5, filtered).
4. **Not deployable:** says why (4.1 §8) and what would make it deployable.

### 9.4 Settings › Deployment providers
- Under the title: "Agents can see that a key is set and whether it works, never what it is", and the sandbox warning when sessions aren't sandboxed (11.3 L5 §4).
- Provider cards (installed provider packages): Connect, or the connections under it (label, account or host, region, held by and expiry, check status, used by n environments, Check again, Edit, Remove). Not installed providers listed with Install.
- The Connect form: how the key is held first (11.3 L3), then the fields and the narrowest permissions.

### 9.5 Workspace settings › Deploy
- Run profile form; environments (each: settings, variables, health, auto-deploy, protection); who may deploy (the user; agents may only propose).

### 9.6 What can't be watched
- Checks run while the daemon runs. On a laptop that sleeps, gaps show as "Not watched" and are left out of uptime. **(to decide)** An optional outside watcher (a tiny cloud function per account) in a later phase.

## 10. Agents and the deploy module
- Agents see environments and statuses (`deploy.status`), redacted logs (`deploy.logs`), may start and stop Local, and may propose a deploy with a reason. They never see variable values or credentials, and can't reach them by other routes (11).
- The PM's context gains one line per environment: name, status, release, open incident.
- On an incident, the PM is woken to investigate (logs, the last deploy's diff) and report in the chat; it may propose a rollback (a card), never do it.
- Commands that deploy by other means (8.3, guard rules) always ask, auto mode or not.

## 11. Keys and the models: values always out of reach

Users must be able to attach a cloud account without trusting a model with it. This section is the design for that; 12 is its checklist.

### 11.1 The rule
A model may know that a key exists: its name, what it allows, when it was checked, when it expires. **Never its value.** A value moves only from the user's keyboard (or their password manager) to the daemon, then to the provider's API, through code that no agent can call and no package can read.

### 11.2 The threat, plainly
- Anything in a model's context goes to the model's provider, and a prompt injection (a README, an issue, a web page) can steer what the model does with it.
- Natively, agents run as the user, so a script an agent writes can read anything the user's account can. The command guard reads the command's text; "write a script, then run it" passes it (`docs/agent-safety-plan.md`). The guard is a speed bump, not a wall.

Where a value could reach an agent today (checked in the code on 18 Nov 2026):
| Path | Today | Closed by |
|---|---|---|
| The secrets key in the Keychain (`Drydock` / `secrets-key`, `host/src/secrets.ts`) | Made with `security`, so any program the user runs reads it without a prompt. The guard refuses `security` by name | Natively: the sandbox (there is no signed app to limit the item to, L5 §3). In Docker: a Docker secret only the daemon's container has |
| `~/.drydock/token` and `session.key` | Mode 600, but agents are the same user. The guard refuses reads of `~/.drydock` by path | L4: the token alone can't do a remote action; L5: the sandbox denies the folder |
| `secrets.get` for packages | A package with `capabilities.secrets` gets raw values in its own code | L2: provider packages use keys through the daemon and never read them |
| The agent's environment | `DRYDOCK_TOKEN` is already removed (`host/src/agents.ts`); `SSH_AUTH_SOCK` is passed through, so an agent could ssh to a deploy server with the user's keys | L5: removed from agent sessions |
| Provider CLIs signed in on the Mac (`~/.aws`, `~/.config/doctl`, `~/.config/gcloud`) | An agent can use them directly | The guard asks (8.3); L5: the sandbox denies those folders. Drydock never uses them |
| A Local app's environment | Its variables are in the process environment (`ps eww`) | Local gets its own dev values, never remote ones (L5) |
| Logs, errors, chat, tool output | Redaction is planned (1.3 §3) | L1 |
| The user pasting a key into a chat | Sent to the agent as written | L1: a check before sending |

### 11.3 Five layers (each one holds if the one above fails)

**L1. In only through the screen; out never.**
1. Connection forms and `deploy.setVariable` take a user session only. Agents and packages are refused at the RPC level.
2. Deploy secrets are **write-only**. No RPC returns a `deploy:` value to anyone, the shell included. The shell shows "set · updated 3 days ago" with Replace and Remove.
3. Agent tools return names and states only: "MAPS_API_KEY: missing", "DigitalOcean: token works, expires 12 Feb".
4. Redaction covers every value of the environment and its connection, in four more forms besides as typed: base64, base64url, URL-encoded and hex. It runs before anything is written or shown: deploy logs, the live log stream, error messages (provider APIs sometimes echo a request), incidents, chat posts, `workspace.status` items and the index. A value shorter than 8 characters is stored with a warning that it can't be redacted reliably.
5. **Pasted keys.** Before a message the user typed is sent to an agent, Drydock checks it for known stored values and for key shapes: `AKIA…`, `dop_v1_…`, `ghp_…`, `sk-…`, `-----BEGIN … PRIVATE KEY-----`, a service-account JSON. A match asks: "This looks like a key. Put it in Settings instead, or send it anyway?"

**L2. Use a key without reading it (the daemon is the broker).**
1. Provider packages don't list `deploy:` secrets in `capabilities.secrets`. They call `ctx.host.request(connection, { method, url, headers, body })`, and the daemon adds the auth: a bearer token for DigitalOcean, SigV4 signing for AWS, and for Google, an access token the daemon mints from the service account key. The package sees the response, never the key. (A core addition, 8.1.)
2. The daemon only adds the auth when the URL is on the connection's provider domains (`api.digitalocean.com`, `*.amazonaws.com`, `*.googleapis.com`). A package can't aim a key at another host.
3. **Registry logins** use the provider's short-lived registry token, written to a throwaway `DOCKER_CONFIG` in the build worktree and deleted with it. The user's `~/.docker/config.json` is never used or changed.
4. **SSH:** the daemon holds the connection and the package sends commands through `ctx.host.ssh(connection, command, stdin)`. File contents (the env file) go through stdin, never argv.
5. **App variables** go from the daemon into the provider's own secret store: DigitalOcean `SECRET` env vars, AWS Secrets Manager (the default; 5.5 changes accordingly), Google Secret Manager. On SSH, they go into an env file with mode 600, written through stdin. They never go into the image, the repo, `drydock.deploy.yaml` (names only) or a compose file.

**L3. Prefer credentials that aren't stored keys, and offer them first.**
| Provider | Offered first (nothing long-lived stored) | Fallback (stored encrypted, with a warning) |
|---|---|---|
| SSH | The user's ssh-agent, including 1Password's, which asks with Touch ID per use | A pasted private key |
| AWS | IAM Identity Center sign-in in the browser (device flow): Drydock holds role credentials that last an hour and renews them while the sign-in lasts | An access key of a narrow IAM user (5.5) |
| DigitalOcean | A scoped token with an expiry (DigitalOcean offers 30 to 90 days, or none) | The same token with no expiry, flagged amber |
| Google Cloud | **(to decide)** Google has no simple short-lived option for a program on the user's machine. Assumed: a service account key with an expiry policy, plus a reminder | The key without an expiry |
| Any of them | A password-manager reference: Bitwarden, Bitwarden Secrets Manager or 1Password (11.6). Only the reference is stored; the value is read when used, used, then dropped | — |

- Each connection says how it is held: "ssh-agent", "Bitwarden, unlocked until 14:35", "Bitwarden Secrets Manager", "1Password", "AWS sign-in, renews hourly", or "Stored key, expires 12 Feb" (amber when it never expires).
- An expiring key gets a reminder 7 days before. Once it has expired, the check fails and deploys stop with "Replace the token".
- Agents can't run `bw`, `bws`, `op` or `security`: the guard refuses them, and L5 denies their data folders and sockets.

**L4. Remote actions need the user, provably.**
1. Agents already run with a scoped token, and deploy tools refuse them for anything but Local (8.3).
2. The user's token on disk is the side door. So on protected environments, these actions also need a **presence check**: a fresh passkey assertion in the browser (WebAuthn: Touch ID on a Mac, Windows Hello, Face ID on a phone, or a security key, or a passkey in Bitwarden or 1Password), at most 5 minutes old, verified by the daemon. A script holding the token can't produce one. The actions: deploy, rollback, stop, destroy, adding or changing a connection, replacing a variable.
3. The passkey is registered once in Settings, per origin the shell is opened from. Browsers allow passkeys only on `localhost` or HTTPS, so: the native install and Docker on `localhost:7800` work as they are; the shell opened from another device needs HTTPS (e.g. Tailscale Serve, or Caddy in front of the container). Without a passkey, protected actions ask for the typed name (6.2), and the page says a passkey would be stronger and why it can't be used here.

**L5. The OS is the wall.**
1. **The per-session sandbox** (agent-safety plan, Phase B) comes before any remote provider. Agent sessions are denied `~/.drydock`, `~/.ssh`, `~/.aws`, `~/.config/gcloud`, `~/.config/doctl`, `~/.config/op`, Bitwarden CLI's data (`~/Library/Application Support/Bitwarden CLI`, `~/.config/Bitwarden CLI`), `~/.docker` and `~/Library/Keychains`, and the ssh-agent and 1Password sockets. The OS refuses however the command is phrased. In Docker (Phase E), these simply aren't in the agent's container.
2. `SSH_AUTH_SOCK` and the password managers' variables (`BW_SESSION`, `BWS_ACCESS_TOKEN`, `OP_SERVICE_ACCOUNT_TOKEN`, `OP_SESSION_*`) are removed from agent sessions' environment. **(to verify in D4b)** that no agent workflow depends on SSH: Drydock's git module does fetches and pushes, not agents.
3. **The secrets key.** Drydock ships two ways, Docker or `npm install`, with no desktop app. So there is no signed app to limit the Keychain item to: trusting `node` would trust every node script.
   - **Docker** (the stronger setup): the key is a Docker secret (`DRYDOCK_SECRETS_KEY_FILE`, agent-safety C2) mounted only into the daemon's container. Agents run in workspace containers (Phase E) that have neither the key, the secrets file nor the token.
   - **npm install:** the key stays in the Keychain, where any program the user runs can read it. The sandbox is the wall, and Settings says so: "Agents run as you on this machine. Drydock sandboxes them; Docker separates them fully."
4. **When a session can't be sandboxed** (it shows "not sandboxed", agent-safety B5), the Deployment providers page and the deploy dialog say so: "Agents on this machine aren't sandboxed: they can reach what you can." **(to decide)** Whether to also refuse protected deploys then. Assumed: a warning only.
5. **Local gets its own values.** Its variables are separate secrets (`deploy:<ws>:local:<VAR>`), and the dialog won't copy a remote environment's values into Local. The Local card says agents in the workspace can see the running app's values.

### 11.4 What this doesn't cover (said in the docs, not hidden)
- **The app's own code.** Code an agent wrote can read its variables at runtime once deployed. Review covers that: the change review before landing, and the deploy review's list of commits (6.2).
- **A compromised machine or user account** is outside Drydock's reach.
- **What the user sends.** Despite L1 §5, a user can still send a key on purpose.

### 11.5 Where it shows (mockup: Providers)
- Each connection has a "held by" line and its expiry. The Connect form offers the safer options first, the stored key last.
- One line under the page title: "Agents can see that a key is set and whether it works, never what it is."
- The variables in the deploy dialog and on an environment's Settings tab are write-only: set, updated when, Replace.

### 11.6 Password managers (all three from the start)
A "Where keys come from" card at the top of Settings › Deployment providers. A manager connected there can be picked as the source of a connection's key or an environment's variable.

| Manager | Best for | How the daemon reads it | What Drydock holds | Reference |
|---|---|---|---|---|
| **Bitwarden** (personal or organisation vault; bitwarden.com, EU or self-hosted) | A person's own keys | The `bw` CLI: `bw get item <id>`, then the field | Nothing on disk. The user signs in once in a terminal (`bw login`, or `docker compose exec drydock bw login`), so Drydock never sees the sign-in. Unlocking is done from Settings (below). The session key lives in the daemon's memory only | `bw://<item id>/<field>` (password, a custom field's name, or notes) |
| **Bitwarden Secrets Manager** | Keys for machines: the recommended source for deploys | Its CLI `bws secret get <id>` (or its API), from the daemon | One machine-account access token, stored encrypted and write-only. The form says to scope it to one project, read-only, with an expiry: one key to guard instead of many, and it can only read that project | `bws://<secret id>` |
| **1Password** | Either | npm install: `op read` through the 1Password app's CLI integration (Touch ID per read). Docker: a service account token, since there is no app in a container | npm install: nothing. Docker: the service account token (one vault, read-only), stored encrypted and write-only | `op://<vault>/<item>/<field>` |

- **Unlocking Bitwarden.** The `bw` CLI can't unlock with Touch ID, so there are two ways:
  - the unlock form in Settings: the master password goes to `bw unlock --passwordenv` in that one child process's environment, and is never stored or logged;
  - or the user runs `bw unlock --raw` in their own terminal and pastes the session key.

  The form says plainly that this is the only place Drydock takes the master password. It locks after 15 idle minutes (a setting) and when the daemon stops. While it is locked, a deploy that needs it stops at "Unlock Bitwarden to deploy", and auto-deploys wait in Needs attention.
- **Values** read from a manager are held in memory for the step that uses them, then dropped. They are never cached on disk. Redaction (L1 §4) covers them like any other value.
- **Checking a source:** each reference is read without showing its value, and reported as found, missing or no access, with the item's name.
- **The CLIs:** for npm install, found on PATH, like the agent CLIs (Settings › Providers and secrets). The Docker image includes `bw`, `bws` and `op`.
- **Testing:** fake `bw`, `bws` and `op` executables in test fixtures return a canary value, for the automated suite. A manual check uses the user's Bitwarden and a Bitwarden Secrets Manager machine account (both on Bitwarden's free plans); the user signs in and unlocks themselves.

## 12. Security and privacy (checklist, each verified in a test)
- [ ] No credential or variable value in: logs, transcripts, prompts, posts, URLs, the index, error messages (a canary secret in tests is searched for everywhere after a full deploy).
- [ ] Secrets readable only by the provider package named in `capabilities.secrets`; agents' tokens can't read them.
- [ ] SSH host keys pinned; a changed key stops and warns.
- [ ] Remote actions refuse an agent caller (tool level), and need a user session (RPC level).
- [ ] Production needs typed confirmation; Destroy needs typed confirmation everywhere.
- [ ] Build worktrees contain only the commit; `.env*` files that git ignores are never in an image (checked by listing the build context).
- [ ] Provider network access only to its declared domains.
- [ ] A deploy can't target another workspace's environment (ids checked against the workspace).
- [ ] No RPC returns a `deploy:` value to any principal (every method is called as the user, an agent and a package, and the canary is searched for in the responses).
- [ ] Provider packages never receive a value: the fake provider fails the test if a value shows up in its inputs. The daemon refuses to add auth for a URL outside the connection's domains.
- [ ] An agent session (the fake agent) tries each route in 11.2 and gets nothing: reading the token, `security find-generic-password`, a script that reads the token and then calls `secrets.get`, `bw get`, `bws secret get`, `op read`, `ssh` with the user's agent (no `SSH_AUTH_SOCK`), `ps eww` on a Local app (only dev values). Sandboxed, the OS refuses; unsandboxed, the guard refuses and the warning shows.
- [ ] Protected actions with the user token but no fresh passkey assertion are refused.
- [ ] A pasted key shape in a chat message asks before it is sent.
- [ ] Registry logins leave nothing in `~/.docker`.

## 13. Phases (each built, verified, committed before the next)

### D0. Decisions with the user
- [x] Built on the assumptions, which stand until the user says otherwise: the Deploy place shows for every workspace with a folder (the page says when a project isn't deployable); AWS is App Runner; no outside watcher and no notifications outside Drydock yet; Docker builds images for remote providers; the providers in the order Local, SSH, DigitalOcean, Google Cloud, AWS; Google Cloud with a service account key and an expiry policy; a warning, not a refusal, while agents aren't sandboxed. Password managers: Bitwarden, Bitwarden Secrets Manager and 1Password from the start (the user tests with Bitwarden). No desktop app: Docker or npm install.

### D1. Core additions (8.1)
- [x] `processes` capability with the guard on every command; streamed output; cancel. (`host/src/processes.ts`: argv with no shell, a minimal environment, the workspace's folder only; what the guard would ask about runs only in a tool call the user made; reads of where keys live never run.)
- [x] Long tool calls with progress and cancel through the ext-host. (`timeout_s` on a tool, `ctx.progress` → `tool.progress`, `tools.cancel` → `ctx.signal`, a call's processes stop with it unless kept.)
- [x] The preview proxy `<workspace>.localhost:7800` with websockets. (`host/src/previews.ts`; checked with a real Vite dev server: the page, its client and the HMR socket, which reloads on an edit.)
- Verify: a test package runs `node -e` in a workspace with progress; a refused command (guard) never runs; a dev server on a free port answers at its `.localhost` address and hot-reloads.

### D2. The `deploy` package: profiles
- [x] Detection (4.1) with a fixture folder per kind (container, compose, node/Next, node/Vite static, python/FastAPI, go, static, Flutter mobile, Flutter web). (`packages/deploy/src/detect.ts`, `test/deploy-detect.test.ts`.)
- [x] The run profile record, confirm form, `drydock.deploy.yaml` read and written. (Records in the workspace's folder; agents read them and can't change them. A package has no npm dependencies, so `src/yaml.ts` reads and writes the YAML.)
- [x] The workspace's Deploy place (shown per 4.2) with the profile strip. (Always shown for a workspace with a folder, as "Deploy"; the page says when the project isn't deployable and why. A new `place: main` puts it after Code.)
- Verify: each fixture gives the expected profile and source lines; Pikachat says "a mobile app".

### D3. Local (`deploy-local`)
- [x] Start, stop, restart, status, logs, health for node, python, compose, container profiles; free port; preview address; variables from the store. (`packages/deploy-local`; static sites are served by its own small server. Variables are write-only secrets in deploy's space, given to the process as `{{secret:…}}` and shown as •••• in its output.)
- [x] The Local card on the Deploy page. (Overview's Ship step is left as it is: the Deploy place and the Deployment centre show Local instead.)
- Verify: a Next.js fixture runs at `<ws>.localhost:7800`, shows its logs, its check goes Live, Stop stops it, a crash shows Failed with the log line.

### D4. The deploy engine and the centre (with a fake provider)
- [x] Records (8.2), the state machine (6.3), queues, timeouts, interruption, redaction. (`packages/deploy/src/engine.ts`. A deployment's log is kept in its record, its last 1500 lines: records have no body. Interrupted deploys are found by asking whether their call still runs, `tools.running`.)
- [x] The deploy dialog (6.2), environments (6.1), variables (masked), rollback (6.4). (`ui/dialog.js`, shared by the pages. Variables are write-only: set or replaced, never shown again.)
- [x] The Deployment centre (9.1), the environment page (9.2), the sidebar entry (beside Home, `place: top`). Checked in a browser against a throwaway daemon.
- [x] A fake provider package in `test-packages/` that succeeds, fails at a chosen step, or hangs. (`test-packages/deploy-fake`.)
- Verify: deploy, fail at release (previous stays live), cancel during build, rollback, a daemon restart mid-deploy, a canary secret never appears anywhere.

### D4b. Keys out of reach (11); the gate for D5
- [x] `ctx.host.request` with domain checks (`host/src/net.ts`: `{{secret:…}}` in headers and body, AWS SigV4 signing checked against AWS's own example, Google tokens minted from a service account key in the daemon; never in a URL; https only, http to this machine). `ctx.host.ssh` comes with D5.
- [x] Write-only deploy secrets; redaction in all forms (11.3 L1 §4); the pasted-key check (`shell/src/lib/keys.ts`, in the chat composer). Known stored values aren't checked in messages: the shell never has them.
- [x] Agent sessions without `SSH_AUTH_SOCK` and password-manager variables (`dropKeys` in `host/src/agents.ts`); nothing depends on them: Drydock's git does fetches and pushes, agents commit locally.
- [x] Passkeys: `host/src/presence.ts` checks WebAuthn answers itself (P-256 and RSA, user verification required, counters); the shell asks for them for packages' views; a protected action with a passkey set up needs one, else the name typed. On the Deployment providers page. Passkeys need localhost or https: the page says so.
- [ ] The per-session sandbox (agent-safety plan, Phase B): not built. The "not sandboxed" warning shows on the Deployment providers page; the guard refuses the keychain and asks before reading Drydock's token (`test/guard.test.ts`).
- [x] In Docker, the secrets key from a Docker secret (`DRYDOCK_SECRETS_KEY_FILE`). Workspace containers (agent-safety Phase E) are not built. Natively, the Settings note.
- [x] Password managers (11.6): `host/src/passwords.ts`: Bitwarden, Bitwarden Secrets Manager and 1Password references (`ref:bw://…` stored instead of a value), unlock and lock, tested with pretend CLIs. The Docker image doesn't exist yet to add the CLIs to.
- Verify: the checklist items 12 adds for 11 pass; the Providers page shows "held by" and the warning.

### D5. SSH (`deploy-ssh`)
- [x] ssh-agent first, a pasted key (or a password-manager reference) as the fallback; connection form, host key pinning, check, setup script (shown to run yourself), image build and transfer, Caddy routing, zero-downtime switch with Caddy (a brief gap without it, said in the plan), logs, status. (`packages/deploy-ssh`. Commands on the server go through Drydock's own ssh, `processes.start` with `remote`: the host key pinned in a file of its own, the key the user's ssh-agent or a secret written for that one command, always from something the user started. Fetched logs show every variable of the environment as ••••.)
- Verify: against a throwaway server (a Linux container with sshd and Docker in tests): deploy, redeploy, rollback, a changed host key stops it. (Docker isn't running on this machine, so `test/deploy-ssh.test.ts` uses a pretend ssh, ssh-keyscan and docker, `test/fixtures/server`; a check against a real server is on the user's list.)

### D6. Watching
- [x] Checks, incidents, uptime, response time, notifications (7), not watched gaps, the charts. (`packages/deploy/src/watch.ts`, run by the daemon every 15 s through a new manifest `schedule`, shown when the package is approved. Checks are kept as one record per environment per day. An incident posts in the workspace's chat and wakes the PM to look, never to deploy; open incidents and failed deploys show on Needs you. Not built: a dot on Deployments in the sidebar, and a `deploy.check` event for every check (it would fill the event queue).)
- Verify: a fixture server made to return 503 opens an incident after two checks and closes it after two passes; downtime correct; chat card and Needs you appear.

### D7. Logs
- [x] Live tail, stored deployment logs, search, filter, download, redaction. (The environment page polls `deploy.logs` every 2 s, with pause, search, errors only and download; each deployment's log is in its record; every variable of the environment shows as ••••. The last 1000 lines of each remote environment are kept, at most every 30 s, and shown, saying so, when the server can't be reached.)

### D8. DigitalOcean, D9. Google Cloud, D10. AWS
- [x] Each: connection form with the ways to hold the key (a password-manager reference first, then stored; DigitalOcean's form asks for an expiry, Google's shows the expiry policy) and the narrowest permissions shown, all requests through `ctx.host.request`, variables into the provider's secret store (DigitalOcean SECRET values, Secret Manager, Secrets Manager), check, plan with cost, build and push (each registry's own short-lived login, kept by Drydock), release, status, logs, rollback, destroy. (`packages/deploy-digitalocean`, `deploy-gcp`, `deploy-aws`; `test/deploy-cloud.test.ts` against pretend APIs.) Not built: AWS's IAM Identity Center sign-in (access keys only for now), and an `options` tool (regions and sizes are fixed lists in the forms).
- Verify: each against a real account the user provides, on its cheapest size, in a throwaway project/app, destroyed after; the user enters the credentials.

### D11. Triggers and agents
- [x] Auto-deploy on landing, promote, agent proposals (`deploy.propose` cards), PM context lines, the guard's new rules, wake on incident. (Auto-deploy: the scheduled check sees the target branch move and deploys under a standing approval, `host/src/standing.ts`, which the user's switch records and turning it off removes; nobody else can act under it. Proposals: a line in the chat, Needs you, Review or Not now in the centre; agents never deploy to a server. The PM gets a line per environment through `agent.run.before`. The guard asks for doctl, aws, gcloud, kubectl, helm, terraform, pulumi, fly, vercel, netlify, heroku and railway deploys, and any command run over ssh.)

### D12. Hardening
- [x] The security checklist (12) as tests (`test/deploy.test.ts`, `deploy-keys`, `deploy-ssh`, `deploy-cloud`, `guard`; the agent-session routes through the guard, not a sandbox); phone layouts (the centre's environments as cards under 640 px, checked at 390 px); empty and error states (no profile, not deployable, no provider, nothing deployed, a server that doesn't answer, a provider's error in words); docs in `docs/base-system.md` (what a package reaches: processes, previews, files, requests, secret spaces, schedules, standing approvals, places) and the package guide.

## 14. Testing approach
- Unit: detection per fixture, the state machine, redaction, uptime maths, the guard's new rules.
- Integration (through the daemon's socket, as every gate test): the fake provider for every deploy path; a local sshd+Docker container for SSH (skipped when Docker is missing, said in the output).
- Real providers: a manual checklist per provider (D8-D10), with the user's credentials entered by the user, resources destroyed after; never in the automated suite.

## 15. Blunders to avoid (read before each phase)
1. Deploying a folder instead of a commit (1.3 §1).
2. A secret in a log, an image layer, a URL or a prompt (11, 12).
3. Marking a deploy live before its health check passes (1.3 §6).
4. Two deploys racing on one environment (1.3 §5).
5. A daemon restart losing what is live (6.3: ask the provider).
6. Trusting a changed SSH host key.
7. Building for the wrong CPU architecture (5.7).
8. Counting "not watched" as up (7.2).
9. Deleting the registry images a rollback needs (6.4).
10. An agent reaching production by a side door: tools refuse agent callers; the guard asks for provider CLIs (8.3).
11. Hiding cost: the plan step shows it before the first deploy of a size (5.4-5.6).
12. A mobile project shown as deployable (4.1 §8).
13. A key a script could reach: an agent able to read the token, the Keychain item, the user's ssh-agent or a provider CLI's sign-in, or a package holding a raw value. "The guard blocks it" is not an answer; the sandbox and the broker are (11).
