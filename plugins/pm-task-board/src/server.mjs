import { existsSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import { z } from 'zod';
import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import {
  RESOURCE_MIME_TYPE,
  registerAppResource,
  registerAppTool,
} from '@modelcontextprotocol/ext-apps/server';
import { TaskBoardStore, VALID_LEVELS, VALID_STATUSES, defaultDataDir } from './store.mjs';

const __dirname = dirname(fileURLToPath(import.meta.url));
export const APP_URI = 'ui://pm-task-board/app.html';

const gateOptionSchema = z.object({
  id: z.string().optional().describe('Short option identifier, e.g. approve / option_a / reject'),
  label: z.string().describe('Button text displayed on the task board'),
  style: z.enum(['primary', 'secondary', 'danger']).optional(),
  message: z.string().optional().describe('Text sent back to the conversation when clicked (defaults to label)'),
});

const gateSchema = z.object({
  id: z.string().optional(),
  title: z.string().describe('Short gate title, e.g. "方案确认" or "阻塞决策" or "等待确认合并"'),
  prompt: z.string().optional().describe('Concise context explaining what the user needs to decide'),
  allow_custom_reply: z.boolean().optional().describe('Allow freeform text reply alongside option buttons (default true)'),
  options: z.array(gateOptionSchema).max(8).optional(),
});

function parseArgs(argv) {
  let dataDir = process.env.PM_TASK_BOARD_DATA_DIR || '';
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === '--data-dir' && argv[i + 1]) {
      dataDir = argv[i + 1];
      i += 1;
    } else if (arg.startsWith('--data-dir=')) {
      dataDir = arg.slice('--data-dir='.length);
    }
  }
  return { dataDir: dataDir || defaultDataDir() };
}

function loadAppHtml(customPath = process.env.PM_TASK_BOARD_APP_HTML) {
  const candidates = [
    customPath,
    join(__dirname, 'app.html'),
    join(__dirname, '..', 'dist', 'app.html'),
  ].filter(Boolean);
  for (const p of candidates) {
    if (existsSync(p)) {
      return readFileSync(p, 'utf8');
    }
  }
  throw new Error(`PM Task Board HTML bundle not found. Run "npm run build" first. Searched: ${candidates.join(', ')}`);
}

function formatBoardSummary(snap) {
  const active = snap.tasks.filter((t) => t.status !== 'done' && t.status !== 'archived');
  const waiting = active.filter((t) => t.gate || t.status === 'gate' || t.status === 'blocked' || t.status === 'review');
  const header = `PM Task Board (${snap.tasks.length} listed | gate:${snap.counts.gate} running:${snap.counts.running} blocked:${snap.counts.blocked} review:${snap.counts.review} done:${snap.counts.done})`;
  if (!snap.tasks.length) {
    return `${header}\n当前无任务。使用 board_upsert_task 创建任务，或在看板中直接新建。`;
  }
  const lines = [header];
  for (const t of snap.tasks.slice(0, 15)) {
    const gateFlag = t.gate ? ` [待决策: ${t.gate.title}]` : '';
    const branchFlag = t.branch ? ` (${t.branch})` : '';
    lines.push(`- ${t.id} [${t.status.toUpperCase()}] ${t.title}${branchFlag}${gateFlag}`);
  }
  if (waiting.length) {
    lines.push(`提示：有 ${waiting.length} 个任务等待人工确认或处理。`);
  }
  return lines.join('\n');
}

export function createBoardServer({ dataDir, appHtmlPath } = {}) {
  const store = new TaskBoardStore(dataDir || defaultDataDir());
  const server = new McpServer({
    name: 'pm-task-board',
    version: '0.1.0',
  });

  registerAppResource(
    server,
    'PM Task Board UI',
    APP_URI,
    {
      description: 'Interactive task board with persistent TASK.md handoff sheets and one-click gate replies.',
      mimeType: RESOURCE_MIME_TYPE,
      _meta: {
        ui: {
          prefersBorder: false,
        },
      },
    },
    async () => ({
      contents: [
        {
          uri: APP_URI,
          mimeType: RESOURCE_MIME_TYPE,
          text: loadAppHtml(appHtmlPath),
          _meta: {
            ui: {
              prefersBorder: false,
            },
          },
        },
      ],
    }),
  );

  // 1. Primary UI entrypoint (side pane + left sidebar global view + model callable)
  registerAppTool(
    server,
    'board_open',
    {
      title: 'PM Task Board',
      description: 'Open or refresh the interactive PM Task Board side pane showing task progress, git worktrees, TASK.md handoffs, and pending user decision gates.',
      inputSchema: {
        include_archived: z.boolean().optional().describe('Include archived tasks (default false)'),
        repo: z.string().optional().describe('Optional repository path filter'),
        focus_task_id: z.string().optional().describe('Optional task ID to focus/expand in the board UI'),
      },
      _meta: {
        ui: {
          resourceUri: APP_URI,
        },
        'com.google.antigravity/ui': {
          entrypoints: [
            { type: 'aux_pane', title: 'PM Task Board', hideFloatingComposer: true },
            { type: 'global', title: 'PM Task Board' },
          ],
        },
      },
    },
    async (args = {}) => {
      const snap = await store.snapshot({
        includeArchived: Boolean(args.include_archived),
        repo: args.repo || '',
      });
      return {
        content: [{ type: 'text', text: formatBoardSummary(snap) }],
        structuredContent: {
          ...snap,
          focus_task_id: args.focus_task_id || '',
        },
      };
    },
  );

  // 2. Model tool: create or update a task and optionally attach a clickable decision gate
  server.registerTool(
    'board_upsert_task',
    {
      title: 'Upsert Board Task',
      description: 'Create or update a persistent task on the PM Task Board (writes tasks.json, TASK.md handoff sheet, and optional progress.log entry). Attach `gate` with clickable options whenever waiting for user approval or decision.',
      inputSchema: {
        id: z.string().optional().describe('Existing task ID to update, or custom ID like T042; omit to auto-assign'),
        title: z.string().optional().describe('Concise task title'),
        goal: z.string().optional().describe('Target outcome'),
        acceptance: z.string().optional().describe('Acceptance criteria'),
        status: z.enum(VALID_STATUSES).optional().describe('gate | running | blocked | review | done | archived'),
        phase: z.string().optional().describe('Current stage, e.g. "2/4 coder 实现"'),
        repo: z.string().optional().describe('Main repository absolute path'),
        worktree: z.string().optional().describe('Isolated git worktree path if any'),
        branch: z.string().optional().describe('Git branch name'),
        role: z.string().optional().describe('Active role: PM | coder | research | debugger | tester'),
        model: z.string().optional().describe('Active model name'),
        job_id: z.string().optional().describe('Active external subagent job_id'),
        session_id: z.string().optional().describe('External subagent session_id for takeover/resume'),
        pr_url: z.string().optional().describe('Latest pull request URL (automatically preserved in pr_urls history)'),
        pr_urls: z.array(z.string()).optional().describe('Optional explicit list of PR URLs associated with this task'),
        release_tag: z.string().optional().describe('Optional preview/release build tag, e.g. v0.7.0-11756683b'),
        ci_status: z.string().optional().describe('CI check status, e.g. pending | passed (2/2) | failed'),
        done_summary: z.string().optional().describe('What is already completed and verified'),
        next_step: z.string().optional().describe('Immediate next action'),
        blocker: z.string().optional().describe('Current blocker if any (empty string clears)'),
        changed_files: z.array(z.string()).optional().describe('Key modified/relevant file paths'),
        log_entry: z.string().optional().describe('Optional one-line entry appended to progress.log'),
        log_level: z.enum(VALID_LEVELS).optional(),
        gate: gateSchema.nullable().optional().describe('Pending user decision card with clickable options, or null to clear'),
      },
    },
    async (args) => {
      const task = store.upsertTask(args || {});
      const text = [
        `Updated ${task.id} [${task.status.toUpperCase()}] ${task.title}`,
        `TASK.md: ${task.task_md_path}`,
        task.gate ? `Pending gate: ${task.gate.title} (${task.gate.options.map((o) => o.label).join(' / ') || 'custom reply'})` : 'Pending gate: none',
      ].join('\n');
      return {
        content: [{ type: 'text', text }],
        structuredContent: { task },
      };
    },
  );

  // 3. Model tool: append progress log line
  server.registerTool(
    'board_log',
    {
      title: 'Append Task Progress Log',
      description: 'Append a timestamped progress entry to a task progress.log and optionally update phase or status.',
      inputSchema: {
        id: z.string().describe('Task ID, e.g. T001'),
        level: z.enum(VALID_LEVELS).optional().describe('START | INFO | EDIT | PASS | WARN | BLOCK | DONE'),
        message: z.string().describe('Concise one-line progress note'),
        phase: z.string().optional(),
        status: z.enum(VALID_STATUSES).optional(),
      },
    },
    async (args) => {
      const task = store.appendLog(args.id, args);
      return {
        content: [{ type: 'text', text: `Logged [${args.level || 'INFO'}] on ${task.id}: ${args.message}` }],
        structuredContent: { task },
      };
    },
  );

  // 4. App-only tool: zero-token background refresh for UI
  registerAppTool(
    server,
    'board_app_snapshot',
    {
      title: 'Refresh Board Snapshot',
      description: 'App-only tool to fetch live tasks, git worktree telemetry, and recent logs.',
      inputSchema: {
        include_archived: z.boolean().optional(),
        repo: z.string().optional(),
      },
      _meta: {
        ui: {
          resourceUri: APP_URI,
          visibility: ['app'],
        },
      },
    },
    async (args = {}) => {
      const snap = await store.snapshot({
        includeArchived: Boolean(args.include_archived),
        repo: args.repo || '',
      });
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: snap,
      };
    },
  );

  // 5. App-only tool: persist user click/reply decision on a gate
  registerAppTool(
    server,
    'board_app_decide',
    {
      title: 'Record User Gate Decision',
      description: 'App-only tool to persist a user gate option selection or custom reply and return the conversation message.',
      inputSchema: {
        id: z.string(),
        option_id: z.string().optional(),
        note: z.string().optional(),
      },
      _meta: {
        ui: {
          resourceUri: APP_URI,
          visibility: ['app'],
        },
      },
    },
    async (args) => {
      const result = store.recordDecision(args.id, {
        option_id: args.option_id || '',
        note: args.note || '',
      });
      const snap = await store.snapshot({ includeArchived: false });
      return {
        content: [{ type: 'text', text: result.replyText }],
        structuredContent: {
          ...result,
          snapshot: snap,
        },
      };
    },
  );

  // 6. App-only tool: status change / archive / delete
  registerAppTool(
    server,
    'board_app_set_status',
    {
      title: 'Update Task Status',
      description: 'App-only tool to move a task between columns, clear a gate, archive, or delete it.',
      inputSchema: {
        id: z.string(),
        status: z.enum([...VALID_STATUSES, 'delete']),
        clear_gate: z.boolean().optional(),
      },
      _meta: {
        ui: {
          resourceUri: APP_URI,
          visibility: ['app'],
        },
      },
    },
    async (args) => {
      store.setTaskStatus(args.id, {
        status: args.status,
        clearGate: Boolean(args.clear_gate),
      });
      const snap = await store.snapshot({ includeArchived: true });
      return {
        content: [{ type: 'text', text: 'ok' }],
        structuredContent: { snapshot: snap },
      };
    },
  );

  // 7. App-only tool: user creates a quick task directly from the board UI
  registerAppTool(
    server,
    'board_app_create_task',
    {
      title: 'Create Task From Board',
      description: 'App-only tool allowing the user to add a new task directly on the board.',
      inputSchema: {
        title: z.string(),
        goal: z.string().optional(),
        repo: z.string().optional(),
        status: z.enum(VALID_STATUSES).optional(),
      },
      _meta: {
        ui: {
          resourceUri: APP_URI,
          visibility: ['app'],
        },
      },
    },
    async (args) => {
      const task = store.upsertTask({
        title: args.title,
        goal: args.goal || args.title,
        repo: args.repo || '',
        status: args.status || 'gate',
        phase: '新建任务',
        log_entry: `用户在看板新建任务：${args.title}`,
      });
      const snap = await store.snapshot({ includeArchived: false });
      return {
        content: [{ type: 'text', text: `Created ${task.id}` }],
        structuredContent: { task, snapshot: snap },
      };
    },
  );

  return { server, store };
}

async function runCli() {
  const { dataDir } = parseArgs(process.argv.slice(2));
  const { server } = createBoardServer({ dataDir });
  const transport = new StdioServerTransport();
  await server.connect(transport);
}

const isEntrypoint = Boolean(process.argv[1])
  && resolve(fileURLToPath(import.meta.url)).toLowerCase() === resolve(process.argv[1]).toLowerCase();
if (isEntrypoint) {
  runCli().catch((err) => {
    process.stderr.write(`[pm-task-board] fatal: ${err?.stack || err}\n`);
    process.exit(1);
  });
}
