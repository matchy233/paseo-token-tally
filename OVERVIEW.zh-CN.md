# Token Tally

Token Tally 在 Paseo 中提供一个统一的 **Usage** 页面，用于查看多个 coding agent 的 token 用量、按 API 单价估算的费用以及套餐额度。插件直接读取 daemon 所在机器的本机会话记录，因此无论会话是在 Paseo 内还是在终端或 IDE 中运行，都会一并统计。

## 支持的 provider

- **本机会话记录**：Claude Code、Codex、Antigravity、OpenCode、Pi、Grok 和 Muse。
- **账号看板接口**：Cursor（Cursor 不在本地保存 token 历史，插件仅在本地已登录 Cursor 时读取本机登录态并向 Cursor Dashboard API 拉取计费记录）。

## 工作方式

从侧边栏底部或 Command Center（**Open usage**）打开 **Usage** 后，插件会以字节偏移和修改时间缓存的方式增量扫描各 provider 的本机会话文件，将解析结果缓存在 `$PASEO_HOME/plugin-data/token-tally`，并按时间段、provider、模型和项目汇总。

项目归属会读取会话工作目录的 `.git/config` 和 `~/.ssh/config`，将同一仓库的多个 Git worktree（以及 Windows 上的 WSL `/mnt/<drive>` 路径）合并到同一个项目下。费用默认基于公开的 LiteLLM 模型价格表计算，也支持配置自定义模型单价和模型别名，并立即回溯应用到历史数据。

**Usage** 页面包含三个视图：

- **Cost** 与 **Tokens**：顶部总览指标、缓存命中率与缓存节省估算、支持 **Line / Bar** 切换的多 provider 趋势图、按类型（input、cache read、cache write、output）拆分的费用与 token 分布、按 provider / project / model 筛选，以及按容器宽度自适应的 **Breakdown** 视图：交互式 **Model / Project** 环形图与分页表格、支持自定义时间段的 **Hour** 时段柱状图（清晨/白天/晚上/深夜配色），以及标注最高与最低用量的 **Day** 星期柱状图。点击任意模型或项目行（或对应扇区）可打开详情弹窗，查看单独的趋势图、类型分布以及项目内的模型拆解。
- **Limits**：展示当前宿主上已配置的 Paseo usage source 上报的套餐额度窗口，为宿主上已登录但 Paseo 未上报的 Claude 账号补充卡片，并在检测到 Claude 或 Codex 有可用 reset credit 时提供手动兑换入口。

## 配置与环境要求

- **Paseo 版本**：需要 Paseo `>= 0.21.5`（daemon 与 app）并开启插件功能（`Settings > Plugins`），支持 macOS、Windows、Linux 的桌面端、Web 端与移动端。
- **无额外外部依赖**：所有会话解析器均在 Paseo daemon 内原生运行，不需要额外安装 CLI 或第三方运行时依赖。
- **内置设置**：
  - **Model prices**（在 Usage 页面内打开）：按每百万 token（USD）配置自定义 input / output / cache read / cache write 单价，或设置模型别名。
  - **Usage history**（`Settings > Plugins > Token Tally > Usage history`）：配置本机扫描缓存保留天数（默认 `92` 天，可设为不限）。
  - **Usage access**：首次打开 Usage 时选择允许读取哪些 agent，之后可逐个开关；未回答前不读取任何数据。
  - **Model filter**：按原始模型 ID 设置 include / exclude，先于模型别名生效。
  - **Display**：开启聊天内用量额度卡片，以及额度条显示已用还是剩余百分比。
  - **Usage providers**：配置 CLIProxyAPI hub 或 HTTP quota source。

## 数据访问、网络请求与限制

- **本机只读访问**：
  - 用户目录下的各 provider 会话与日志目录（`$CLAUDE_CONFIG_DIR` 或 `~/.claude`、继承 Claude 的 Paseo provider 所设的 `CLAUDE_CONFIG_DIR`、`$PASEO_HOME/zerosub/state.json` 列出的 Claude 账号目录、`~/.codex`、`$CODEX_HOME`、`~/.pi/agent/sessions`、`$PI_CODING_AGENT_DIR`、`$PI_CODING_AGENT_SESSION_DIR`、`~/.grok/sessions`、`$GROK_HOME`、`~/.local/share/muse/sessions`、`~/.local/share/opencode`、`$XDG_DATA_HOME`、`~/.gemini/*/conversations`、`~/.config/antigravity`，以及存在时的 T3 Code Antigravity 配置目录）。
  - 工作区 `.git/config` 与 `~/.ssh/config`（仅用于归一化仓库名做项目聚合）。
- **本机写入位置**：
  - `$PASEO_HOME/plugin-data/token-tally`（默认 `~/.paseo/plugin-data/token-tally`）：存放增量扫描缓存与本地缓存的 LiteLLM 价格表。
  - 宿主级 Paseo 插件设置（`pricing`、`history`、`usage-filter`、`usage-access`、`usage-sources`）；usage provider 的管理密钥 / bearer token 保存在本机插件设置目录的 `usage-sources` 中。
- **外部网络请求**：
  - **模型价格表**：从 `raw.githubusercontent.com/BerriAI/litellm`（备用为 GitHub Contents API）拉取 `model_prices_and_context_window.json` 并缓存到本地，不附带任何凭据或用户数据。
  - **Cursor 用量**（可选，仅在本地已登录 Cursor 时触发）：读取本机 `state.vscdb` 或 `~/.config/cursor/auth.json` 中的访问令牌，并仅向 `https://api2.cursor.sh/aiserver.v1.DashboardService` 请求计费事件（禁用 HTTP 重定向）。
  - **Claude 额度与 reset credits**（可选，仅在打开 **Limits** 页且上述某个 Claude 目录内有 `.credentials.json` 时触发）：请求 `https://api.anthropic.com` 查询额度窗口和可用重置次数，仅在用户主动点击兑换时发起兑换；不读取 macOS Keychain，因此在 macOS 上会跳过默认的 `~/.claude`。
  - **Codex reset credits**（可选，仅在打开 **Limits** 页、Codex 已允许且本机安装了 `codex` CLI 时触发）：通过 stdio 调用本机 `codex app-server` 查询并在用户点击时兑换，插件不直接读取 Codex 凭据。
  - **已配置的 CLIProxyAPI hub**（可选，仅在添加且 usage access 已允许至少一个 agent 时）：使用保存的管理密钥请求配置 URL 的管理 API（`/v0/management/auth-files`、`/v0/management/auth-files/models`、`/v0/management/api-call`，以及重置后的 `/v0/management/reset-quota`）；hub 会据此为账号调用 provider 用量端点。只查询已允许 provider 的 hub 账号，不会请求被拒绝的 provider 或兑换其 hub reset credits；未回答 usage access 前不会发送任何请求。Hub 账号同时注册为 Paseo usage source，供已连接宿主汇总，其发现与读取同样受 usage access 限制。
  - **已配置的 HTTP quota source**（可选，仅在添加且 usage access 已允许至少一个 agent 时）：向配置 URL 发送带可选 bearer token 的 GET 请求并解析 `{ "version": 1, "accounts": [...] }`。
  - **已连接的 Paseo 宿主**：在 **Limits** 页通过 Paseo SDK（`providers.listUsage`）读取其他在线宿主上报的 provider 用量，用于跨机器汇总与去重。
- **无遥测上报**：不会向任何第三方发送 prompt 文本、工具输出或会话内容。
- **已知限制**：
  - 费用为基于日志 token 与价格表推算的 API 等价估算值，不代表服务商账单实际扣款。
  - **Limits** 页的套餐额度窗口依赖宿主上已安装的 Paseo usage source（插件自行读取的 Claude 账号除外）。
  - 在 macOS 上，只有带 `.credentials.json` 文件的目录能查询 Claude reset credits；默认的 `~/.claude` 把登录信息存在 Keychain 里，daemon 不会读取。
