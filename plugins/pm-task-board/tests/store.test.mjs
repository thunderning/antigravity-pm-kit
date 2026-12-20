import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';
import { TaskBoardStore, buildTakeoverCommand, inspectGitWorktree } from '../src/store.mjs';

function makeTempDir(prefix) {
  return mkdtempSync(join(tmpdir(), prefix));
}

test('TaskBoardStore persists tasks, renders TASK.md, logs progress, and records gate decisions', async () => {
  const dir = makeTempDir('pm-board-store-');
  try {
    const store = new TaskBoardStore(dir);
    const created = store.upsertTask({
      title: '修复 Windows 单测',
      goal: '延迟解析 Path.home()',
      acceptance: 'unittest 全绿',
      status: 'gate',
      phase: '1/4 方案确认',
      role: 'PM',
      session_id: 'sess-123456',
      gate: {
        title: '方案确认',
        prompt: '是否按最小改动修复 publish_ota.py？',
        options: [
          { id: 'approve', label: '确认并派 coder', style: 'primary', message: '确认方案，派 coder 执行' },
          { id: 'cancel', label: '暂缓', style: 'danger', message: '暂缓该任务' },
        ],
      },
    });

    assert.equal(created.id, 'T001');
    assert.equal(created.status, 'gate');
    assert.ok(existsSync(created.task_md_path));
    const md = readFileSync(created.task_md_path, 'utf8');
    assert.match(md, /id: T001/);
    assert.match(md, /state: GATE/);
    assert.match(md, /方案确认/);

    store.appendLog('T001', { level: 'INFO', message: '等待用户拍板' });
    const logs = store.readRecentLogs('T001');
    assert.equal(logs.length, 2);
    assert.match(logs[1], /INFO\s+等待用户拍板/);

    const takeover = buildTakeoverCommand(created);
    assert.match(takeover, /codex resume sess-123456/);
    assert.doesNotMatch(takeover, /--last/);

    const dec = store.recordDecision('T001', { option_id: 'approve', note: '先跑单测' });
    assert.equal(dec.task.status, 'running');
    assert.equal(dec.task.gate, null);
    assert.match(dec.replyText, /\[看板决策 T001\] 确认方案，派 coder 执行/);
    assert.match(dec.replyText, /补充说明：先跑单测/);
    assert.equal(dec.task.decisions.length, 1);

    const updatedMd = readFileSync(created.task_md_path, 'utf8');
    assert.match(updatedMd, /state: RUNNING/);
    assert.match(updatedMd, /待决策门禁：无/);

    store.setTaskStatus('T001', { status: 'archived', clearGate: true });
    assert.equal(store.listTasks({ includeArchived: false }).length, 0);
    assert.equal(store.listTasks({ includeArchived: true }).length, 1);

    store.setTaskStatus('T001', { status: 'delete' });
    assert.equal(store.getTask('T001'), null);
    assert.equal(existsSync(created.task_md_path), false);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('TaskBoardStore rejects unsafe task ids', () => {
  const dir = makeTempDir('pm-board-sec-');
  try {
    const store = new TaskBoardStore(dir);
    for (const badId of ['../escape', 'a/b', 'a\\b', '..', '.', 'bad id with spaces']) {
      assert.throws(() => store.upsertTask({ id: badId, title: 'x' }), /Invalid task id/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('inspectGitWorktree detects branch, head, and dirty file counts', async () => {
  const repoDir = makeTempDir('pm-board-git-');
  try {
    execFileSync('git', ['init', '-b', 'main'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['config', 'user.name', 'Test'], { cwd: repoDir, stdio: 'ignore' });
    writeFileSync(join(repoDir, 'a.txt'), 'hello\n', 'utf8');
    execFileSync('git', ['add', 'a.txt'], { cwd: repoDir, stdio: 'ignore' });
    execFileSync('git', ['commit', '-m', 'init'], { cwd: repoDir, stdio: 'ignore' });

    const clean = await inspectGitWorktree(repoDir);
    assert.equal(clean.ok, true);
    assert.equal(clean.branch, 'main');
    assert.equal(clean.dirty, 0);
    assert.ok(clean.head.length >= 6);

    writeFileSync(join(repoDir, 'b.txt'), 'dirty\n', 'utf8');
    const dirty = await inspectGitWorktree(repoDir);
    assert.equal(dirty.ok, true);
    assert.equal(dirty.dirty, 1);
    assert.equal(dirty.untracked, 1);
    assert.deepEqual(dirty.dirty_files, ['?? b.txt']);
  } finally {
    rmSync(repoDir, { recursive: true, force: true });
  }
});

test('TaskBoardStore accumulates unique pr_urls and persists release_tag', () => {
  const dir = makeTempDir('pm-board-pr-');
  try {
    const store = new TaskBoardStore(dir);
    store.upsertTask({
      id: 'T010',
      title: '多 PR 交付',
      pr_url: 'https://github.com/org/repo/pull/6',
      release_tag: 'v0.7.0-aaa',
    });
    const updated = store.upsertTask({
      id: 'T010',
      pr_url: 'https://github.com/org/repo/pull/7',
      release_tag: 'v0.7.0-bbb',
    });
    assert.equal(updated.pr_url, 'https://github.com/org/repo/pull/7');
    assert.deepEqual(updated.pr_urls, [
      'https://github.com/org/repo/pull/6',
      'https://github.com/org/repo/pull/7',
    ]);
    assert.equal(updated.release_tag, 'v0.7.0-bbb');
    const md = readFileSync(updated.task_md_path, 'utf8');
    assert.match(md, /pr_urls:/);
    assert.match(md, /release_tag: "v0\.7\.0-bbb"/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
