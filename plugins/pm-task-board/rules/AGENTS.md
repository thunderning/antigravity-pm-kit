# PM Task Board 协同协议

本插件提供持久化任务看板（`pm-task-board_board` MCP App），每个任务同时维护磁盘交接单 `TASK.md` 与进度流 `progress.log`，并在右侧辅助栏支持用户直接点选决策回传当前对话。

## 使用规则

1. **只对工程/长周期任务建卡**（轻重分流）：纯问答、单文件快查、1~3 行小修不建任务卡；多文件改动、需要隔离 worktree、跨轮排错或需要人工确认/合并门禁的任务，启动时用 `board_upsert_task` 建卡并调用 `board_open` 打开/刷新右侧看板。
2. **卡点必挂可点选 `gate` + 双端同步（兼容远程控制端）**：
   - 每当进入需要用户拍板的节点（如：方案确认、二选一架构决策、2 轮审查熔断升级、CI 全绿等待确认合并），务必在 `board_upsert_task` 中填写 `gate`（包含清晰的 `title`、`prompt` 和 2~4 个简洁选项 `options`，每项给出明确回传文案 `message`），让本地桌面用户可在右侧看板一键点选；
   - **同时在对话中调用内置 `ask_question` 交互卡片**（将同一组核心选项以单选形式呈现，推荐项排第一并加 `(Recommended)`，**并把精简自包含的方案/审查/CI 摘要直接内嵌进 `question` 字段**），确保用户在公司网页或手机 **Antigravity Remote Control**（不显示右侧辅助栏且可能折叠正文）上也能一屏看清并一键点击拍板，无需手打回复。
   - 当用户询问「看看任务进度 / 看板状态 / 查看卡点」时，除调用 `board_open` 刷新右侧看板外，**务必在回复中直接输出一张精简 Markdown 状态表**（任务 ID、状态、阶段、分支/PR、CI 与当前卡点/下一步），便于远程端一眼掌握全局。
3. **关键阶段同步落盘（供跨对话 / `/compact` 断点续跑）**：
   - 派发外部子代理（`coder`/`research`/`debugger`/`tester`）或拿到其 `job_id`/`session_id`、PR URL、CI 状态、测试/发布包 `release_tag` 时，同步更新任务卡（多次传入新 `pr_url` 会自动保留历史在 `pr_urls` 中）。
   - 预计耗时超过 2 分钟的长阶段，关键节点用 `board_log` 追加一行精简日志（不灌完整推理过程）。
   - 准备 `/compact`、切换对话或结束阶段前，确保任务卡的 `done_summary`、`next_step`、`blocker` 已刷新到最新。
4. **收到 `[看板决策 Txxx]` / `[看板恢复 Txxx]` 或 `ask_question` 决策回复时**：
   - 立刻将该决策视为用户明确回复并推进下一步，先清除对应任务卡的 `gate` 并更新状态（如切换为 `running`）；
   - 恢复任务时先核对 `TASK.md` 与目标 worktree 的真实 `git status` / `git log`，确认无正在运行的冲突写入者后再派发写任务。
