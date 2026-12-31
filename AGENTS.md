# AGENTS.md

Token Tally (`paseo-token-tally`) is a trusted Paseo plugin (`id: "token-tally"`, requires Paseo `>=0.23.0`) and reusable ESM library (`./contracts`, `./core`, `./quota`, `./ui`) that tracks token usage, API-equivalent cost, tool/skill/MCP/subagent activity, and plan limits across 11 coding agent providers.

## Documentation

Read the relevant doc before making changes in that area:

| Doc | Scope |
| --- | --- |
| [docs/architecture.md](docs/architecture.md) | System topology, plugin contributions, RPC surface, multi-host fan-out, and exported package subpaths. |
| [docs/providers.md](docs/providers.md) | Usage and activity sources for all 11 providers, model aliases, project attribution, and limits/reset-credit sources. |
| [docs/data-model.md](docs/data-model.md) | On-disk caches (`scan-cache-v5.json`, `antigravity-cache-v2.json`, `litellm-rates.json`), SQLite `quota-history.sqlite` schema, and settings namespaces. |
| [docs/design.md](docs/design.md) | UI views, responsive breakpoints, design tokens, keyboard shortcuts, redaction, and the `UsageBackendContext` / `./ui` boundary. |
| [docs/development.md](docs/development.md) | Prerequisites, npm scripts, TypeScript config split, local daemon install/reload, and debugging caches. |
| [docs/testing.md](docs/testing.md) | Vitest unit/component/boundary suites and Playwright isolated daemon E2E harness. |
| [OVERVIEW.md](OVERVIEW.md) | End-user capability, data-access, and network disclosure (also in [OVERVIEW.zh-CN.md](OVERVIEW.zh-CN.md)). |

## Writing docs

- One subject per doc under `docs/`. Link to other docs instead of duplicating sections.
- Keep docs concise and focused on architecture, contracts, invariants, gotchas, and verification — do not narrate line-by-line code obvious from reading the file.
- Update the affected doc in the same change when modifying RPCs, settings schemas, cache versions, SQLite tables, provider discovery, or exported subpaths.

## Doc voice

- Plain, concrete technical prose; state the rule, then the reason when non-obvious.
- Skip filler openings ("It's worth noting that", "In order to"), contrast clichés ("It's not X, it's Y"), and buzzwords.
- Use generic placeholders (`$PASEO_HOME`, `~/.claude`, `/path/to/paseo-token-tally`, `user@example.com`); never include local paths, usernames, personal emails, hostnames, or secrets.

## Quick start

```bash
npm ci
npm run typecheck
npm test
npm run build:lib
npm run test:e2e
```

Develop against a local Paseo daemon:

```bash
paseo plugin install /path/to/paseo-token-tally
paseo plugin reload token-tally
```

## Critical rules

- **Preserve the `./ui` boundary**: Never import runtime Paseo hooks (`usePaseo`, `useRpc`, `useHosts`, `getPaseoClient`), or a part of `@getpaseo/plugin` that the boundary test does not list, anywhere reachable from `client/publicUi.ts`. Route host access through `UsageBackendContext`; verify with `npx vitest run server/publicUiBoundary.test.ts`.
- **Keep `shared/contracts/` framework-free**: `paseo-token-tally/contracts` must have zero runtime dependency on `@getpaseo/plugin`.
- **Protect cached history**: Do not bump `SCAN_CACHE_VERSION` (`scan-cache-v5.json`) without a lossless migration, never overwrite a cache after a transient read error, and never prune records when `history` settings are unreadable or invalid.
- **Keep SDK floor aligned**: `paseo-plugin.json` (`requirements.paseo`) and `package.json` (`peerDependencies["@getpaseo/plugin"]`) must match (`>=0.23.0`). Prefer official `@getpaseo/plugin` APIs over fork-only daemon internals.
- **Explicit `.js` extensions**: All TypeScript configs use `moduleResolution: "NodeNext"`; include `.js` on relative imports.
- **Verify before finishing**: Run `npm run typecheck` and affected Vitest suites after code edits, and run `npm run build:lib` whenever changing `lib/`, `shared/`, or `client/publicUi.ts`.
