# Porting log

Code copied from the previous Drydock codebase (Apache-2.0, same author), file by file. Old names (`brain`, `kankan`, `BRAIN_HOME`, `KANKAN_PROJECT_ID`, `.ai-brain`) are removed on the way in.

| Old file | New file | Changes |
| --- | --- | --- |
| `src/daemon/request-gate.ts` (+ test) | `host/src/request-gate.ts` (+ test) | Dropped the "open to the network" option: v1 binds loopback only. Dev UI port is optional. |
| `src/daemon/auth.ts` (+ test) | `host/src/auth.ts` (+ test) | Route tables replaced by per-method access levels (public, granted, owner). Agent tokens generalized to scoped tokens for packages and agents, carrying a grant (collections read/write, tools, spawnAgents) and an optional time-to-live. Dropped `asAgent`: identity comes from the token, never the request body. |
| `src/brain/workspace.ts` (+ test) | `host/src/workspace.ts` (+ test) | Kept the home pointer, `isInside`/`realish` containment and idempotent setup. New layout (`notes/`, `collections/`, `boards/`, `packages/`, `.drydock/`) and `workspace.yaml`; dropped the vault/projects layout, the legacy `.ai-brain` fallback and the Claude boundary-hook settings. `BRAIN_HOME` is now `DRYDOCK_HOME`. |
| `src/core/db.ts`, `src/brain/schema.ts` | `host/src/index-db.ts` | Kept better-sqlite3 with WAL. Additive column migrations replaced by a version number: derived tables are dropped and rebuilt from the files; durable tables (outbox, deliveries) are kept. |
| `src/core/schema.sql` (`outbox`, `deliveries`) | `host/src/index-db.ts` | Outbox keyed by hook point instead of project/task; deliveries keyed by package instead of subscription. |
| `src/daemon/dispatcher.ts` (+ test) | `host/src/dispatcher.ts` (+ `hook-bus.test.ts`) | Kept the re-entrancy guard, idempotent fan-out and the pending → delivered / failed → dead state machine with capped exponential backoff. Subscriptions became packages hooked on a point; HTTP transport, signing and Slack/Signal connectors became a call into the extension host. Max attempts 6 → 5 (the plan). |
| `bin/drydock.js` | `host/src/cli.ts` + `bin/drydock.js` shim | Kept start/status/stop/restart/logs, the remembered port and the port-holder check. Added `init` and `daemon`. Dropped `open`, `update` and the hand-off to the agents' CLI. Default port 7900 → 7800 so the old app can run beside it. |
