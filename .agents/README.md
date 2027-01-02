# `.agents/` Context Index

Compact, structured reference files so AI coding agents can fetch exact project context quickly without scanning the entire repository. Root [`AGENTS.md`](../AGENTS.md) holds always-on invariants and routes here.

## Task → Read Map

| Task you are doing | Read first |
|---|---|
| Unfamiliar with the repo / finding a file | [`architecture.md`](architecture.md) |
| Changing entities, IndexedDB stores, defaults, backup, or v1 migration | [`data-model.md`](data-model.md) |
| Modifying cloud sync, conflict resolution, auth, or boot lifecycle | [`flows.md`](flows.md), [`data-model.md`](data-model.md) |
| Changing budget math, pacing, rollover, carry-over, or cycle dates | [`flows.md`](flows.md) (Budget Engine section), `js/core/budget.js`, `js/core/cycle.js` |
| Editing UI screens, modals, CSS tokens, or accessibility | [`conventions.md`](conventions.md), [`architecture.md`](architecture.md) |
| Checking past decisions, known bugs, caveats, or test status | [`memory.md`](memory.md) |

## Files in This Folder

- `README.md` — this index.
- `architecture.md` — layers, module inventory with line scale, vendored libraries, Service Worker caching, CSP, deployment.
- `data-model.md` — IndexedDB stores/indexes, synced vs device-only state, exact entity schemas, `settings/main` field-level timestamps, backup/v1 migration formats.
- `flows.md` — end-to-end runtime flows (Mermaid diagrams + key invariants).
- `conventions.md` — static/runtime guardrails, legacy compatibility IDs, CSS/dark-mode/a11y conventions, PR verification checklist.
- `memory.md` — architectural decision log, known caveats/gotchas, current verified status, recent change log.

## Maintenance Rule

Keep these docs concise and strictly aligned with actual code. Update the affected file whenever you change:
- IndexedDB stores, entity fields, or sync semantics → `data-model.md`, `flows.md`
- Files/routes/SW assets → `architecture.md`
- Hard invariants or UI boundaries → `conventions.md` (and root `AGENTS.md` if always-on)
- Notable bug fixes, caveats, or architectural decisions → `memory.md`
