import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import {
  RECOMMENDED_CUSTOM_DIRECTIVE,
  RECOMMENDED_REASONING_EFFORT,
  RECOMMENDED_ROLE_PRESETS,
  RECOMMENDED_TIMEOUT_SEC,
  resolveWindowsNativeCodexExe,
  syncBeautifyConfig,
} from './sync-beautify.mjs';

test('skips cleanly when AGY Beautify directory does not exist', () => {
  const missing = join(tmpdir(), `pm-kit-missing-${Date.now()}`);
  const res = syncBeautifyConfig({ configDir: missing });
  assert.equal(res.found, false);
  assert.deepEqual(res.results, []);
});

test('updates only whitelisted keys, preserves user theme/proxy/sessions, creates backup, and is idempotent', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pm-kit-beautify-'));
  try {
    const settingsPath = join(dir, 'settings.json');
    const statePath = join(dir, 'ext-subagent-state.json');

    writeFileSync(
      settingsPath,
      JSON.stringify(
        {
          theme: 'liquid-glass',
          wallpaper: 'custom.png',
          proxyPort: 7897,
          extSubagentReasoningEffort: '',
          extSubagentTimeoutSec: 360,
          extSubagentRolePresets: [{ id: 'old' }],
          extSubagentCustomDirective: 'old',
        },
        null,
        2,
      ),
      'utf8',
    );
    writeFileSync(
      statePath,
      JSON.stringify(
        {
          version: 2,
          reasoningEffort: '',
          timeoutSec: 360,
          rolePresets: [],
          customDirective: 'old',
          conversations: { c1: { totalRuns: 42 } },
        },
        null,
        2,
      ),
      'utf8',
    );

    const first = syncBeautifyConfig({ configDir: dir, codexCliPath: '' });
    assert.equal(first.found, true);
    assert.equal(first.results.length, 2);
    assert.ok(first.results.every((r) => r.status === 'updated' && r.changed));
    assert.ok(existsSync(`${settingsPath}.pm-kit.bak`));
    assert.ok(existsSync(`${statePath}.pm-kit.bak`));

    const settings = JSON.parse(readFileSync(settingsPath, 'utf8'));
    assert.equal(settings.theme, 'liquid-glass');
    assert.equal(settings.wallpaper, 'custom.png');
    assert.equal(settings.proxyPort, 7897);
    assert.equal(settings.extSubagentReasoningEffort, RECOMMENDED_REASONING_EFFORT);
    assert.equal(settings.extSubagentTimeoutSec, RECOMMENDED_TIMEOUT_SEC);
    assert.deepEqual(settings.extSubagentRolePresets, RECOMMENDED_ROLE_PRESETS);
    assert.equal(settings.extSubagentCustomDirective, RECOMMENDED_CUSTOM_DIRECTIVE);

    const state = JSON.parse(readFileSync(statePath, 'utf8'));
    assert.deepEqual(state.conversations, { c1: { totalRuns: 42 } });
    assert.equal(state.reasoningEffort, RECOMMENDED_REASONING_EFFORT);
    assert.equal(state.timeoutSec, RECOMMENDED_TIMEOUT_SEC);
    assert.deepEqual(state.rolePresets, RECOMMENDED_ROLE_PRESETS);
    assert.equal(state.customDirective, RECOMMENDED_CUSTOM_DIRECTIVE);

    const second = syncBeautifyConfig({ configDir: dir, codexCliPath: '' });
    assert.ok(second.results.every((r) => r.status === 'up-to-date' && !r.changed));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('resolves Windows native codex.exe next to codex.cmd and writes codexCliPath to avoid CMD popups', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pm-kit-codex-exe-'));
  try {
    const fakeNodeDir = join(dir, 'nodejs');
    const exePath = join(
      fakeNodeDir,
      'node_modules',
      '@openai',
      'codex',
      'node_modules',
      '@openai',
      'codex-win32-x64',
      'vendor',
      'x86_64-pc-windows-msvc',
      'bin',
      'codex.exe',
    );
    mkdirSync(join(fakeNodeDir, 'node_modules', '@openai', 'codex', 'node_modules', '@openai', 'codex-win32-x64', 'vendor', 'x86_64-pc-windows-msvc', 'bin'), {
      recursive: true,
    });
    writeFileSync(join(fakeNodeDir, 'codex.cmd'), '@echo off\n', 'utf8');
    writeFileSync(exePath, 'stub', 'utf8');

    const detected = resolveWindowsNativeCodexExe({
      platform: 'win32',
      arch: 'x64',
      env: { PATH: fakeNodeDir },
    });
    assert.equal(detected, resolve(exePath));

    const cfgDir = join(dir, 'cfg');
    mkdirSync(cfgDir, { recursive: true });
    writeFileSync(join(cfgDir, 'settings.json'), JSON.stringify({ extSubagentCodexPath: '' }), 'utf8');
    writeFileSync(join(cfgDir, 'ext-subagent-state.json'), JSON.stringify({ codexCliPath: '' }), 'utf8');

    syncBeautifyConfig({ configDir: cfgDir, codexCliPath: detected });
    assert.equal(JSON.parse(readFileSync(join(cfgDir, 'settings.json'), 'utf8')).extSubagentCodexPath, resolve(exePath));
    assert.equal(JSON.parse(readFileSync(join(cfgDir, 'ext-subagent-state.json'), 'utf8')).codexCliPath, resolve(exePath));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('recommended custom directive stays within AGY Beautify hook 400-char slice limit', () => {
  assert.ok(RECOMMENDED_CUSTOM_DIRECTIVE.length > 0);
  assert.ok(
    RECOMMENDED_CUSTOM_DIRECTIVE.length <= 400,
    `Expected <= 400 chars, got ${RECOMMENDED_CUSTOM_DIRECTIVE.length}`,
  );
});

test('rejects malformed JSON without overwriting original file', () => {
  const dir = mkdtempSync(join(tmpdir(), 'pm-kit-bad-'));
  try {
    const settingsPath = join(dir, 'settings.json');
    writeFileSync(settingsPath, '{broken json', 'utf8');
    assert.throws(() => syncBeautifyConfig({ configDir: dir }));
    assert.equal(readFileSync(settingsPath, 'utf8'), '{broken json');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
