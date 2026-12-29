# Token Tally

Token Tally 在 Paseo 中提供一个统一的 **Usage** 页面，用于查看多个 coding agent 的 token 用量、按 API 单价估算的费用以及套餐额度。插件直接读取 daemon 所在机器的本机会话记录，因此无论会话是在 Paseo 内还是在终端或 IDE 中运行，都会一并统计。

## 支持的 provider

- **本机会话记录与 agent 数据**：Claude Code、Codex、Antigravity、OpenCode、Pi、OMP（Oh My Pi）、Kilo Code、GitHub Copilot CLI、Grok 和 Muse。
- **账号看板接口**：Cursor（Cursor 不在本地保存 token 历史，插件仅在本地已登录 Cursor 时读取本机登录态并向 Cursor Dashboard API 拉取计费记录）。
- **Mistral Vibe** 在 **Limits** 和侧栏显示套餐与 API 的月度额度，不计入 token 和费用。

## 工作方式

聚焦一个 agent 标签页，在 Command Center 选择 **Open agent usage**，可以查看上下文占用、最近一次上报的 token 和会话指标。这些数字由 agent 直接提供，不会再次计入历史汇总。

**Limits** 工具栏可以刷新全部账号。也可从账号卡片或额度条的对应分段刷新单份报告。Antigravity 只在手动刷新时查询。开启额度历史后，关闭页面也会记录宿主主动推送的额度变化。

从侧边栏底部或 Command Center（**Open usage**）打开 **Usage** 后，插件会以字节偏移和修改时间缓存的方式增量扫描各 provider 的本机会话文件，将解析结果缓存在 `$PASEO_HOME/plugin-data/token-tally`，并按时间段、provider、模型和项目汇总。

项目归属会读取会话工作目录的 `.git/config` 和 `~/.ssh/config`，将同一仓库的多个 Git worktree（以及 Windows 上的 WSL `/mnt/<drive>` 路径）合并到同一个项目下。费用默认基于公开的 LiteLLM 模型价格表计算，也支持配置自定义模型单价和模型别名，并立即回溯应用到历史数据。

**Usage** 页面包含三个视图：

- **Cost** 与 **Tokens**：顶部总览指标、缓存命中率与缓存节省估算、支持 **Line / Bar** 切换的多 provider 趋势图、按类型（input、cache read、cache write、output）拆分的费用与 token 分布、按 provider / project / model 筛选，以及按容器宽度自适应的 **Breakdown** 视图：交互式 **Model / Project** 环形图与分页表格、支持自定义时间段的 **Hour** 时段柱状图（清晨/白天/晚上/深夜配色），以及标注最高与最低用量的 **Day** 星期柱状图。点击任意模型或项目行（或对应扇区）可打开详情弹窗，查看单独的趋势图、类型分布以及项目内的模型拆解。
- **Limits**：展示当前宿主上已配置的 Paseo usage source 上报的套餐额度窗口，为宿主上已登录但 Paseo 未上报的 Claude 与 Antigravity 账号补充卡片，记录本地额度历史图表（支持 Line / Bar / Cycle 视图），支持按需开启 Pi API-key 余额查询，并在检测到 Claude 或 Codex 有可用 reset credit 时提供手动兑换入口。

## 配置与环境要求

- **Paseo 版本**：需要 Paseo `>= 0.23.0` 并开启插件功能（`Settings > Plugins`），支持 Windows、macOS、Linux 桌面端与 Web 端。
- **会话统计无额外外部依赖**：所有会话解析器均在 Paseo daemon 内原生运行，不需要额外安装第三方运行时依赖；**Limits** 页的可选增强功能会在本机已安装并启用时调用 `codex`（`codex app-server`）或 `agy`（`agy usage --json`）CLI。
- **内置设置**：
  - **Model prices**（在 Usage 页面内打开）：按每百万 token（USD）配置自定义 input / output / cache read / cache write 单价，或设置模型别名。
  - **Usage history**（`Settings > Plugins > Token Tally > Usage history`）：配置本机扫描缓存与本地 SQLite 配额历史的保留天数（默认 `90` 天，可设为不限）。
  - **Limits & quota sources**（`Settings > Plugins > Token Tally > Usage history` 中的 **Limits & quota sources** 分区）：宿主级开关组，包含 `piBalances`（默认关闭），以及 `claudeExtraLogins`、`antigravityExtraLogins`、`codexResetCredits`、`quotaHistoryEnabled`、`passiveCodexScan`（均默认开启）。

## 数据访问、网络请求与限制

- **本机只读访问**：
  - 用户目录下的各 provider 会话与日志目录（`$CLAUDE_CONFIG_DIR` 或 `~/.claude`、`$CODEX_HOME` 或 `~/.codex`、Paseo 为 Claude 和 Codex 配置的 Managed 和 Custom 目录、provider 环境变量指定的目录、`$PASEO_HOME/zerosub/state.json` 列出的账号目录、`~/.pi/agent/sessions`、`$PI_CODING_AGENT_DIR`、`$PI_CODING_AGENT_SESSION_DIR`、`~/.omp/agent/sessions`、`$OMP_CODING_AGENT_DIR`、`~/.grok/sessions`、`$GROK_HOME`、`~/.local/share/muse/sessions`、`~/.local/share/opencode`、`$XDG_DATA_HOME`、`~/.local/share/kilo`（`kilo.db`）、`~/.gemini/*/conversations`、`~/.config/antigravity`、`~/.copilot/session-state`（Copilot CLI 事件），以及存在时的 T3 Code Antigravity 配置目录）。
  - 启用 `passiveCodexScan`（默认开启）时，会扫描各 Codex 目录的 `sessions` 和 `archived_sessions`，按目录分别记录额度历史。
  - 启用 `antigravityExtraLogins`（默认开启）时，会读取已发现的 Antigravity profile 目录内的 `antigravity-cli/settings.json` 与 `antigravity-cli/antigravity-oauth-token`，用于识别个人 OAuth 账号及邮箱归属。
  - 启用 `piBalances`（默认关闭，需手动开启）时，会读取 `~/.pi/agent/auth.json`（或 `$PI_CODING_AGENT_DIR/auth.json`）中的明文 DeepSeek / Moonshot API key。
  - 工作区 `.git/config` 与 `~/.ssh/config`（仅用于归一化仓库名做项目聚合）。
- **本机写入位置**：
  - `$PASEO_HOME/plugin-data/token-tally`（默认 `~/.paseo/plugin-data/token-tally`）：存放增量扫描缓存与本地缓存的 LiteLLM 价格表。
  - `$PASEO_HOME/token-tally/quota-history.sqlite`（默认 `~/.paseo/token-tally/quota-history.sqlite`）：在启用 `quotaHistoryEnabled`（默认开启）时保存本地 SQLite 额度历史快照与重置事件。
  - 宿主级 Paseo 插件设置（`pricing`、`history` 与 `limits`）。
- **外部网络请求与本机 CLI 调用**：
  - **模型价格表**：从 `raw.githubusercontent.com/BerriAI/litellm`（备用为 GitHub Contents API）拉取 `model_prices_and_context_window.json` 并缓存到本地，不附带任何凭据或用户数据。
  - **Cursor 用量**（可选，仅在本地已登录 Cursor 时触发）：读取本机 `state.vscdb` 或 `~/.config/cursor/auth.json` 中的访问令牌，并仅向 `https://api2.cursor.sh/aiserver.v1.DashboardService` 请求计费事件（禁用 HTTP 重定向）。
  - **Claude 额度与 reset credits** — 打开 **Limits** 页时，daemon 会向 `https://api.anthropic.com` 查询可读取的账号。`claudeExtraLogins` 默认开启，控制是否查询额外账号的额度窗口。可用的 reset credits 始终会查询，只有用户主动点击时才会兑换。在 macOS 上，daemon 跳过 `~/.claude`，对其他 Claude 目录使用 `/usr/bin/security` 读取 Claude Code 的 Keychain 条目。条目不存在或无法读取时，改读 `.credentials.json`。
  - **Antigravity 多账号额度**（默认开启 `antigravityExtraLogins`，仅在 **Limits** 页点击刷新且本机存在个人 `--gemini_dir` profile 时触发）：对每个 profile 执行本机 `agy --gemini_dir=<dir> usage --json` 查询额度窗口。
  - **Codex reset credits**（默认开启 `codexResetCredits`，仅在打开 **Limits** 页且本机安装了 `codex` CLI 时触发）：每个 CLI 登录目录分别运行本机 `codex app-server`。用户确认兑换后，插件再次核对邮箱、目录和工作区 ID。缺少工作区 ID、目录读取不全或邮箱无法唯一匹配时，插件拒绝兑换。插件不直接读取 Codex 凭据。
  - **Pi API-key 余额**（需手动开启 `piBalances`，默认关闭）：使用 `~/.pi/agent/auth.json` 中的明文 key 通过 Paseo usage source 接口请求 `https://api.deepseek.com/user/balance`、`https://api.moonshot.cn/v1/users/me/balance` 或 `https://api.moonshot.ai/v1/users/me/balance`（禁用 HTTP 重定向）。
  - **侧边栏底部轮询**：每 60 秒调用一次 Paseo 宿主接口 `usage.list()`（不强制刷新）更新底部额度条，不直接请求外部服务商接口（额外的 Claude / Antigravity 账号卡片仅复用 Usage 页面最近一次拉取结果）。
- **无遥测上报**：不会向任何第三方发送 prompt 文本、工具输出或会话内容。
- **已知限制**：
  - 费用为基于日志 token 与价格表推算的 API 等价估算值，不代表服务商账单实际扣款。
  - **Limits** 页的套餐额度窗口依赖宿主上已安装的 Paseo usage source，以及插件自行读取的额外 Claude / Antigravity 账号和手动开启的 Pi 余额查询。
  - macOS 上的默认 Claude 账号无法通过插件查询 reset credits。
