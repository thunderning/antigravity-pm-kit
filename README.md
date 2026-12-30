# Antigravity PM Kit (`pm-task-board` + `pm-codex-gate`)

一套面向 **Google Antigravity App (v2.34+)** 的工程协作插件套件，包含：

1. **`pm-task-board`（MCP App 交互式任务看板）**：
   - 在右侧辅助栏（`aux_pane`）和左侧全页视图（`global`）展示持久化任务看板。
   - 每个任务自动落盘 `TASK.md` 交接单与 `progress.log` 进度流，支持 `/compact` 或跨对话断点续跑。
   - **一键 Gate 决策回传**：卡点/方案确认/合并门禁挂出按钮与自定义回复框，点击后自动写盘并直接回复当前对话。
   - **实时 Git Worktree 遥测**：显示分支、HEAD commit、`clean / N dirty` 状态，点击 `dirty` 徽章可展开查看脏文件清单。
   - **紧凑视图与里程碑进度条**：4 步视觉进度条（`方案 → 开发 → 审查/CI → 验收/合并`）、单行筛选栏、支持多 PR 历史（`pr_urls`）与测试/发布包标签（`release_tag`），`DONE` 卡片自动折叠保持清爽。
2. **`pm-codex-gate`（PM + Codex + Gate-CI 全局协作门禁协议 V2）**：
   - 主模型担任**薄层 PM / 决策与高危终验官**，将多步轻任务、方案起草、开发自测、独立审查与授权后收尾按完整阶段打包下放给外部子代理（如搭配 AGY Beautify + Codex CLI）或内置子代理，平衡主模型与 Codex 额度消耗。
   - 内置 **4 条工程硬门禁** + **高危分级抽检** + **动态配平档位**：方案外包起草与启动前确认 → 隔离 Git Worktree 阶段级闭环 → 单轮双维度只读审查（2 轮打回熔断）→ 人工合并门禁与授权后一单收尾（客户端/真机项目优先从 PR 分支先推测试包验收，测通后再合并）。

---

## 环境要求

- **Google Antigravity App** `v2.34.0+`
- **Node.js** `20+` 与 `npm`（仅安装/构建 `pm-task-board` 时需要）
- **Git**（用于工作区/worktree 实时状态检测）

---

## 快速安装（换电脑一键复用）

### Windows（PowerShell）

```powershell
irm https://raw.githubusercontent.com/thunderning/antigravity-pm-kit/main/install.ps1 | iex
```

### macOS / Linux

```bash
curl -fsSL https://raw.githubusercontent.com/thunderning/antigravity-pm-kit/main/install.sh | bash
```

### 本地克隆后安装（支持自定义参数）

```bash
git clone https://github.com/thunderning/antigravity-pm-kit.git
cd antigravity-pm-kit

# Windows PowerShell
.\install.ps1                  # 完整安装两个插件 + 自动同步 AGY Beautify 预设（若已安装）
.\install.ps1 -RulesOnly       # 3 秒快速仅同步最新协作规则 + AGY Beautify 预设（跳过 npm ci）
.\install.ps1 -SkipGate        # 仅安装 pm-task-board 看板插件
.\install.ps1 -SkipBeautify    # 不修改 AGY Beautify 配置文件

# macOS / Linux
./install.sh                   # 完整安装两个插件 + 自动同步 AGY Beautify 预设（若已安装）
./install.sh --rules-only      # 快速仅同步最新协作规则 + AGY Beautify 预设（跳过 npm ci）
./install.sh --skip-gate       # 仅安装 pm-task-board 看板插件
./install.sh --skip-beautify   # 不修改 AGY Beautify 配置文件
```

> **数据安全**：
> - 安装/覆盖更新脚本只更新 `~/.gemini/config/plugins/` 下的插件代码，**不会触碰** `~/.gemini/config/plugin-data/pm-task-board/` 中已有的任务记录和 `TASK.md`。
> - 若本机已安装 AGY Beautify，`scripts/sync-beautify.mjs` 会先创建 `.pm-kit.bak` 备份，且**仅合并工作流预设键**（4 角色预设、`reasoningEffort: "high"`、`timeoutSec: 540`、`customDirective`，并在 Windows 上自动将 `codexCliPath` 指向原生 `codex.exe` 绕过 `codex.js` 漏传 `windowsHide` 导致的 CMD 弹窗），绝不触碰主题、壁纸、代理、API Key 或历史会话。

---

## 安装后启用与更新重载

1. **首次安装**：重启 **Antigravity App**（或刷新 Plugins 列表），进入 **Plugins → Installed** 确认 `PM Task Board` 与 `PM + Codex + Gate-CI` 均为启用状态。
2. **覆盖升级后重载**：
   - 关闭并重新打开右侧 **PM Task Board** 标签即可加载新版前端 HTML；
   - 若升级了后端 MCP Server（`dist/server.mjs`），前往 **Plugins → Installed → PM Task Board → MCP → ⋮ → Restart**（或重启 Antigravity App）即可生效。
3. **打开看板**：
   - 在任意对话直接说「打开任务看板」；
   - 或从右侧辅助栏 **`+`** 菜单 / 左侧全局栏打开 **PM Task Board**。

---

## 可选搭配：AGY Beautify 外部子代理角色配置

`pm-codex-gate` 默认协同 **AGY Beautify** 的外部子代理（`dsh_run`）4 角色路由；如果新电脑未安装 AGY Beautify 或关闭了外部子代理开关，主模型会自动按相同门禁退化为内置子代理与原生工具，**无需额外配置也能正常工作**。

若在新电脑同时使用 AGY Beautify + Codex CLI，可在 AGY Beautify 控制面板按以下推荐配置 4 个角色预设：

| 角色 | `role_id` | 建议权限 | 默认思考强度 | 职责 |
| :--- | :--- | :--- | :--- | :--- |
| 调研与双维审查员 | `research` | `read-only` | 深度调研 / 方案草拟 / PR 审查 `high`；常规查仓 `medium` | 仓库摸底、契约核实、门禁 1 常规方案草拟、Gate-CI 单轮双维度独立 PR 审查 |
| 主力开发工程师 | `coder` | `workspace-write` | `high`（多步轻任务、脚本/文档与小修 `medium`） | 在隔离 git worktree 按阶段实现功能、回归单测与本地校验，承接需修改/验证的轻任务 |
| 根因排错架构师 | `debugger` | `read-only` | `high` | 复杂 Bug 与 CI 失败根因定位、复杂跨模块架构方案草拟、高危改动独立只读复核 |
| 测试与门禁执行员 | `tester` | `workspace-write` | `medium`（复杂验收 `high`） | 补齐测试、WDA 真机验收、盯 CI；仅在用户明确授权后一单合并、构建验证并清 worktree |

---

## 仓库结构

```text
antigravity-pm-kit/
├── install.ps1                      # Windows 一键安装/升级脚本
├── install.sh                       # macOS / Linux 一键安装/升级脚本
├── plugins/
│   ├── pm-task-board/               # 交互式任务看板 MCP App 插件
│   │   ├── plugin.json
│   │   ├── mcp_config.json
│   │   ├── assets/logo.svg
│   │   ├── rules/AGENTS.md          # 看板协同规则
│   │   ├── skills/task-board/       # 看板操作技能
│   │   ├── scripts/build.mjs        # esbuild 打包 dist/app.html & dist/server.mjs
│   │   ├── src/                     # MCP Server + 任务存储 + 看板前端
│   │   └── tests/                   # Store & MCP Stdio 端到端单测
│   └── pm-codex-gate/               # 四门禁工程协作规则插件
│       ├── plugin.json
│       └── rules/AGENTS.md
└── .github/workflows/ci.yml         # 自动构建与单测 CI
```

## 本地开发与验证

```bash
cd plugins/pm-task-board
npm ci
npm run build
npm test
```

## License

MIT
