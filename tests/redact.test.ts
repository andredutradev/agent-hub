import { describe, it, expect } from 'vitest';
import { maskSecrets, maskObject } from '../server/security/redact.js';

describe('maskSecrets', () => {
  it('masks Basic credentials in a curl header', () => {
    const out = maskSecrets('curl -H "Authorization: Basic ZWxhc3RpYzpzZWNyZXQ=" http://x');
    expect(out).not.toContain('ZWxhc3RpYzpzZWNyZXQ');
    expect(out).toContain('Basic ••••ZXQ=');
    expect(out).toContain('http://x');
  });

  it('masks Bearer tokens with and without Authorization prefix', () => {
    expect(maskSecrets('Bearer abc.def.ghi')).toBe('Bearer ••••.ghi');
    expect(maskSecrets('Authorization: Bearer abc.def.ghi')).toBe('Authorization: Bearer ••••.ghi');
    expect(maskSecrets('Basic ZWxhc3RpYzpzZWNyZXQ=')).toBe('Basic ••••ZXQ=');
  });

  it('masks quoted key values keeping the format', () => {
    expect(maskSecrets('api_key: "sk-123456789"')).toBe('api_key: "••••6789"');
    expect(maskSecrets('{"api_key": "sk-123456789"}')).toBe('{"api_key": "••••6789"}');
    expect(maskSecrets('{api_key:"sk-123456789"}')).toBe('{api_key:"••••6789"}');
  });

  it('masks TOML assignments', () => {
    expect(maskSecrets('api_key = "abc123456789"')).toBe('api_key = "••••6789"');
  });

  it('masks env-style assignments', () => {
    const out = maskSecrets('GITHUB_TOKEN=ghp_abcdefghijklmnopqrstuvwxyz0123456789');
    expect(out).toBe('GITHUB_TOKEN=••••6789');
    expect(maskSecrets('export DB_PASSWORD=hunter2hunter2 && run')).toBe('export DB_PASSWORD=••••ter2 && run');
  });

  it('masks standalone long base64-like runs', () => {
    const out = maskSecrets('value is dGhpcyBpcyBhIHNlY3JldCB2YWx1ZSAxMjM0NTY3OA== ok');
    expect(out).toBe('value is ••••OA== ok');
  });

  it('leaves ordinary text alone', () => {
    expect(maskSecrets('keyboard shortcuts')).toBe('keyboard shortcuts');
    expect(maskSecrets('PATH=/usr/bin')).toBe('PATH=/usr/bin');
    expect(maskSecrets('"max_tokens": 4096')).toBe('"max_tokens": 4096');
    expect(maskSecrets('/Users/someone/dev/github.com/org/repository-name')).toBe(
      '/Users/someone/dev/github.com/org/repository-name',
    );
  });

  it('is idempotent', () => {
    const once = maskSecrets('api_key = "abc123456789" Bearer abc.def.ghi');
    expect(maskSecrets(once)).toBe(once);
  });
});

describe('maskObject', () => {
  it('masks sensitive keys and nested values without mutating the input', () => {
    const input = {
      name: 'srv',
      env: { GITHUB_TOKEN: 'ghp_abcdef123456', PATH: '/usr/bin' },
      headers: [{ Authorization: 'Bearer abc.def.ghi' }],
      args: ['--api-key=sk-123456789', 'plain'],
      max_tokens: 4096,
      n: null,
    };
    const snapshot = JSON.parse(JSON.stringify(input));
    const out = maskObject(input);
    expect(input).toEqual(snapshot);
    expect(out).toEqual({
      name: 'srv',
      env: { GITHUB_TOKEN: '••••3456', PATH: '/usr/bin' },
      headers: [{ Authorization: '••••.ghi' }],
      args: ['--api-key=••••6789', 'plain'],
      max_tokens: 4096,
      n: null,
    });
    expect(out).not.toBe(input);
    expect(out.env).not.toBe(input.env);
  });
});
