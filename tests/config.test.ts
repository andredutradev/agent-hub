import { mkdtemp, lstat, readFile, readlink, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { loadAgentsConfig } from '../server/config.js';
import { makeFakeHome } from './helpers/fakeHome.js';

const cleanups: Array<() => Promise<void>> = [];
afterEach(async () => {
  while (cleanups.length) await cleanups.pop()!();
});

async function tmpConfig(obj: unknown) {
  const dir = await mkdtemp(join(tmpdir(), 'agent-hub-cfg-'));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  const file = join(dir, 'c.json');
  await writeFile(file, JSON.stringify(obj));
  return file;
}

const base = {
  hubDir: '~/.agent-hub',
  shared: { skills: '~/s', instructions: '~/i', lock: '~/l', marketplace: '~/m' },
};
const agent = (id: string, roots: unknown[] = []) => ({
  id, name: id, color: '#000', writable: true, readsShared: 'none', skillRoots: roots,
});

describe('loadAgentsConfig', () => {
  it('expands ~ to the given home', () => {
    const home = '/tmp/some-home';
    const cfg = loadAgentsConfig(home, join(process.cwd(), 'agents.config.json'));
    expect(cfg.agents[0].skillRoots[0].path).toBe(join(home, '.claude/skills'));
    expect(cfg.hubDir).toBe(join(home, '.agent-hub'));
    expect(cfg.shared.skills).toBe(join(home, '.agents/skills'));
  });

  it('rejects config with duplicate agent ids', async () => {
    const f = await tmpConfig({ ...base, agents: [agent('a'), agent('a')] });
    expect(() => loadAgentsConfig('/tmp/h', f)).toThrow(/duplicate agent id/);
  });

  it('rejects a write root outside home', async () => {
    const f = await tmpConfig({ ...base, agents: [agent('a', [{ path: '/etc', mode: 'write' }])] });
    expect(() => loadAgentsConfig('/tmp/h', f)).toThrow(/outside home/);
  });

  it('allows a read root outside home', async () => {
    const f = await tmpConfig({ ...base, agents: [agent('a', [{ path: '/etc', mode: 'read' }])] });
    expect(() => loadAgentsConfig('/tmp/h', f)).not.toThrow();
  });
});

describe('makeFakeHome', () => {
  it('creates files and symlinks', async () => {
    const fh = await makeFakeHome({
      '~/.agents/skills/foo/SKILL.md': 'hello',
      '~/.claude/skills/foo': { link: '~/.agents/skills/foo' },
    });
    cleanups.push(fh.cleanup);
    expect(await readFile(join(fh.home, '.agents/skills/foo/SKILL.md'), 'utf8')).toBe('hello');
    const link = join(fh.home, '.claude/skills/foo');
    expect((await lstat(link)).isSymbolicLink()).toBe(true);
    expect(await readlink(link)).toBe(join(fh.home, '.agents/skills/foo'));
    expect(fh.ctx.config.agents[0].skillRoots[0].path).toBe(join(fh.home, '.claude/skills'));
    expect(fh.ctx.hubDir).toBe(join(fh.home, '.agent-hub'));
  });
});
