# Token Tally

Token Tally 在 Paseo 中提供一个统一的 **Usage** 页面，用于查看多个 coding agent 的 token 用量与按 API 单价估算的费用。插件直接读取 daemon 所在机器的本机会话记录，因此无论会话是在 Paseo 内还是在终端或 IDE 中运行，都会一并统计。Cost 与 Tokens 支持从 Past 24h 到 1 year 与 All 的时间范围。

## 支持的 provider

- **本机会话记录与 agent 数据**：Claude Code、Codex、Antigravity（含 Antigravity CLI）、OpenCode、Pi、OMP（Oh My Pi）、Kilo Code、GitHub Copilot CLI、Hermes Agent、Grok、Muse 和 LM Studio（本地服务日志，按 $0 API 费用统计）。
- **账号看板接口**：Cursor（Cursor 不在本地保存 token 历史，插件仅在本地已登录 Cursor 时读取本机登录态，并在 Cursor 自身令牌加密时回退到 CodexBar 缓存的 `cursor.com` 会话 cookie，向 Cursor Dashboard API 拉取计费记录）。

## 工作方式

从侧边栏底部或 Command Center（**Open usage**）打开 **Usage** 后，插件会以字节偏移和修改时间缓存的方式增量扫描各 provider 的本机会话文件，将解析结果缓存在 `$PASEO_HOME/plugin-data/token-tally`，并按时间段、provider、模型和项目汇总。

项目归属会读取会话工作目录的 `.git/config` 和 `~/.ssh/config`，将同一仓库的多个 Git worktree（以及 Windows 上的 WSL `/mnt/<drive>` 路径）合并到同一个项目下。费用默认基于公开的 LiteLLM 模型价格表计算，也支持配置自定义模型单价和模型别名，并立即回溯应用到历史数据。

**Usage** 页面包含两个指标视图：

- **Cost** 与 **Tokens**：顶部总览指标、缓存命中率与缓存节省估算、支持 **Line / Bar** 切换的多 provider 趋势图、按类型（input、cache read、cache write、output）拆分的费用与 token 分布、按 provider / project / model 筛选，以及按容器宽度自适应的 **Breakdown** 视图：交互式 **Model / Project** 环形图与分页表格、支持自定义时间段的 **Hour** 时段柱状图（清晨/白天/晚上/深夜配色），以及标注最高与最低用量的 **Day** 星期柱状图。点击任意模型或项目行（或对应扇区）可打开详情弹窗，查看单独的趋势图、类型分布以及项目内的模型拆解。

## 配置与环境要求

- **Paseo 版本**：需要 Paseo `>= 0.21.5`（daemon 与 app）并开启插件功能（`Settings > Plugins`），支持 macOS、Windows、Linux 的桌面端、Web 端与移动端。
- **无额外外部依赖**：所有会话解析器均在 Paseo daemon 内原生运行，不需要额外安装 CLI 或第三方运行时依赖。
- **内置设置**：
  - **Model prices**（在 Usage 页面内打开）：按每百万 token（USD）配置自定义 input / output / cache read / cache write 单价，或设置模型别名。
  - **Usage history**（`Settings > Plugins > Token Tally > Usage history`）：配置本机扫描缓存保留天数（默认 `92` 天，可设为不限）。
  - **Usage access**：首次打开 Usage 时选择允许读取哪些 agent，之后可逐个开关；未回答前不读取任何数据。
  - **Model filter**：按原始模型 ID 设置 include / exclude，先于模型别名生效。

## 数据访问、网络请求与限制

- **本机只读访问**：
  - 用户目录下的各 provider 会话与日志目录（`$CLAUDE_CONFIG_DIR` 或 `~/.claude`、继承 Claude 的 Paseo provider 所设的 `CLAUDE_CONFIG_DIR`、`$PASEO_HOME/zerosub/state.json` 列出的 Claude 账号目录、`~/.codex`、`$CODEX_HOME`、`~/.pi/agent/sessions`、`$PI_CODING_AGENT_DIR`、`$PI_CODING_AGENT_SESSION_DIR`、`~/.omp/agent/sessions`、`$OMP_CODING_AGENT_DIR`、`~/.grok/sessions`、`$GROK_HOME`、`~/.local/share/muse/sessions`、`~/.local/share/opencode`、`$XDG_DATA_HOME`、`~/.local/share/kilo`（`kilo.db`）、`~/.gemini/*/conversations`、`~/.config/antigravity`、`~/.copilot/session-state`（Copilot CLI 事件）、`~/.hermes/state.db`（Hermes 用量汇总）、`~/.lmstudio/server-logs`（`$LMSTUDIO_HOME`，LM Studio 本地对话补全日志），以及存在时的 T3 Code Antigravity 配置目录）。
  - 工作区 `.git/config` 与 `~/.ssh/config`（仅用于归一化仓库名做项目聚合）。
- **本机写入位置**：
  - `$PASEO_HOME/plugin-data/token-tally`（默认 `~/.paseo/plugin-data/token-tally`）：存放增量扫描缓存与本地缓存的 LiteLLM 价格表。
  - 宿主级 Paseo 插件设置（`pricing`、`history`、`usage-filter`、`usage-access`）。
- **外部网络请求**：
  - **模型价格表**：从 `raw.githubusercontent.com/BerriAI/litellm`（备用为 GitHub Contents API）拉取 `model_prices_and_context_window.json` 并缓存到本地，不附带任何凭据或用户数据。
  - **Cursor 用量**（可选，仅在本地已登录 Cursor 时触发）：读取本机 `state.vscdb` 或 `~/.config/cursor/auth.json` 中的访问令牌；若 Cursor 自身令牌已加密，则读取 `CodexBar/cursor-session.json` 中缓存的 `WorkosCursorSessionToken` 会话 cookie。仅向 `https://api2.cursor.sh/aiserver.v1.DashboardService` 或 `https://cursor.com/api/dashboard/get-filtered-usage-events` 请求计费事件（禁用 HTTP 重定向）。
- **无遥测上报**：不会向任何第三方发送 prompt 文本、工具输出或会话内容。
- **已知限制**：
  - 费用为基于日志 token 与价格表推算的 API 等价估算值，不代表服务商账单实际扣款。
