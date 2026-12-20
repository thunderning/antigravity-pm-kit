import { execFile } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readFileSync,
  renameSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { promisify } from 'node:util';

const execFileAsync = promisify(execFile);

export const VALID_STATUSES = ['gate', 'running', 'blocked', 'review', 'done', 'archived'];
export const VALID_LEVELS = ['START', 'INFO', 'EDIT', 'PASS', 'WARN', 'BLOCK', 'DONE', 'DECISION'];
const TASK_ID_RE = /^[A-Za-z0-9._-]{1,40}$/;

function nowIso() {
  return new Date().toISOString();
}

function shortClock(iso = nowIso()) {
  const d = new Date(iso);
  const pad = (n) => String(n).padStart(2, '0');
  return `${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}`;
}

export function defaultDataDir() {
  return join(homedir(), '.gemini', 'config', 'plugin-data', 'pm-task-board');
}

function sanitizeString(value, maxLen = 2000) {
  if (value === undefined || value === null) return '';
  return String(value).replace(/\r\n/g, '\n').trim().slice(0, maxLen);
}

function sanitizeId(raw) {
  const id = sanitizeString(raw, 40);
  if (!id || !TASK_ID_RE.test(id) || id === '.' || id === '..') {
    throw new Error(`Invalid task id: ${JSON.stringify(raw)}`);
  }
  return id;
}

function normalizeStatus(raw, fallback = 'gate') {
  const s = sanitizeString(raw, 20).toLowerCase();
  return VALID_STATUSES.includes(s) ? s : fallback;
}

function normalizeGate(raw) {
  if (raw === null) return null;
  if (!raw || typeof raw !== 'object') return undefined;
  const title = sanitizeString(raw.title || '需要你确认', 120);
  const prompt = sanitizeString(raw.prompt || '', 1500);
  const options = Array.isArray(raw.options)
    ? raw.options
        .slice(0, 8)
        .map((opt, idx) => {
          if (!opt || typeof opt !== 'object') return null;
          const label = sanitizeString(opt.label || opt.id || `选项 ${idx + 1}`, 80);
          const id = sanitizeString(opt.id || `opt_${idx + 1}`, 40).replace(/[^A-Za-z0-9._-]/g, '_') || `opt_${idx + 1}`;
          const style = ['primary', 'secondary', 'danger'].includes(opt.style) ? opt.style : (idx === 0 ? 'primary' : 'secondary');
          const message = sanitizeString(opt.message || label, 1000);
          return { id, label, style, message };
        })
        .filter(Boolean)
    : [];
  return {
    id: sanitizeString(raw.id || `gate_${Date.now()}`, 48),
    title,
    prompt,
    allow_custom_reply: raw.allow_custom_reply !== false,
    options,
    created_at: sanitizeString(raw.created_at || nowIso(), 40),
  };
}

function sanitizeFiles(raw) {
  if (!Array.isArray(raw)) return undefined;
  const seen = new Set();
  const out = [];
  for (const item of raw) {
    const p = sanitizeString(item, 400);
    if (p && !seen.has(p)) {
      seen.add(p);
      out.push(p);
    }
    if (out.length >= 30) break;
  }
  return out;
}

function mergePrUrls(existingUrls, existingSingle, inputUrls, inputSingle) {
  const seen = new Set();
  const out = [];
  const pushUrl = (raw) => {
    const u = sanitizeString(raw, 300);
    if (u && /^https?:\/\//i.test(u) && !seen.has(u)) {
      seen.add(u);
      out.push(u);
    }
  };
  if (Array.isArray(inputUrls)) {
    for (const u of inputUrls) pushUrl(u);
  } else {
    if (Array.isArray(existingUrls)) {
      for (const u of existingUrls) pushUrl(u);
    }
    if (existingSingle) pushUrl(existingSingle);
  }
  if (inputSingle !== undefined) {
    pushUrl(inputSingle);
  }
  return out.slice(-10);
}

function atomicWrite(filePath, text) {
  mkdirSync(dirname(filePath), { recursive: true });
  const tmp = `${filePath}.${process.pid}.${randomUUID().slice(0, 8)}.tmp`;
  writeFileSync(tmp, text, 'utf8');
  try {
    renameSync(tmp, filePath);
  } catch (err) {
    // Windows fallback when target is momentarily locked
    writeFileSync(filePath, text, 'utf8');
    try {
      rmSync(tmp, { force: true });
    } catch {
      // ignore cleanup error
    }
    if (err?.code !== 'EPERM' && err?.code !== 'EACCES') {
      throw err;
    }
  }
}

export function renderTaskMarkdown(task) {
  const gateText = task.gate
    ? `${task.gate.title}${task.gate.prompt ? ` — ${task.gate.prompt.replace(/\n+/g, ' ')}` : ''}`
    : '无';
  const lines = [
    '---',
    `id: ${task.id}`,
    `title: ${JSON.stringify(task.title)}`,
    `state: ${task.status.toUpperCase()}`,
    `phase: ${JSON.stringify(task.phase || '-')}`,
    `repo: ${JSON.stringify(task.repo || '')}`,
    `worktree: ${JSON.stringify(task.worktree || '')}`,
    `branch: ${JSON.stringify(task.branch || '')}`,
    `role: ${JSON.stringify(task.role || '')}`,
    `model: ${JSON.stringify(task.model || '')}`,
    `job_id: ${JSON.stringify(task.job_id || '')}`,
    `session_id: ${JSON.stringify(task.session_id || '')}`,
    `pr_url: ${JSON.stringify(task.pr_url || '')}`,
    ...(task.pr_urls?.length > 1 ? [`pr_urls: ${JSON.stringify(task.pr_urls)}`] : []),
    ...(task.release_tag ? [`release_tag: ${JSON.stringify(task.release_tag)}`] : []),
    `ci_status: ${JSON.stringify(task.ci_status || '')}`,
    `updated: ${task.updated_at}`,
    '---',
    '',
    `## 目标与验收`,
    `- 目标：${task.goal || task.title}`,
    `- 验收：${task.acceptance || '待补充'}`,
    '',
    `## 当前交接状态`,
    `- 已完成：${task.done_summary || '尚无记录'}`,
    `- 下一步：${task.next_step || '待确定'}`,
    `- 卡点/阻塞：${task.blocker || '无'}`,
    `- 待决策门禁：${gateText}`,
  ];
  if (task.changed_files?.length) {
    lines.push('', '## 关联文件');
    for (const file of task.changed_files.slice(0, 12)) {
      lines.push(`- ${file}`);
    }
  }
  return lines.join('\n') + '\n';
}

export function buildTakeoverCommand(task) {
  const dir = task.worktree || task.repo || '';
  const quotedDir = dir ? `'${dir.replace(/'/g, "''")}'` : '';
  const cdPart = quotedDir ? `Set-Location ${quotedDir}; ` : '';
  if (task.session_id && /^[A-Za-z0-9._-]{4,80}$/.test(task.session_id)) {
    return `${cdPart}codex resume ${task.session_id}`;
  }
  const md = task.task_md_path ? `'${task.task_md_path.replace(/'/g, "''")}'` : '';
  return md ? `${cdPart}Get-Content ${md}; codex` : `${cdPart}codex`;
}

export async function inspectGitWorktree(dirPath) {
  const target = sanitizeString(dirPath, 400);
  if (!target || !existsSync(target)) {
    return null;
  }
  const opts = { cwd: target, timeout: 3000, windowsHide: true, maxBuffer: 512 * 1024 };
  try {
    const [{ stdout: statusOut }, { stdout: headOut }] = await Promise.all([
      execFileAsync('git', ['status', '--porcelain', '--branch'], opts),
      execFileAsync('git', ['rev-parse', '--short', 'HEAD'], opts).catch(() => ({ stdout: '' })),
    ]);
    const lines = statusOut.replace(/\r\n/g, '\n').split('\n').filter(Boolean);
    let branch = '';
    let ahead = 0;
    let behind = 0;
    let dirty = 0;
    let untracked = 0;
    const dirtyFiles = [];
    for (const line of lines) {
      if (line.startsWith('## ')) {
        const header = line.slice(3);
        branch = header.split('...')[0].trim();
        const aMatch = header.match(/ahead (\d+)/);
        const bMatch = header.match(/behind (\d+)/);
        if (aMatch) ahead = Number(aMatch[1]);
        if (bMatch) behind = Number(bMatch[1]);
      } else if (line.startsWith('?? ')) {
        untracked += 1;
        dirty += 1;
        if (dirtyFiles.length < 15) dirtyFiles.push(line.slice(0, 140));
      } else {
        dirty += 1;
        if (dirtyFiles.length < 15) dirtyFiles.push(line.slice(0, 140));
      }
    }
    return {
      ok: true,
      branch,
      head: headOut.trim(),
      dirty,
      untracked,
      dirty_files: dirtyFiles,
      ahead,
      behind,
    };
  } catch {
    return { ok: false };
  }
}

export class TaskBoardStore {
  constructor(dataDir = defaultDataDir()) {
    this.dataDir = resolve(dataDir);
    this.dbPath = join(this.dataDir, 'tasks.json');
    this.tasksRoot = join(this.dataDir, 'tasks');
    mkdirSync(this.tasksRoot, { recursive: true });
  }

  _taskDir(id) {
    const safeId = sanitizeId(id);
    return join(this.tasksRoot, safeId);
  }

  _taskPaths(id) {
    const dir = this._taskDir(id);
    return {
      dir,
      taskMdPath: join(dir, 'TASK.md'),
      logPath: join(dir, 'progress.log'),
    };
  }

  _loadDb() {
    if (!existsSync(this.dbPath)) {
      return { seq: 0, tasks: {} };
    }
    try {
      const parsed = JSON.parse(readFileSync(this.dbPath, 'utf8'));
      return {
        seq: Number.isInteger(parsed.seq) ? parsed.seq : 0,
        tasks: parsed.tasks && typeof parsed.tasks === 'object' ? parsed.tasks : {},
      };
    } catch {
      return { seq: 0, tasks: {} };
    }
  }

  _saveDb(db) {
    atomicWrite(this.dbPath, JSON.stringify(db, null, 2) + '\n');
  }

  _nextId(db) {
    let seq = db.seq;
    let candidate = '';
    do {
      seq += 1;
      candidate = `T${String(seq).padStart(3, '0')}`;
    } while (db.tasks[candidate]);
    db.seq = seq;
    return candidate;
  }

  _writeTaskMarkdown(task) {
    const { taskMdPath } = this._taskPaths(task.id);
    atomicWrite(taskMdPath, renderTaskMarkdown(task));
  }

  _appendLog(id, level, message) {
    const cleanMsg = sanitizeString(message, 600).replace(/\n+/g, ' ');
    if (!cleanMsg) return;
    const upper = sanitizeString(level, 16).toUpperCase();
    const safeLevel = VALID_LEVELS.includes(upper) ? upper : 'INFO';
    const { dir, logPath } = this._taskPaths(id);
    mkdirSync(dir, { recursive: true });
    appendFileSync(logPath, `[${shortClock()}] ${safeLevel.padEnd(8, ' ')} ${cleanMsg}\n`, 'utf8');
  }

  readRecentLogs(id, limit = 40) {
    const { logPath } = this._taskPaths(id);
    if (!existsSync(logPath)) return [];
    const lines = readFileSync(logPath, 'utf8').replace(/\r\n/g, '\n').split('\n').filter(Boolean);
    return lines.slice(-Math.max(1, Math.min(limit, 200)));
  }

  listTasks({ includeArchived = false, repo = '' } = {}) {
    const db = this._loadDb();
    const repoFilter = sanitizeString(repo, 300).toLowerCase();
    return Object.values(db.tasks)
      .filter((t) => (includeArchived ? true : t.status !== 'archived'))
      .filter((t) => (!repoFilter ? true : (t.repo || '').toLowerCase() === repoFilter))
      .sort((a, b) => {
        const weight = { blocked: 0, gate: 1, review: 2, running: 3, done: 4, archived: 5 };
        const diff = (weight[a.status] ?? 9) - (weight[b.status] ?? 9);
        if (diff !== 0) return diff;
        return (b.updated_at || '').localeCompare(a.updated_at || '');
      });
  }

  getTask(id) {
    const safeId = sanitizeId(id);
    const db = this._loadDb();
    return db.tasks[safeId] || null;
  }

  upsertTask(input) {
    const db = this._loadDb();
    const id = input.id ? sanitizeId(input.id) : this._nextId(db);
    const existing = db.tasks[id];
    const ts = nowIso();
    const { taskMdPath, logPath } = this._taskPaths(id);

    const status = input.status !== undefined
      ? normalizeStatus(input.status, existing?.status || 'gate')
      : (existing?.status || (input.gate ? 'gate' : 'running'));

    const mergedPrUrls = mergePrUrls(existing?.pr_urls, existing?.pr_url, input.pr_urls, input.pr_url);
    const latestPrUrl = input.pr_url !== undefined
      ? sanitizeString(input.pr_url, 300)
      : (mergedPrUrls[mergedPrUrls.length - 1] || existing?.pr_url || '');

    const next = {
      id,
      title: input.title !== undefined ? sanitizeString(input.title, 160) : (existing?.title || id),
      goal: input.goal !== undefined ? sanitizeString(input.goal, 1200) : (existing?.goal || ''),
      acceptance: input.acceptance !== undefined ? sanitizeString(input.acceptance, 1200) : (existing?.acceptance || ''),
      status,
      phase: input.phase !== undefined ? sanitizeString(input.phase, 80) : (existing?.phase || ''),
      repo: input.repo !== undefined ? sanitizeString(input.repo, 400) : (existing?.repo || ''),
      worktree: input.worktree !== undefined ? sanitizeString(input.worktree, 400) : (existing?.worktree || ''),
      branch: input.branch !== undefined ? sanitizeString(input.branch, 120) : (existing?.branch || ''),
      role: input.role !== undefined ? sanitizeString(input.role, 40) : (existing?.role || ''),
      model: input.model !== undefined ? sanitizeString(input.model, 80) : (existing?.model || ''),
      job_id: input.job_id !== undefined ? sanitizeString(input.job_id, 80) : (existing?.job_id || ''),
      session_id: input.session_id !== undefined ? sanitizeString(input.session_id, 100) : (existing?.session_id || ''),
      pr_url: latestPrUrl,
      pr_urls: mergedPrUrls,
      release_tag: input.release_tag !== undefined ? sanitizeString(input.release_tag, 80) : (existing?.release_tag || ''),
      ci_status: input.ci_status !== undefined ? sanitizeString(input.ci_status, 40) : (existing?.ci_status || ''),
      done_summary: input.done_summary !== undefined ? sanitizeString(input.done_summary, 1000) : (existing?.done_summary || ''),
      next_step: input.next_step !== undefined ? sanitizeString(input.next_step, 1000) : (existing?.next_step || ''),
      blocker: input.blocker !== undefined ? sanitizeString(input.blocker, 1000) : (existing?.blocker || ''),
      changed_files: sanitizeFiles(input.changed_files) ?? existing?.changed_files ?? [],
      gate: input.gate !== undefined ? normalizeGate(input.gate) : (existing?.gate ?? null),
      decisions: existing?.decisions || [],
      created_at: existing?.created_at || ts,
      updated_at: ts,
      task_md_path: taskMdPath,
      log_path: logPath,
    };

    if (!next.title) {
      next.title = id;
    }

    db.tasks[id] = next;
    this._saveDb(db);
    this._writeTaskMarkdown(next);

    if (input.log_entry) {
      this._appendLog(id, input.log_level || (existing ? 'INFO' : 'START'), input.log_entry);
    } else if (!existing) {
      this._appendLog(id, 'START', `创建任务：${next.title}`);
    }

    return next;
  }

  appendLog(id, { level = 'INFO', message, phase, status }) {
    const safeId = sanitizeId(id);
    const db = this._loadDb();
    const task = db.tasks[safeId];
    if (!task) {
      throw new Error(`Task not found: ${safeId}`);
    }
    this._appendLog(safeId, level, message);
    let changed = false;
    if (phase !== undefined) {
      task.phase = sanitizeString(phase, 80);
      changed = true;
    }
    if (status !== undefined) {
      task.status = normalizeStatus(status, task.status);
      changed = true;
    }
    task.updated_at = nowIso();
    if (changed || true) {
      this._saveDb(db);
      this._writeTaskMarkdown(task);
    }
    return task;
  }

  recordDecision(id, { option_id = '', note = '' } = {}) {
    const safeId = sanitizeId(id);
    const db = this._loadDb();
    const task = db.tasks[safeId];
    if (!task) {
      throw new Error(`Task not found: ${safeId}`);
    }
    const cleanNote = sanitizeString(note, 1000);
    const gate = task.gate;
    const picked = gate?.options?.find((opt) => opt.id === option_id) || null;
    const label = picked ? picked.label : (cleanNote ? '自定义回复' : '继续推进');
    const baseMsg = picked ? picked.message : (cleanNote || '继续推进当前任务');
    const fullReply = picked && cleanNote
      ? `[看板决策 ${task.id}] ${baseMsg}\n补充说明：${cleanNote}`
      : `[看板决策 ${task.id}] ${baseMsg}`;

    const entry = {
      at: nowIso(),
      gate_title: gate?.title || '',
      option_id: picked?.id || (option_id ? sanitizeString(option_id, 40) : 'custom'),
      label,
      message: baseMsg,
      note: cleanNote,
    };

    task.decisions = [...(task.decisions || []).slice(-19), entry];
    task.gate = null;
    if (task.status === 'gate' || task.status === 'blocked') {
      task.status = 'running';
    }
    if (task.blocker && picked?.style !== 'danger') {
      task.blocker = '';
    }
    task.updated_at = entry.at;

    this._saveDb(db);
    this._writeTaskMarkdown(task);
    this._appendLog(safeId, 'DECISION', `${label}${cleanNote ? ` (${cleanNote})` : ''}`);

    return { task, decision: entry, replyText: fullReply };
  }

  setTaskStatus(id, { status, clearGate = false, blocker } = {}) {
    const safeId = sanitizeId(id);
    const db = this._loadDb();
    const task = db.tasks[safeId];
    if (!task) {
      throw new Error(`Task not found: ${safeId}`);
    }
    if (status === 'delete') {
      delete db.tasks[safeId];
      this._saveDb(db);
      rmSync(this._taskDir(safeId), { recursive: true, force: true });
      return null;
    }
    task.status = normalizeStatus(status, task.status);
    if (clearGate) {
      task.gate = null;
    }
    if (blocker !== undefined) {
      task.blocker = sanitizeString(blocker, 1000);
    }
    task.updated_at = nowIso();
    this._saveDb(db);
    this._writeTaskMarkdown(task);
    this._appendLog(safeId, task.status === 'done' ? 'DONE' : 'INFO', `状态切换为 ${task.status}`);
    return task;
  }

  async snapshot({ includeArchived = false, repo = '' } = {}) {
    const tasks = this.listTasks({ includeArchived, repo });
    const enriched = await Promise.all(
      tasks.map(async (task) => {
        const git = await inspectGitWorktree(task.worktree || task.repo);
        const recent_logs = this.readRecentLogs(task.id, 30);
        return {
          ...task,
          git,
          recent_logs,
          takeover_cmd: buildTakeoverCommand(task),
        };
      }),
    );
    const counts = { gate: 0, running: 0, blocked: 0, review: 0, done: 0, archived: 0 };
    for (const t of this.listTasks({ includeArchived: true })) {
      counts[t.status] = (counts[t.status] || 0) + 1;
    }
    return {
      generated_at: nowIso(),
      data_dir: this.dataDir,
      counts,
      tasks: enriched,
    };
  }
}
