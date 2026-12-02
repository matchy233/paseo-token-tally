# Token Tally (`paseo-token-tally`)

A [Paseo](https://paseo.sh) plugin for tracking token usage, estimated API-equivalent cost, and plan limits across 8 coding agents from local transcripts.

![Token Tally overview (dark)](assets/overview-dark.png)

## Features

- **8 agent providers in one view**: Claude Code, Codex, Antigravity, OpenCode, Pi, Grok, Muse (from local transcripts), plus Cursor (from Cursor's dashboard API via your local Cursor login).
- **Cost, Tokens, and Limits views**: Multi-provider trend charts, cache hit rate and cache savings, cost/token breakdown by type (input, cache read, cache write, output), and provider/project/model filters.
- **Paginated Breakdown & drill-down dialogs**: Browse by **Model**, **Project**, or **Hour / Day** (`10 / 20 / 50 / All` rows per page). Click any model or project row to inspect its trend chart, token/cost split, and per-model breakdown.
- **Worktree-aware project attribution**: Resolves Git remotes and merges worktrees (including WSL `/mnt/<drive>` paths on Windows) under a single project.
- **Custom model pricing & aliases**: Priced against the public LiteLLM rate table by default, with per-model overrides and model aliases applied retroactively.
- **Incremental cache & configurable retention**: Byte-offset scan cache under `$PASEO_HOME/plugin-data/token-tally` with configurable history retention (default 90 days, or unlimited).
- **Plan limits & reset credits**: Shows quota windows from Paseo usage sources alongside Claude and Codex reset-credit redemption.
- **Zero runtime dependencies**: Runs natively on the Paseo daemon (`requirements.paseo >= 0.17.0`) with no external CLI or build step required.

<details>
<summary>More screenshots</summary>

![Token Tally overview (light)](assets/overview-light.png)

![Project breakdown dialog](assets/project-dialog-dark.png)

</details>

## Installation

Enable plugins in Paseo (`Settings > Plugins`), then install from the Paseo plugin registry or directly from GitHub:

```bash
# From the Paseo plugin registry (once listed)
paseo plugin add matchy233/token-tally

# Or directly from GitHub
paseo plugin add github:matchy233/paseo-token-tally
```

Open **Usage** from the sidebar footer or press `Cmd/Ctrl+K` and run **Open usage**.

## Privacy & data access

See [OVERVIEW.md](OVERVIEW.md) ([中文说明](OVERVIEW.zh-CN.md)) for the full list of local transcript paths read, cache storage locations, and optional network requests (LiteLLM pricing table, Cursor dashboard API, and Claude/Codex reset credits). No prompt contents or telemetry are uploaded.

## Development

```bash
npm ci
npm run typecheck
npm test
```

Run the Playwright end-to-end suite against an isolated Paseo daemon (does not touch your live daemon or transcripts):

```bash
npx playwright install chromium
npm run test:e2e
```

To test locally on a Paseo daemon:

```bash
paseo plugin install /absolute/path/to/paseo-token-tally
paseo plugin reload token-tally
```

## License & notices

MIT — see [LICENSE](LICENSE) and [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).
