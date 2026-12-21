import { describe, expect, it } from 'vitest';
import { parse } from 'smol-toml';
import { SettingsInvalid, setClaudePluginEnabled } from '../server/edits/settingsJson.js';
import {
  TomlInvalid,
  addSkillDisable,
  removeSkillDisable,
  setCodexPluginEnabled,
} from '../server/edits/codexToml.js';

const BASE = [
  '# top comment',
  'model = "gpt-5"   # keep me',
  '',
  '[plugins."alpha@mkt"]',
  '  enabled   =   true   # why',
  'other = 1',
  '',
  '[plugins."beta@mkt"]',
  'enabled = true',
  '',
  '[mcp_servers.x]',
  'command = "x"',
  '',
].join('\n');

function diffLines(a: string, b: string, eol: string): number[] {
  const x = a.split(eol);
  const y = b.split(eol);
  expect(y.length).toBe(x.length);
  return x.flatMap((l, i) => (l === y[i] ? [] : [i]));
}

describe('setCodexPluginEnabled', () => {
  it('toggle off keeps every other byte', () => {
    const out = setCodexPluginEnabled(BASE, 'alpha@mkt', false);
    expect(diffLines(BASE, out, '\n')).toEqual([4]);
    expect(out.split('\n')[4]).toBe('  enabled   =   false   # why');
    expect((parse(out).plugins as any)['alpha@mkt'].enabled).toBe(false);
    expect((parse(out).plugins as any)['beta@mkt'].enabled).toBe(true);
  });

  it('preserves comments and CRLF', () => {
    const crlf = BASE.replace(/\n/g, '\r\n');
    const out = setCodexPluginEnabled(crlf, 'beta@mkt', false);
    expect(diffLines(crlf, out, '\r\n')).toEqual([8]);
    expect(out).not.toMatch(/[^\r]\n/);
    expect(out).toContain('# top comment\r\n');
  });

  it('file without trailing newline', () => {
    const t = '[plugins."a"]\nenabled = true';
    expect(setCodexPluginEnabled(t, 'a', false)).toBe('[plugins."a"]\nenabled = false');
    const added = setCodexPluginEnabled('x = 1', 'new', true);
    expect(added).toBe('x = 1\n\n[plugins."new"]\nenabled = true\n');
  });

  it('missing plugin section is appended', () => {
    const out = setCodexPluginEnabled(BASE, 'gamma@mkt', true);
    expect(out).toBe(BASE + '\n[plugins."gamma@mkt"]\nenabled = true\n');
    expect((parse(out).plugins as any)['gamma@mkt'].enabled).toBe(true);
  });

  it('section without enabled line gets one after the header', () => {
    const t = '[plugins."a"]\nfoo = 1\n';
    expect(setCodexPluginEnabled(t, 'a', false)).toBe('[plugins."a"]\nenabled = false\nfoo = 1\n');
  });

  it('accepts single-quoted header and trailing comment on header', () => {
    const t = "[plugins.'a@b'] # c\nenabled = true\n";
    expect(setCodexPluginEnabled(t, 'a@b', false)).toBe("[plugins.'a@b'] # c\nenabled = false\n");
  });

  it('does not touch enabled of another section', () => {
    const t = '[plugins."a"]\nfoo = 1\n\n[plugins."b"]\nenabled = true\n';
    const out = setCodexPluginEnabled(t, 'a', false);
    expect(out).toContain('[plugins."b"]\nenabled = true\n');
    expect((parse(out).plugins as any).a.enabled).toBe(false);
  });

  it('throws TomlInvalid when the file is not valid TOML', () => {
    expect(() => setCodexPluginEnabled('a = = 1\n', 'x', true)).toThrow(TomlInvalid);
  });
});

describe('skill disable blocks', () => {
  const P = '/h/.codex/skills/foo/SKILL.md';

  it('addSkillDisable twice is idempotent', () => {
    const once = addSkillDisable(BASE, P);
    expect(once).toBe(BASE + `\n[[skills.config]]\npath = "${P}"\nenabled = false\n`);
    expect(addSkillDisable(once, P)).toBe(once);
  });

  it('adds EOL first when the file lacks a trailing newline, and uses CRLF', () => {
    const out = addSkillDisable('a = 1\r\nb = 2', P);
    expect(out).toBe(`a = 1\r\nb = 2\r\n\r\n[[skills.config]]\r\npath = "${P}"\r\nenabled = false\r\n`);
  });

  it('flips an existing enabled=true block to false', () => {
    const t = `[[skills.config]]\npath = "${P}"\nenabled = true # x\n`;
    expect(addSkillDisable(t, P)).toBe(`[[skills.config]]\npath = "${P}"\nenabled = false # x\n`);
  });

  it('remove after add returns original text exactly', () => {
    expect(removeSkillDisable(addSkillDisable(BASE, P), P)).toBe(BASE);
    const crlf = BASE.replace(/\n/g, '\r\n');
    expect(removeSkillDisable(addSkillDisable(crlf, P), P)).toBe(crlf);
  });

  it('removes only the matching block, in the middle of the file', () => {
    const other = '/h/other/SKILL.md';
    let t = addSkillDisable(BASE, P);
    t = addSkillDisable(t, other);
    const out = removeSkillDisable(t, P);
    expect(out).toBe(addSkillDisable(BASE, other));
    const cfg = (parse(out).skills as any).config;
    expect(cfg).toEqual([{ path: other, enabled: false }]);
  });

  it('remove of unknown path returns text unchanged', () => {
    expect(removeSkillDisable(BASE, P)).toBe(BASE);
  });

  it('path with quote and backslash is escaped and parses back equal', () => {
    const weird = '/h/we"ird\\dir/SKILL.md';
    const out = addSkillDisable(BASE, weird);
    expect((parse(out).skills as any).config[0].path).toBe(weird);
    expect(addSkillDisable(out, weird)).toBe(out);
    expect(removeSkillDisable(out, weird)).toBe(BASE);
  });

  it('path comparison is case-sensitive', () => {
    const out = addSkillDisable(BASE, '/A/SKILL.md');
    expect(addSkillDisable(out, '/a/SKILL.md')).not.toBe(out);
  });
});

describe('setClaudePluginEnabled', () => {
  it('settings toggle keeps key order and other keys', () => {
    const t = JSON.stringify({ z: 1, enabledPlugins: { 'a@m': true, 'b@m': true }, a: [1, 2] }, null, 2) + '\n';
    const out = setClaudePluginEnabled(t, 'a@m', false);
    expect(out).toBe(JSON.stringify({ z: 1, enabledPlugins: { 'a@m': false, 'b@m': true }, a: [1, 2] }, null, 2) + '\n');
    expect(Object.keys(JSON.parse(out))).toEqual(['z', 'enabledPlugins', 'a']);
  });

  it('creates enabledPlugins as last key when missing, and adds new ids last', () => {
    const out = setClaudePluginEnabled('{"x":1}', 'a@m', true);
    expect(out).toBe('{\n  "x": 1,\n  "enabledPlugins": {\n    "a@m": true\n  }\n}\n');
    expect(Object.keys(JSON.parse(setClaudePluginEnabled(out, 'b@m', false)).enabledPlugins)).toEqual(['a@m', 'b@m']);
  });

  it('invalid JSON throws', () => {
    expect(() => setClaudePluginEnabled('{ nope', 'a', true)).toThrow(SettingsInvalid);
    expect(() => setClaudePluginEnabled('[]', 'a', true)).toThrow(SettingsInvalid);
    expect(() => setClaudePluginEnabled('{"enabledPlugins": 3}', 'a', true)).toThrow(SettingsInvalid);
  });
});
