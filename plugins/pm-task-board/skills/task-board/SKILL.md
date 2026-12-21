---
name: task-board
description: 打开、管理或恢复 PM Task Board（交互式任务看板与持久化 TASK.md 交接单）。当用户说“打开任务看板”“看看任务进度”“查看卡点”“恢复上次任务”或要求把当前工作登记到看板时触发。
---

# PM Task Board 技能

通过 MCP Server `pm-task-board_board` 管理持久化任务看板（支持右侧辅助栏 `aux_pane` 一键点选回复，以及左侧全局全页总览）。

## 常用动作

1. **打开 / 刷新看板**：调用 `board_open`（可传 `focus_task_id` 聚焦特定任务，`include_archived: true` 查看历史归档），并在回复中附一张精简 Markdown 状态表（任务 ID、状态、阶段、分支/PR、CI、下一步/卡点），确保远程控制端看不到侧边栏时也能完整浏览进度。
2. **登记或更新任务（含双端卡点选项）**：调用 `board_upsert_task`，填写 `title`、`goal`、`status`（`gate|running|blocked|review|done`）、`phase`、`repo`、`worktree`、`branch`、`role`、`model`、`session_id`、`done_summary`、`next_step`、`blocker`，在需要用户确认时附带 `gate: { title, prompt, options: [...] }`，并同步调用内置 `ask_question` 提供同组可点选选项，兼顾桌面侧边栏与远程控制端。
3. **记录长任务进度**：调用 `board_log` 追加 `START|INFO|EDIT|PASS|WARN|BLOCK|DONE` 简短日志。
4. **跨对话断点续跑**：调用 `board_open` 列出未完成任务，读取对应 `TASK.md` 与 Git worktree 实际状态，确认无并发写入冲突后从最近已验证阶段继续。
