import assert from 'node:assert/strict';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { dirname, join } from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import { Client } from '@modelcontextprotocol/sdk/client/index.js';
import { StdioClientTransport } from '@modelcontextprotocol/sdk/client/stdio.js';

const __dirname = dirname(fileURLToPath(import.meta.url));
const root = join(__dirname, '..');
const serverEntry = join(root, 'dist', 'server.mjs');

test('MCP server exposes valid MCP App resource, entrypoints, and full task lifecycle over stdio', async () => {
  const dataDir = mkdtempSync(join(tmpdir(), 'pm-board-mcp-'));
  const transport = new StdioClientTransport({
    command: process.execPath,
    args: [serverEntry, '--data-dir', dataDir],
    stderr: 'pipe',
  });
  const client = new Client({ name: 'pm-board-test', version: '0.1.0' }, { capabilities: {} });

  try {
    await client.connect(transport);

    // 1. Tools & metadata check
    const { tools } = await client.listTools();
    const byName = new Map(tools.map((t) => [t.name, t]));
    assert.ok(byName.has('board_open'));
    assert.ok(byName.has('board_upsert_task'));
    assert.ok(byName.has('board_log'));
    assert.ok(byName.has('board_app_snapshot'));
    assert.ok(byName.has('board_app_decide'));

    const openMeta = byName.get('board_open')._meta;
    assert.equal(openMeta?.ui?.resourceUri, 'ui://pm-task-board/app.html');
    const entrypoints = openMeta?.['com.google.antigravity/ui']?.entrypoints || [];
    assert.deepEqual(entrypoints.map((e) => e.type), ['aux_pane', 'global']);

    assert.deepEqual(byName.get('board_app_snapshot')._meta?.ui?.visibility, ['app']);
    assert.deepEqual(byName.get('board_app_decide')._meta?.ui?.visibility, ['app']);

    // 2. UI Resource check
    const { resources } = await client.listResources();
    const appRes = resources.find((r) => r.uri === 'ui://pm-task-board/app.html');
    assert.ok(appRes);
    assert.equal(appRes.mimeType, 'text/html;profile=mcp-app');

    const readRes = await client.readResource({ uri: 'ui://pm-task-board/app.html' });
    const html = readRes.contents[0]?.text || '';
    assert.ok(html.length > 5000);
    assert.ok(html.includes('PM Task Board'));
    assert.doesNotMatch(html, /<script[^>]+src=/i, 'Bundled HTML must not load external scripts');
    assert.doesNotMatch(html, /<link[^>]+rel=["']stylesheet["']/i, 'Bundled HTML must not load external stylesheets');

    // 3. Empty board_open (entrypoint launch passes {})
    const emptyOpen = await client.callTool({ name: 'board_open', arguments: {} });
    assert.equal(emptyOpen.structuredContent.tasks.length, 0);

    // 4. Upsert task with gate -> log -> open -> app decide -> snapshot
    const upserted = await client.callTool({
      name: 'board_upsert_task',
      arguments: {
        title: '实测看板卡点回复',
        status: 'gate',
        phase: '1/4 确认方案',
        gate: {
          title: '确认开发方案',
          prompt: '允许派 coder 在独立 worktree 开始吗？',
          options: [
            { id: 'go', label: '确认执行', style: 'primary', message: '确认执行方案' },
          ],
        },
      },
    });
    const taskId = upserted.structuredContent.task.id;
    assert.equal(taskId, 'T001');

    await client.callTool({
      name: 'board_log',
      arguments: { id: taskId, level: 'INFO', message: '已同步方案到看板' },
    });

    const opened = await client.callTool({
      name: 'board_open',
      arguments: { focus_task_id: taskId },
    });
    assert.equal(opened.structuredContent.tasks.length, 1);
    assert.equal(opened.structuredContent.tasks[0].gate.title, '确认开发方案');
    assert.equal(opened.structuredContent.focus_task_id, taskId);

    const decided = await client.callTool({
      name: 'board_app_decide',
      arguments: { id: taskId, option_id: 'go', note: '按最小改动做' },
    });
    assert.match(decided.structuredContent.replyText, /\[看板决策 T001\] 确认执行方案/);
    assert.equal(decided.structuredContent.task.gate, null);
    assert.equal(decided.structuredContent.task.status, 'running');

    const snap = await client.callTool({ name: 'board_app_snapshot', arguments: {} });
    assert.equal(snap.structuredContent.counts.running, 1);
    assert.equal(snap.structuredContent.tasks[0].decisions.length, 1);
  } finally {
    await client.close();
    rmSync(dataDir, { recursive: true, force: true });
  }
});
