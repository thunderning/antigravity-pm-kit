import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import {
  RECOMMENDED_CUSTOM_DIRECTIVE,
  RECOMMENDED_REASONING_EFFORT,
  RECOMMENDED_ROLE_PRESETS,
  RECOMMENDED_TIMEOUT_SEC,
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

    const first = syncBeautifyConfig({ configDir: dir });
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

    const second = syncBeautifyConfig({ configDir: dir });
    assert.ok(second.results.every((r) => r.status === 'up-to-date' && !r.changed));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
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
