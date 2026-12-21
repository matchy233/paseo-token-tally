# Development Workflow

## Prerequisites

- **Node.js 24** (pinned in `.node-version`). Built-in `node:sqlite` is used lazily for quota history storage.
- **npm** (lockfile is `package-lock.json`).
- **Paseo `>=0.22.0`** (for local daemon plugin testing; the E2E suite uses the pinned `@getpaseo/cli` devDependency automatically).

```bash
npm ci
```

## Scripts

| Command | What it runs |
| --- | --- |
| `npm run typecheck` | Typechecks all five TypeScript projects (`tsconfig.json`, `tsconfig.server.json`, `tsconfig.lib.json --noEmit`, `tsconfig.ui.json --noEmit`, `tsconfig.e2e.json`). |
| `npm run build:lib` | Compiles the four published ESM package subpaths (`./contracts`, `./core`, `./quota`, `./ui`) into `dist/` (`tsconfig.lib.json` + `tsconfig.ui.json`). Runs automatically on `prepare`. |
| `npm test` | Runs all Vitest unit, component, and boundary tests (`vitest run`). |
| `npm run test:e2e` | Runs the Playwright end-to-end suite against an isolated Paseo daemon (`playwright test`). |

## TypeScript project split

Every tsconfig extends `tsconfig.base.json` (`target: "ES2022"`, `module: "NodeNext"`, `moduleResolution: "NodeNext"`, `strict: true`, `jsx: "react-jsx"`):

| Config | Scope | Output |
| --- | --- | --- |
| `tsconfig.json` | Client plugin entry (`index.client.tsx`, `client/**`, `shared/**`) | `--noEmit` check |
| `tsconfig.server.json` | Server plugin entry (`index.server.ts`, `server/**`, `shared/**`) | `--noEmit` check |
| `tsconfig.lib.json` | Standalone Node subpaths (`lib/{contracts,core,quota}.ts` + imported `server/` and `shared/`) | Emits JS + `.d.ts` into `dist/` |
| `tsconfig.ui.json` | Standalone UI subpath (`client/publicUi.ts` + reachable `client/` and `shared/`) | Emits JS + `.d.ts` into `dist/` |
| `tsconfig.e2e.json` | Playwright config and `e2e/**/*.ts` | `--noEmit` check |

Because `moduleResolution` is `NodeNext`, relative imports in `.ts` and `.tsx` files must include explicit `.js` extensions.

## Local Paseo daemon workflow

Install the working tree directly as a local directory plugin (no build step is required for Paseo to load `index.server.ts` and `index.client.tsx`, because Paseo bundles trusted plugin entrypoints itself):

```bash
paseo plugin install /path/to/paseo-token-tally
```

After editing server or client code, reload the plugin in the running daemon:

```bash
paseo plugin reload token-tally
```

Check plugin status and inspect daemon logs:

```bash
paseo plugin ls
```

Daemon logs are written under `$PASEO_HOME/daemon.log` (default `~/.paseo/daemon.log`).

## Package publishing surface

`package.json` ships both the Paseo plugin source files and the prebuilt `dist/` library subpaths:

- **Included (`files`)**: `paseo-plugin.json`, `OVERVIEW.md`, `OVERVIEW.*.md`, `index.client.tsx`, `index.server.ts`, `assets/`, `client/`, `server/`, `shared/`, `dist/`, `THIRD_PARTY_NOTICES.md`.
- **Excluded**: all `*.test.ts`, `*.test.tsx`, `*.fixtures.ts`, and `client/fixture.ts`.
- **Runtime dependencies**: only `zod` (`^4.0.0`). `@getpaseo/plugin`, `react`, and `react-native` are optional `peerDependencies`.
- **Paseo SDK floor**: `paseo-plugin.json` (`requirements.paseo`) and `package.json` (`peerDependencies["@getpaseo/plugin"]`) must stay in sync (`>=0.22.0`). Avoid relying on undocumented or fork-only Paseo daemon APIs when an official `@getpaseo/plugin` API exists.

## Debugging caches and quota storage

| Symptom | Where to look |
| --- | --- |
| Missing or stale usage totals | Inspect `$PASEO_HOME/plugin-data/token-tally/scan-cache-v5.json` and `antigravity-cache-v2.json`. Removing a cache file triggers a clean rescan on the next `usage.summary` call. |
| Model shows **Unpriced** | Check `$PASEO_HOME/plugin-data/token-tally/litellm-rates.json`, `server/usage/modelAliases.ts`, or configure an override in **Custom model prices**. |
| Empty **Limits** history charts | Verify `limits.quotaHistoryEnabled` is on and inspect `$PASEO_HOME/token-tally/quota-history.sqlite`. Check `$PASEO_HOME/daemon.log` for SQLite availability warnings (`node:sqlite`). |
| Extra Antigravity profile missing | Confirm the profile has `antigravity-cli/settings.json` and `antigravity-cli/antigravity-oauth-token` with `auth_method: "consumer"`, and test `agy --gemini_dir=<dir> usage --json` manually. |
| Extra Claude profile missing on macOS | On macOS, `~/.claude` stores credentials in Keychain and is intentionally skipped; extra homes require a `.credentials.json` file. |
