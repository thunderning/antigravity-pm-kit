#!/usr/bin/env node
import { copyFileSync, existsSync, readFileSync, renameSync, writeFileSync } from 'node:fs';
import { homedir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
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
  'PM门禁V2：主模型任薄层PM（交互/决策/联网/高危终验及单步微任务）；≥2步探索、查日志、脚本/文档与需验证修改一律打包外派Codex。dsh_run必传role_id/role/permission_mode/reasoning_effort。四门禁：1)research(luna,high)或debugger(astra,high)摸底起草3-5行方案，PM审定等确认；2)coder(astra,high)隔离worktree阶段闭环并回300-600字摘要；3)research(luna,high,new_session)双维审查(高危加astra复核)，2轮熔断，仅高危项PM抽检；4)CI全绿等确认(客户端先推测试包)后，一单交tester合并验证并清worktree。';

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

export function resolveWindowsNativeCodexExe({
  platform = process.platform,
  arch = process.arch,
  env = process.env,
} = {}) {
  if (platform !== 'win32') return '';
  const pkg = arch === 'arm64' ? 'codex-win32-arm64' : 'codex-win32-x64';
  const triple = arch === 'arm64' ? 'aarch64-pc-windows-msvc' : 'x86_64-pc-windows-msvc';
  const roots = new Set();

  const pathVar = String(env.PATH || env.Path || '');
  for (const rawEntry of pathVar.split(';')) {
    const dir = rawEntry.trim().replace(/^["']|["']$/g, '');
    if (!dir) continue;
    if (existsSync(join(dir, 'codex.cmd')) || existsSync(join(dir, 'codex.exe'))) {
      roots.add(dir);
    }
  }
  if (env.APPDATA) roots.add(join(env.APPDATA, 'npm'));
  if (env.LOCALAPPDATA) roots.add(join(env.LOCALAPPDATA, 'pnpm'));

  for (const root of roots) {
    const candidates = [
      join(root, 'node_modules', '@openai', 'codex', 'node_modules', '@openai', pkg, 'vendor', triple, 'bin', 'codex.exe'),
      join(root, 'node_modules', '@openai', pkg, 'vendor', triple, 'bin', 'codex.exe'),
      join(root, 'node_modules', '@openai', 'codex', 'vendor', triple, 'bin', 'codex.exe'),
    ];
    for (const candidate of candidates) {
      if (existsSync(candidate)) return resolve(candidate);
    }
  }
  return '';
}

function shouldUpdateCodexPath(currentValue, detectedExe) {
  if (!detectedExe) return false;
  const cur = String(currentValue || '').trim();
  if (!cur) return true;
  if (/\.(cmd|bat)$/i.test(cur)) return true;
  if (!existsSync(cur)) return true;
  return false;
}

export function syncBeautifyConfig({
  configDir = join(homedir(), '.gemini', 'config', 'agy-beautify'),
  timeoutSec = RECOMMENDED_TIMEOUT_SEC,
  reasoningEffort = RECOMMENDED_REASONING_EFFORT,
  rolePresets = RECOMMENDED_ROLE_PRESETS,
  customDirective = RECOMMENDED_CUSTOM_DIRECTIVE,
  codexCliPath,
  dryRun = false,
} = {}) {
  const dir = resolve(configDir);
  if (!existsSync(dir)) {
    return { found: false, configDir: dir, results: [] };
  }

  const clampedTimeout = Math.max(30, Math.min(900, Math.round(Number(timeoutSec) || RECOMMENDED_TIMEOUT_SEC)));
  const detectedCodexExe = codexCliPath !== undefined ? String(codexCliPath || '').trim() : resolveWindowsNativeCodexExe();
  const settingsPath = join(dir, 'settings.json');
  const statePath = join(dir, 'ext-subagent-state.json');

  const results = [];
  if (existsSync(settingsPath)) {
    const patch = {
      extSubagentReasoningEffort: reasoningEffort,
      extSubagentTimeoutSec: clampedTimeout,
      extSubagentRolePresets: rolePresets,
      extSubagentCustomDirective: customDirective,
    };
    try {
      const cur = JSON.parse(readFileSync(settingsPath, 'utf8'));
      if (shouldUpdateCodexPath(cur?.extSubagentCodexPath, detectedCodexExe)) {
        patch.extSubagentCodexPath = detectedCodexExe;
      }
    } catch {
      // Let syncJsonFile throw a clear parse error without overwriting
    }
    results.push(syncJsonFile(settingsPath, patch, { dryRun }));
  }
  if (existsSync(statePath)) {
    const patch = {
      reasoningEffort,
      timeoutSec: clampedTimeout,
      rolePresets,
      customDirective,
    };
    try {
      const cur = JSON.parse(readFileSync(statePath, 'utf8'));
      if (shouldUpdateCodexPath(cur?.codexCliPath, detectedCodexExe)) {
        patch.codexCliPath = detectedCodexExe;
      }
    } catch {
      // Let syncJsonFile throw a clear parse error without overwriting
    }
    results.push(syncJsonFile(statePath, patch, { dryRun }));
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
