import { chmod, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CODEX_BINS, verifyCodexSkill } from '../server/ops/codexVerify.js';

let dir: string;
let bin: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'agent-hub-codex-'));
  bin = join(dir, 'codex');
  await writeFile(bin, '#!/bin/sh\nexit 0\n');
  await chmod(bin, 0o755);
});
afterAll(async () => {
  await rm(dir, { recursive: true, force: true });
});

const SKILL = '/Users/me/.agents/skills/ui-review/SKILL.md';

describe('verifyCodexSkill', () => {
  it('the binary list is fixed', () => {
    expect(CODEX_BINS).toEqual(['/opt/homebrew/bin/codex', '/usr/local/bin/codex']);
  });

  it('uses injected runner; args never contain user input', async () => {
    const calls: [string, string[]][] = [];
    const run = async (b: string, args: string[]) => {
      calls.push([b, args]);
      return `skills:\n- ${SKILL}\n`;
    };
    const evil = '/tmp/$(rm -rf ~)/SKILL.md';
    expect(await verifyCodexSkill(SKILL, true, run, { bins: [bin] })).toBe('ok');
    expect(await verifyCodexSkill(evil, false, run, { bins: [bin] })).toBe('ok');
    expect(calls).toEqual([
      [bin, ['debug', 'prompt-input']],
      [bin, ['debug', 'prompt-input']],
    ]);
  });

  it('picks the first existing executable of the list', async () => {
    const seen: string[] = [];
    const run = async (b: string) => (seen.push(b), '');
    await verifyCodexSkill(SKILL, false, run, { bins: [join(dir, 'nope'), bin] });
    expect(seen).toEqual([bin]);
  });

  it('missing binary → unavailable (runner never called)', async () => {
    let called = false;
    const run = async () => ((called = true), SKILL);
    expect(await verifyCodexSkill(SKILL, true, run, { bins: [join(dir, 'nope')] })).toBe('unavailable');
    expect(called).toBe(false);
  });

  it('runner error → unavailable', async () => {
    const run = async (): Promise<string> => {
      throw new Error('timeout');
    };
    expect(await verifyCodexSkill(SKILL, true, run, { bins: [bin] })).toBe('unavailable');
  });

  it('ok / mismatch; compares case-insensitively', async () => {
    const run = async () => `x ${SKILL.toUpperCase()} y`;
    expect(await verifyCodexSkill(SKILL, true, run, { bins: [bin] })).toBe('ok');
    expect(await verifyCodexSkill(SKILL, false, run, { bins: [bin] })).toBe('mismatch');
    const none = async () => 'nothing here';
    expect(await verifyCodexSkill(SKILL, true, none, { bins: [bin] })).toBe('mismatch');
    expect(await verifyCodexSkill(SKILL, false, none, { bins: [bin] })).toBe('ok');
  });
});
