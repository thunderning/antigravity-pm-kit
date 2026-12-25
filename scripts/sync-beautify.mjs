#!/usr/bin/env node
import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const RECOMMENDED_TIMEOUT_SEC = 540;
export const RECOMMENDED_REASONING_EFFORT = 'high';

export const RECOMMENDED_ROLE_PRESETS = [
  {
    id: 'research',
    name: '调研与双维审查',
    icon: '🔍',
    permissionMode: 'read-only',
    modelKey: 'codex-cli::gpt-6-luna',
  },
  {
    id: 'coder',
    name: '主力开发工程师',
    icon: '🛠️',
    permissionMode: 'workspace-write',
    modelKey: 'codex-cli::gpt-6.3-astra',
  },
  {
    id: 'debugger',
    name: '根因排错架构师',
    icon: '🧠',
    permissionMode: 'read-only',
    modelKey: 'codex-cli::gpt-6.3-astra',
  },
  {
    id: 'tester',
    name: '单测与门禁执行',
    icon: '🧪',
    permissionMode: 'workspace-write',
    modelKey: 'codex-cli::gpt-6-luna',
  },
];

export const RECOMMENDED_CUSTOM_DIRECTIVE =
  'PM门禁分工：主模型任PM（摸底拆解、UI把关、抽检终验，不跳过确认）。派发dsh_run务必显式传role_id/role/permission_mode/reasoning_effort（coder/debugger与深度调研/PR审查用high；泛读与常规tester用medium）。四门禁：1)先发3-5行方案等确认再派coder；2)coder(astra)在独立worktree实现并跑本地校验回传简短交付单；3)research(luna,只读)单轮双维审查，失败派debugger(astra)定位，2轮熔断；4)审查与CI全绿后等用户确认（客户端先推测试包实测）再合并并清worktree。纯问答/小改走轻流。';

function atomicWriteJson(filePath, data) {
  const tmpPath = `${filePath}.pm-kit.tmp`;
  writeFileSync(tmpPath, `${JSON.stringify(data, null, 2)}\n`, 'utf8');
  renameSync(tmpPath, filePath);
}

function syncJsonFile(filePath, patch, { dryRun = false } = {}) {
  if (!existsSync(filePath)) {
    return { path: filePath, status: 'missing', changed: false };
  }
  const raw = readFileSync(filePath, 'utf8');
  const current = JSON.parse(raw);
  if (!current || typeof current !== 'object' || Array.isArray(current)) {
    throw new Error(`Expected JSON object in ${filePath}`);
  }
  const next = { ...current };
  let changed = false;
  for (const [key, value] of Object.entries(patch)) {
    if (JSON.stringify(current[key]) !== JSON.stringify(value)) {
      next[key] = value;
      changed = true;
    }
  }
  if (!changed) {
    return { path: filePath, status: 'up-to-date', changed: false };
  }
  if (!dryRun) {
    copyFileSync(filePath, `${filePath}.pm-kit.bak`);
    atomicWriteJson(filePath, next);
  }
  return { path: filePath, status: dryRun ? 'would-update' : 'updated', changed: true };
}

export function syncBeautifyConfig({
  configDir = join(homedir(), '.gemini', 'config', 'agy-beautify'),
  timeoutSec = RECOMMENDED_TIMEOUT_SEC,
  reasoningEffort = RECOMMENDED_REASONING_EFFORT,
  rolePresets = RECOMMENDED_ROLE_PRESETS,
  customDirective = RECOMMENDED_CUSTOM_DIRECTIVE,
  dryRun = false,
} = {}) {
  const dir = resolve(configDir);
  if (!existsSync(dir)) {
    return { found: false, configDir: dir, results: [] };
  }

  const clampedTimeout = Math.max(30, Math.min(900, Math.round(Number(timeoutSec) || RECOMMENDED_TIMEOUT_SEC)));
  const settingsPath = join(dir, 'settings.json');
  const statePath = join(dir, 'ext-subagent-state.json');

  const results = [];
  if (existsSync(settingsPath)) {
    results.push(
      syncJsonFile(
        settingsPath,
        {
          extSubagentReasoningEffort: reasoningEffort,
          extSubagentTimeoutSec: clampedTimeout,
          extSubagentRolePresets: rolePresets,
          extSubagentCustomDirective: customDirective,
        },
        { dryRun },
      ),
    );
  }
  if (existsSync(statePath)) {
    results.push(
      syncJsonFile(
        statePath,
        {
          reasoningEffort,
          timeoutSec: clampedTimeout,
          rolePresets,
          customDirective,
        },
        { dryRun },
      ),
    );
  }

  return { found: results.length > 0, configDir: dir, results };
}

function parseArgs(argv) {
  const opts = {};
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--config-dir' && argv[i + 1]) {
      opts.configDir = argv[++i];
    } else if (arg === '--timeout' && argv[i + 1]) {
      opts.timeoutSec = Number(argv[++i]);
    } else if (arg === '--effort' && argv[i + 1]) {
      opts.reasoningEffort = argv[++i];
    } else if (arg === '--dry-run') {
      opts.dryRun = true;
    } else if (arg === '-h' || arg === '--help') {
      console.log('Usage: node scripts/sync-beautify.mjs [--config-dir DIR] [--timeout SEC] [--effort LEVEL] [--dry-run]');
      process.exit(0);
    } else {
      throw new Error(`Unknown argument: ${arg}`);
    }
  }
  return opts;
}

const isMain = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  const opts = parseArgs(process.argv.slice(2));
  const summary = syncBeautifyConfig(opts);
  if (!summary.found) {
    console.log(`[sync-beautify] 未检测到 AGY Beautify 配置目录 (${summary.configDir})，已跳过。`);
  } else {
    for (const r of summary.results) {
      console.log(`[sync-beautify] ${r.status}: ${r.path}`);
    }
  }
}
