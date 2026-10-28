# Porting log

Code copied from the previous Drydock codebase (Apache-2.0, same author), file by file. Old names (`brain`, `kankan`, `BRAIN_HOME`, `KANKAN_PROJECT_ID`, `.ai-brain`) are removed on the way in.

| Old file | New file | Changes |
| --- | --- | --- |
| `src/daemon/request-gate.ts` (+ test) | `host/src/request-gate.ts` (+ test) | Dropped the "open to the network" option: v1 binds loopback only. Dev UI port is optional. |
| `src/daemon/auth.ts` (+ test) | `host/src/auth.ts` (+ test) | Route tables replaced by per-method access levels (public, granted, owner). Agent tokens generalized to scoped tokens for packages and agents, carrying a grant (collections read/write, tools, spawnAgents) and an optional time-to-live. Dropped `asAgent`: identity comes from the token, never the request body. |
