import { execFileSync, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const hasSwift = process.platform === 'darwin' && spawnSync('xcrun', ['--find', 'swiftc']).status === 0;

describe.skipIf(!hasSwift)('Mac app', () => {
  it('reads the link of the last run and stays inside the panel', () => {
    const dir = mkdtempSync(join(tmpdir(), 'agent-hub-mac-'));
    try {
      const bin = join(dir, 'check');
      execFileSync('xcrun', ['swiftc', '-swift-version', '5', 'mac/Link.swift', 'tests/mac/main.swift', '-o', bin], { stdio: 'pipe' });
      expect(spawnSync(bin, { encoding: 'utf8' }).stdout.trim()).toBe('OK');
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  }, 120_000);
});
