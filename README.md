# Drydock

Local workspace software with no central hub. It starts as an empty workspace (notes, an idea board) and grows by installing packages, or by letting connected coding agents build packages for you.

A headless daemon holds all the logic; the desktop app, the browser and other clients talk to it over a JSON-RPC API.

**Status:** Phase 0 (foundation), in progress. See `docs/phase-0.md`.

## Develop

Needs Node 22 or newer.

```bash
npm install
npm test
npm run typecheck
```

## License

Apache-2.0. See `LICENSE`.
