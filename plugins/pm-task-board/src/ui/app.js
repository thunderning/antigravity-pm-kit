import {
  App,
  applyDocumentTheme,
  applyHostFonts,
  applyHostStyleVariables,
} from '@modelcontextprotocol/ext-apps';
import { z } from 'zod';

const STATUS_META = {
  gate: { label: '待确认', col: 'gate' },
  running: { label: '进行中', col: 'running' },
  blocked: { label: '卡点阻塞', col: 'blocked' },
  review: { label: '待验收', col: 'review' },
  done: { label: '已完成', col: 'review' },
  archived: { label: '已归档', col: 'review' },
};

const FILTER_DEFS = [
  { key: 'all', label: '全部' },
  { key: 'attention', label: '待处理' },
  { key: 'running', label: '进行中' },
  { key: 'done', label: '已完成' },
];

const MILESTONE_LABELS = ['方案', '开发', '审查/CI', '验收/合并'];

const state = {
  snapshot: null,
  filter: 'all',
  includeArchived: false,
  expanded: new Set(),
  expandedDirty: new Set(),
  openSections: new Set(),
  prevStatus: new Map(),
  drafts: new Map(),
  focusTaskId: '',
  canMessage: false,
  canOpenLinks: false,
  busyTaskIds: new Set(),
  pollTimer: null,
  isPolling: false,
};

const app = new App({ name: 'PM Task Board', version: '0.1.0' }, {});

const $ = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;')
    .replace(/'/g, '&#39;');
}

function showToast(msg, kind = 'ok') {
  const el = $('toast');
  if (!el) return;
  el.textContent = msg;
  el.className = `toast ${kind}`;
  clearTimeout(showToast._timer);
  showToast._timer = setTimeout(() => {
    el.classList.add('hidden');
  }, 3200);
}

function encodePathSegments(pathStr) {
  return pathStr
    .split('/')
    .map((seg, idx) => (idx === 0 && /^[A-Za-z]:$/.test(seg) ? seg : encodeURIComponent(seg)))
    .join('/');
}

function toFileUri(rawPath) {
  const clean = String(rawPath || '').trim().replace(/\\/g, '/');
  if (!clean) return '';
  if (/^file:\/\//i.test(clean)) return clean;
  if (/^[A-Za-z]:\//.test(clean)) return `file:///${encodePathSegments(clean)}`;
  if (clean.startsWith('/')) return `file://${encodePathSegments(clean)}`;
  return '';
}

function relativeTime(iso) {
  if (!iso) return '';
  const diffSec = Math.max(0, Math.floor((Date.now() - Date.parse(iso)) / 1000));
  if (diffSec < 60) return '刚刚';
  if (diffSec < 3600) return `${Math.floor(diffSec / 60)}m 前`;
  if (diffSec < 86400) return `${Math.floor(diffSec / 3600)}h 前`;
  return `${Math.floor(diffSec / 86400)}d 前`;
}

function isWideKanban() {
  return window.innerWidth >= 880 && state.filter === 'all';
}

function needsAttention(task) {
  return Boolean(task.gate) || task.status === 'gate' || task.status === 'blocked' || task.status === 'review';
}

function isTypingInBoard() {
  const active = document.activeElement;
  return Boolean(active && (active.tagName === 'INPUT' || active.tagName === 'TEXTAREA'));
}

async function copyText(text) {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    return false;
  }
}

function applyTheme(ctx) {
  if (!ctx) return;
  if (ctx.theme) applyDocumentTheme(ctx.theme);
  if (ctx.styles?.variables) applyHostStyleVariables(ctx.styles.variables);
  if (ctx.styles?.css?.fonts) applyHostFonts(ctx.styles.css.fonts);
}

function applySnapshot(snap, { focusTaskId = '' } = {}) {
  if (!snap || !Array.isArray(snap.tasks)) return;
  for (const t of snap.tasks) {
    const prev = state.prevStatus.get(t.id);
    if (prev && prev !== t.status && (t.status === 'done' || t.status === 'archived')) {
      state.expanded.delete(t.id);
    }
    state.prevStatus.set(t.id, t.status);
  }
  state.snapshot = snap;
  if (focusTaskId) {
    state.focusTaskId = focusTaskId;
    const target = snap.tasks.find((t) => t.id === focusTaskId);
    if (target && target.status !== 'done' && target.status !== 'archived') {
      state.expanded.add(focusTaskId);
    }
  }
  render();
}

async function refreshSnapshot({ silent = false } = {}) {
  if (state.isPolling) return;
  if (silent && isTypingInBoard()) return;
  state.isPolling = true;
  const dot = $('live-dot');
  if (dot) dot.classList.add('syncing');
  try {
    const res = await app.callServerTool({
      name: 'board_app_snapshot',
      arguments: { include_archived: state.includeArchived },
    });
    if (res?.structuredContent) {
      applySnapshot(res.structuredContent);
    }
  } catch (err) {
    if (!silent) showToast(`刷新失败: ${err?.message || err}`, 'err');
  } finally {
    state.isPolling = false;
    if (dot) dot.classList.remove('syncing');
  }
}

async function sendToConversation(text) {
  if (!state.canMessage) {
    const copied = await copyText(text);
    showToast(copied ? '全局视图不支持直发对话，已复制指令，请切回对话粘贴' : '已落盘决策，请切回对话发送回复', 'ok');
    return false;
  }
  try {
    const res = await app.sendMessage({
      role: 'user',
      content: [{ type: 'text', text }],
    });
    if (res?.isError) {
      const copied = await copyText(text);
      showToast(copied ? '宿主拒绝发送消息，已复制指令到剪贴板' : '宿主拒绝发送消息', 'err');
      return false;
    }
    return true;
  } catch (err) {
    const copied = await copyText(text);
    showToast(copied ? `发送失败，已复制指令: ${err?.message || ''}` : `发送失败: ${err?.message || err}`, 'err');
    return false;
  }
}

async function handleDecision(taskId, optionId = '') {
  if (state.busyTaskIds.has(taskId)) return;
  const note = (state.drafts.get(taskId) || '').trim();
  if (!optionId && !note) {
    showToast('请输入回复内容或点击上方选项按钮', 'err');
    return;
  }
  state.busyTaskIds.add(taskId);
  render();
  try {
    const res = await app.callServerTool({
      name: 'board_app_decide',
      arguments: { id: taskId, option_id: optionId, note },
    });
    const payload = res?.structuredContent;
    state.drafts.delete(taskId);
    if (payload?.snapshot) {
      applySnapshot(payload.snapshot);
    }
    const replyText = payload?.replyText || `[看板决策 ${taskId}] ${note || optionId}`;
    const sent = await sendToConversation(replyText);
    if (sent) {
      showToast(`已记录并回传决策 (${taskId})`, 'ok');
    }
  } catch (err) {
    showToast(`提交决策失败: ${err?.message || err}`, 'err');
  } finally {
    state.busyTaskIds.delete(taskId);
    render();
  }
}

async function handleStatusChange(taskId, status, clearGate = false) {
  try {
    const res = await app.callServerTool({
      name: 'board_app_set_status',
      arguments: { id: taskId, status, clear_gate: clearGate },
    });
    if (res?.structuredContent?.snapshot) {
      const filtered = state.includeArchived
        ? res.structuredContent.snapshot
        : {
            ...res.structuredContent.snapshot,
            tasks: res.structuredContent.snapshot.tasks.filter((t) => t.status !== 'archived'),
          };
      applySnapshot(filtered);
    }
    showToast(status === 'delete' ? `已删除 ${taskId}` : `已更新 ${taskId} 状态为 ${status}`, 'ok');
  } catch (err) {
    showToast(`更新状态失败: ${err?.message || err}`, 'err');
  }
}

async function handleOpenFile(filePath) {
  const uri = toFileUri(filePath);
  if (!uri) {
    showToast('无效文件路径', 'err');
    return;
  }
  try {
    const res = await app.request(
      {
        method: 'com.google.antigravity/toggle-aux-pane',
        params: { tabType: 'fileView', uri },
      },
      z.object({ isError: z.boolean().optional() }).passthrough(),
    );
    if (res?.isError) {
      const copied = await copyText(filePath);
      showToast(copied ? '当前视图不支持侧边打开文件，已复制路径' : '当前视图不支持侧边打开文件', 'err');
    }
  } catch {
    const copied = await copyText(filePath);
    showToast(copied ? '已复制文件路径' : filePath, 'ok');
  }
}

async function handleOpenExternalUrl(url) {
  if (!/^https?:\/\//i.test(url)) return;
  try {
    await app.openLink({ url });
  } catch {
    const copied = await copyText(url);
    showToast(copied ? '已复制链接' : url, 'ok');
  }
}

function renderFilterBar(tasks) {
  const counts = {
    all: tasks.length,
    attention: tasks.filter(needsAttention).length,
    running: tasks.filter((t) => t.status === 'running').length,
    done: tasks.filter((t) => t.status === 'done').length,
  };

  const pill = $('attention-pill');
  if (pill) {
    if (counts.attention > 0) {
      pill.textContent = `${counts.attention} 待你处理`;
      pill.classList.remove('hidden');
    } else {
      pill.classList.add('hidden');
    }
  }

  $('filterbar').innerHTML = FILTER_DEFS.map((f) => {
    const active = state.filter === f.key ? 'active' : '';
    const count = counts[f.key] ?? 0;
    const attn = f.key === 'attention' && count > 0 ? 'has-attention' : '';
    return `<button class="filter-chip ${active} ${attn}" data-filter="${f.key}">${f.label}<span class="filter-count">${count}</span></button>`;
  }).join('');
}

function formatPrLabel(url, index) {
  const m = String(url || '').match(/\/pull\/(\d+)/i);
  return m ? `PR #${m[1]}` : `PR ${index + 1}`;
}

function inferMilestone(task) {
  if (task.status === 'done' || task.status === 'archived') {
    return { step: 4, allDone: true, blocked: false };
  }
  const phase = String(task.phase || '');
  const m = phase.match(/([1-4])\s*\/\s*4/);
  let step = m ? Number(m[1]) : 0;
  if (!step) {
    if (task.status === 'review' || /合并|验收|推送|测试包/i.test(phase)) step = 4;
    else if (/审查|CI|review/i.test(phase) || task.pr_url) step = 3;
    else if (task.status === 'running' || /实现|开发|修复|coder|worktree/i.test(phase)) step = 2;
    else step = 1;
  }
  return { step, allDone: false, blocked: task.status === 'blocked' };
}

function renderMilestoneBar(task) {
  const { step, allDone, blocked } = inferMilestone(task);
  const segs = MILESTONE_LABELS.map((label, idx) => {
    const n = idx + 1;
    let cls = 'pending';
    if (allDone || n < step) cls = 'done';
    else if (n === step) cls = blocked ? 'blocked' : 'active';
    return `<div class="ms-step ${cls}"><span class="ms-bar"></span><span class="ms-lbl">${label}</span></div>`;
  }).join('');
  return `<div class="milestone-bar" aria-label="阶段进度">${segs}</div>`;
}

function renderCard(task) {
  const meta = STATUS_META[task.status] || { label: task.status };
  const isFinished = task.status === 'done' || task.status === 'archived';
  const expanded = state.expanded.has(task.id);
  const dirtyOpen = state.expandedDirty.has(task.id);
  const busy = state.busyTaskIds.has(task.id);
  const draft = state.drafts.get(task.id) || '';

  const chips = [];
  if (task.role || task.model) {
    chips.push(`<span class="meta-chip">${escapeHtml([task.role, task.model].filter(Boolean).join(' · '))}</span>`);
  }
  if (task.git?.ok) {
    const gitBranch = task.git.branch || task.branch || 'detached';
    const gitState = task.git.dirty > 0 ? `${task.git.dirty} dirty` : 'clean';
    const cls = task.git.dirty > 0 ? 'dirty' : 'clean';
    const text = `${gitBranch}${task.git.head ? ` @${task.git.head}` : ''} · ${gitState}`;
    if (task.git.dirty > 0 && task.git.dirty_files?.length) {
      chips.push(`<button class="meta-chip meta-btn ${cls}" data-action="toggle-dirty" data-task="${escapeHtml(task.id)}" title="点击查看脏文件列表">${escapeHtml(text)} ${dirtyOpen ? '▴' : '▾'}</button>`);
    } else {
      chips.push(`<span class="meta-chip ${cls}">${escapeHtml(text)}</span>`);
    }
  } else if (task.branch) {
    chips.push(`<span class="meta-chip">${escapeHtml(task.branch)}</span>`);
  }
  if (task.ci_status) {
    chips.push(`<span class="meta-chip">CI: ${escapeHtml(task.ci_status)}</span>`);
  }
  const prUrls = Array.isArray(task.pr_urls) && task.pr_urls.length
    ? task.pr_urls
    : (task.pr_url ? [task.pr_url] : []);
  prUrls.forEach((url, idx) => {
    chips.push(`<span class="meta-chip meta-link" data-action="open-url" data-url="${escapeHtml(url)}" title="${escapeHtml(url)}">${escapeHtml(formatPrLabel(url, idx))}</span>`);
  });
  if (task.release_tag) {
    chips.push(`<span class="meta-chip release-chip" title="最近构建/发布标识">${escapeHtml(task.release_tag)}</span>`);
  }

  let dirtyBoxHtml = '';
  if (dirtyOpen && task.git?.dirty_files?.length) {
    const extra = task.git.dirty > task.git.dirty_files.length
      ? `<div class="dirty-more">… 还有 ${task.git.dirty - task.git.dirty_files.length} 个文件</div>`
      : '';
    dirtyBoxHtml = `
      <div class="dirty-box">
        ${task.git.dirty_files.map((line) => `<div class="dirty-line">${escapeHtml(line)}</div>`).join('')}
        ${extra}
      </div>`;
  }

  const summaryLines = [];
  if (task.done_summary) {
    const clampCls = isFinished && !expanded ? ' summary-clamped' : '';
    summaryLines.push(`<div class="summary-line${clampCls}"><strong>已完成：</strong>${escapeHtml(task.done_summary)}</div>`);
  }
  if (task.next_step && !isFinished) {
    summaryLines.push(`<div class="summary-line"><strong>下一步：</strong>${escapeHtml(task.next_step)}</div>`);
  }
  if (task.blocker) {
    summaryLines.push(`<div class="summary-line blocker"><strong>卡点：</strong>${escapeHtml(task.blocker)}</div>`);
  }

  let gateHtml = '';
  if (task.gate) {
    const buttons = (task.gate.options || []).map((opt) => {
      const btnCls = opt.style === 'primary' ? 'btn-primary' : (opt.style === 'danger' ? 'btn-danger' : 'btn-secondary');
      return `<button class="btn ${btnCls} btn-sm" data-action="decide" data-task="${escapeHtml(task.id)}" data-option="${escapeHtml(opt.id)}" ${busy ? 'disabled' : ''}>${escapeHtml(opt.label)}</button>`;
    }).join('');
    const customInput = task.gate.allow_custom_reply !== false
      ? `<div class="gate-custom">
           <input class="input" type="text" data-draft-task="${escapeHtml(task.id)}" value="${escapeHtml(draft)}" placeholder="补充说明或直接输入自定义回复..." ${busy ? 'disabled' : ''} />
           <button class="btn btn-secondary btn-sm" data-action="decide-custom" data-task="${escapeHtml(task.id)}" ${busy ? 'disabled' : ''}>发送</button>
         </div>`
      : '';
    const hint = state.canMessage
      ? '点击选项将同步写入 TASK.md 并直接回复当前对话'
      : '全局视图：点击将落盘到 TASK.md 并复制指令，切回对话粘贴即可';
    gateHtml = `
      <div class="gate-box">
        <div class="gate-title">
          <span>⚡ ${escapeHtml(task.gate.title)}</span>
          <span class="time-label">${escapeHtml(relativeTime(task.gate.created_at))}</span>
        </div>
        ${task.gate.prompt ? `<div class="gate-prompt">${escapeHtml(task.gate.prompt)}</div>` : ''}
        ${buttons ? `<div class="gate-options">${buttons}</div>` : ''}
        ${customInput}
        <div class="gate-hint">${escapeHtml(hint)}</div>
      </div>`;
  }

  let detailsHtml = '';
  if (expanded) {
    const goalKey = `${task.id}:goal`;
    const decKey = `${task.id}:decisions`;
    const goalOpen = state.openSections.has(goalKey);
    const decOpen = state.openSections.has(decKey);

    const filesHtml = (task.changed_files || []).length
      ? `<div>
           <div class="detail-section-title">关联文件（点击侧边打开）</div>
           <div class="file-list">
             ${task.changed_files.map((f) => `<button class="file-pill" data-action="open-file" data-path="${escapeHtml(f)}">${escapeHtml(f.split(/[\\/]/).slice(-2).join('/'))}</button>`).join('')}
           </div>
         </div>`
      : '';

    const logsHtml = (task.recent_logs || []).length
      ? `<div>
           <div class="detail-section-title">最近进度流 (progress.log)</div>
           <div class="log-box">
             ${task.recent_logs.slice(-20).map((line) => {
               const m = line.match(/\]\s+([A-Z]+)/);
               const lvl = m ? `lvl-${m[1]}` : '';
               return `<div class="log-line ${lvl}">${escapeHtml(line)}</div>`;
             }).join('')}
           </div>
         </div>`
      : '';

    const goalSection = (task.goal || task.acceptance)
      ? `<div class="sub-section">
           <button class="sub-toggle" data-action="toggle-section" data-section="${escapeHtml(goalKey)}">${goalOpen ? '▾' : '▸'} 目标与验收标准</button>
           ${goalOpen
             ? `<div class="sub-body">
                  ${task.goal ? `<div class="summary-line"><strong>目标：</strong>${escapeHtml(task.goal)}</div>` : ''}
                  ${task.acceptance ? `<div class="summary-line"><strong>验收标准：</strong>${escapeHtml(task.acceptance)}</div>` : ''}
                </div>`
             : ''}
         </div>`
      : '';

    const decisionsHtml = (task.decisions || []).length
      ? `<div class="sub-section">
           <button class="sub-toggle" data-action="toggle-section" data-section="${escapeHtml(decKey)}">${decOpen ? '▾' : '▸'} 历史决策 (${task.decisions.length})</button>
           ${decOpen
             ? `<div class="decision-list sub-body">
                  ${task.decisions.slice(-5).reverse().map((d) => `<div>• [${escapeHtml(relativeTime(d.at))}] <strong>${escapeHtml(d.label)}</strong>${d.note ? ` — ${escapeHtml(d.note)}` : ''}</div>`).join('')}
                </div>`
             : ''}
         </div>`
      : '';

    detailsHtml = `
      <div class="details-box">
        ${task.worktree ? `<div class="summary-line"><strong>Worktree：</strong><code>${escapeHtml(task.worktree)}</code></div>` : ''}
        ${filesHtml}
        ${logsHtml}
        ${goalSection}
        ${decisionsHtml}
      </div>`;
  }

  const cardClasses = [
    'task-card',
    `status-${task.status}`,
    task.gate ? 'has-gate' : '',
    isFinished && !expanded ? 'compact-done' : '',
    state.focusTaskId === task.id && !isFinished ? 'focused' : '',
  ].filter(Boolean).join(' ');

  return `
    <article class="${cardClasses}" data-card-id="${escapeHtml(task.id)}">
      <div class="card-head">
        <div class="card-title-wrap">
          <div class="card-id-row">
            <span class="task-id">${escapeHtml(task.id)}</span>
            <span class="badge badge-${escapeHtml(task.status)}">${escapeHtml(meta.label)}</span>
            ${task.phase ? `<span class="phase-tag">${escapeHtml(task.phase)}</span>` : ''}
          </div>
          <h2 class="card-title">${escapeHtml(task.title)}</h2>
        </div>
        <span class="time-label" title="${escapeHtml(task.updated_at)}">${escapeHtml(relativeTime(task.updated_at))}</span>
      </div>
      ${renderMilestoneBar(task)}
      ${chips.length ? `<div class="meta-row">${chips.join('')}</div>` : ''}
      ${dirtyBoxHtml}
      ${summaryLines.length ? `<div class="summary-lines">${summaryLines.join('')}</div>` : ''}
      ${gateHtml}
      ${detailsHtml}
      <div class="card-footer">
        <div class="footer-left">
          <button class="btn btn-ghost btn-sm" data-action="toggle-details" data-task="${escapeHtml(task.id)}">${expanded ? '收起详情' : '详情/日志'}</button>
          <button class="btn btn-ghost btn-sm" data-action="open-file" data-path="${escapeHtml(task.task_md_path)}" title="打开 TASK.md 交接单">TASK.md</button>
          ${!isFinished ? `<button class="btn btn-ghost btn-sm" data-action="copy-takeover" data-cmd="${escapeHtml(task.takeover_cmd || '')}" title="复制终端接管命令">复制接管</button>` : ''}
        </div>
        <div class="footer-right">
          ${!isFinished
            ? `<button class="btn btn-ghost btn-sm" data-action="resume-chat" data-task="${escapeHtml(task.id)}" title="让当前对话继续此任务">续跑</button>
               <button class="btn btn-ghost btn-sm" data-action="set-status" data-task="${escapeHtml(task.id)}" data-status="done">完成</button>`
            : ''}
          ${task.status !== 'archived'
            ? `<button class="btn btn-ghost btn-sm" data-action="set-status" data-task="${escapeHtml(task.id)}" data-status="archived">归档</button>`
            : `<button class="btn btn-danger btn-sm" data-action="set-status" data-task="${escapeHtml(task.id)}" data-status="delete">删除</button>`}
        </div>
      </div>
    </article>`;
}

function render() {
  const root = $('board-root');
  if (!state.snapshot) return;
  const allTasks = state.snapshot.tasks || [];
  renderFilterBar(allTasks);

  let visible = allTasks;
  if (state.filter === 'attention') {
    visible = allTasks.filter(needsAttention);
  } else if (state.filter !== 'all') {
    visible = allTasks.filter((t) => t.status === state.filter);
  }

  if (!visible.length) {
    root.innerHTML = `<div class="empty-state">当前筛选下暂无任务。<br/>点击右上角「+ 新建」或在对话中让主模型登记任务到看板。</div>`;
    return;
  }

  if (isWideKanban()) {
    const cols = [
      { key: 'gate', title: '待确认 (Gate)', items: visible.filter((t) => t.status === 'gate') },
      { key: 'running', title: '进行中 (Running)', items: visible.filter((t) => t.status === 'running') },
      { key: 'blocked', title: '卡点阻塞 (Blocked)', items: visible.filter((t) => t.status === 'blocked') },
      { key: 'review', title: '待验收 & 完成', items: visible.filter((t) => ['review', 'done', 'archived'].includes(t.status)) },
    ];
    root.innerHTML = `<div class="kanban-grid">${cols.map((c) => `
      <section class="kanban-col">
        <div class="kanban-col-head"><span>${c.title}</span><span>${c.items.length}</span></div>
        <div class="card-list">${c.items.length ? c.items.map(renderCard).join('') : '<div class="empty-state">空</div>'}</div>
      </section>`).join('')}</div>`;
  } else {
    root.innerHTML = `<div class="card-list">${visible.map(renderCard).join('')}</div>`;
  }
}

// Event delegation
document.addEventListener('input', (ev) => {
  const target = ev.target;
  if (target?.dataset?.draftTask) {
    state.drafts.set(target.dataset.draftTask, target.value);
  }
});

document.addEventListener('keydown', (ev) => {
  const target = ev.target;
  if (ev.key === 'Enter' && target?.dataset?.draftTask) {
    ev.preventDefault();
    handleDecision(target.dataset.draftTask, '');
  }
});

document.addEventListener('click', async (ev) => {
  const el = ev.target.closest('[data-action], [data-filter]');
  if (!el) return;

  if (el.dataset.filter) {
    state.filter = el.dataset.filter;
    render();
    return;
  }

  const action = el.dataset.action;
  const taskId = el.dataset.task;
  if (action === 'toggle-details' && taskId) {
    if (state.expanded.has(taskId)) state.expanded.delete(taskId);
    else state.expanded.add(taskId);
    render();
  } else if (action === 'toggle-dirty' && taskId) {
    if (state.expandedDirty.has(taskId)) state.expandedDirty.delete(taskId);
    else state.expandedDirty.add(taskId);
    render();
  } else if (action === 'toggle-section' && el.dataset.section) {
    const key = el.dataset.section;
    if (state.openSections.has(key)) state.openSections.delete(key);
    else state.openSections.add(key);
    render();
  } else if (action === 'decide' && taskId) {
    await handleDecision(taskId, el.dataset.option || '');
  } else if (action === 'decide-custom' && taskId) {
    await handleDecision(taskId, '');
  } else if (action === 'open-file' && el.dataset.path) {
    await handleOpenFile(el.dataset.path);
  } else if (action === 'open-url' && el.dataset.url) {
    await handleOpenExternalUrl(el.dataset.url);
  } else if (action === 'copy-takeover') {
    const cmd = el.dataset.cmd || '';
    const ok = await copyText(cmd);
    showToast(ok ? '已复制终端接管命令（codex resume / TASK.md）' : cmd, ok ? 'ok' : 'err');
  } else if (action === 'resume-chat' && taskId) {
    const t = state.snapshot?.tasks?.find((item) => item.id === taskId);
    const msg = t
      ? `[看板恢复 ${t.id}] 请读取任务交接单 ${t.task_md_path} 并核对工作区状态后继续推进：${t.title}`
      : `[看板恢复 ${taskId}] 请读取该任务交接单并继续推进`;
    const sent = await sendToConversation(msg);
    if (sent) showToast(`已请求当前对话续跑 ${taskId}`, 'ok');
  } else if (action === 'set-status' && taskId) {
    await handleStatusChange(taskId, el.dataset.status, el.dataset.status === 'done' || el.dataset.status === 'archived');
  }
});

$('btn-refresh').addEventListener('click', () => refreshSnapshot({ silent: false }));
$('chk-archived').addEventListener('change', (ev) => {
  state.includeArchived = Boolean(ev.target.checked);
  refreshSnapshot({ silent: false });
});

$('btn-new').addEventListener('click', () => {
  $('new-task-panel').classList.toggle('hidden');
  if (!$('new-task-panel').classList.contains('hidden')) {
    $('new-title').focus();
  }
});

$('btn-create-cancel').addEventListener('click', () => {
  $('new-task-panel').classList.add('hidden');
});

async function createTaskFromForm(sendAfter) {
  const title = $('new-title').value.trim();
  const goal = $('new-goal').value.trim();
  const repo = $('new-repo').value.trim();
  if (!title) {
    showToast('请先填写任务标题', 'err');
    return;
  }
  try {
    const res = await app.callServerTool({
      name: 'board_app_create_task',
      arguments: { title, goal, repo, status: 'gate' },
    });
    const created = res?.structuredContent?.task;
    if (res?.structuredContent?.snapshot) {
      applySnapshot(res.structuredContent.snapshot, { focusTaskId: created?.id || '' });
    }
    $('new-title').value = '';
    $('new-goal').value = '';
    $('new-task-panel').classList.add('hidden');
    if (sendAfter && created) {
      const sent = await sendToConversation(`[看板新任务 ${created.id}] ${created.title}${created.goal && created.goal !== created.title ? `\n目标：${created.goal}` : ''}\n请先按门禁 1 摸底并给出 3~5 行阶段拆解方案，同步更新看板。`);
      if (sent) showToast(`已创建并发送 ${created.id}`, 'ok');
    } else {
      showToast(`已创建任务 ${created?.id || ''}`, 'ok');
    }
  } catch (err) {
    showToast(`创建失败: ${err?.message || err}`, 'err');
  }
}

$('btn-create-save').addEventListener('click', () => createTaskFromForm(false));
$('btn-create-send').addEventListener('click', () => createTaskFromForm(true));

window.addEventListener('resize', () => render());

// Register handlers BEFORE connect() per MCP Apps spec
app.ontoolinput = () => {
  const dot = $('live-dot');
  if (dot) dot.classList.add('syncing');
};

app.ontoolresult = (result) => {
  const dot = $('live-dot');
  if (dot) dot.classList.remove('syncing');
  const sc = result?.structuredContent;
  if (sc && Array.isArray(sc.tasks)) {
    applySnapshot(sc, { focusTaskId: sc.focus_task_id || '' });
  } else {
    refreshSnapshot({ silent: true });
  }
};

app.onhostcontextchanged = (ctx) => {
  applyTheme(ctx);
};

async function boot() {
  try {
    await app.connect();
    applyTheme(app.getHostContext());
    const caps = app.getHostCapabilities() || {};
    state.canMessage = Boolean(caps.message);
    state.canOpenLinks = Boolean(caps.openLinks);

    $('surface-hint').textContent = state.canMessage
      ? '侧边联动模式 · 可一键点选回复对话'
      : '全局总览模式 · 决策实时写入 TASK.md';
    if (state.canMessage) {
      $('btn-create-send').classList.remove('hidden');
    }

    await refreshSnapshot({ silent: false });
    state.pollTimer = setInterval(() => {
      if (document.visibilityState === 'visible') {
        refreshSnapshot({ silent: true });
      }
    }, 4000);
  } catch (err) {
    $('board-root').innerHTML = `<div class="empty-state">无法连接 Antigravity MCP Apps 宿主：${escapeHtml(err?.message || err)}</div>`;
  }
}

boot();
