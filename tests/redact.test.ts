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
    expect(maskSecrets('/Users/x/dev/some-long-path_with_digits2/abcdefghijklmnopqrstuvwxyz1234')).toBe(
      '/Users/x/dev/some-long-path_with_digits2/abcdefghijklmnopqrstuvwxyz1234',
    );
  });

  it('masks whole Authorization credentials of any scheme (S1)', () => {
    expect(maskSecrets('Authorization: Token abcdef123456')).toBe('Authorization: Token ••••3456');
    const d = maskSecrets('Authorization: Digest username="a", response="deadbeefcafe1234"');
    expect(d).not.toContain('deadbeef');
    expect(d).not.toContain('username="a"');
    expect(d.startsWith('Authorization: Digest ••••')).toBe(true);
  });

  it('masks unquoted multi-word values after colon (S1)', () => {
    const out = maskSecrets('password: my secret pass\nnext: line');
    expect(out).toBe('password: ••••pass\nnext: line');
    expect(out).not.toContain('secret');
  });

  it('masks numeric values under sensitive keys but not count keys (S2)', () => {
    expect(maskSecrets('password=123456')).toBe('password=••••3456');
    expect(maskSecrets('{"token": 123456789}')).toBe('{"token": ••••6789}');
    expect(maskSecrets('"max_tokens": 4096')).toBe('"max_tokens": 4096');
    expect(maskSecrets('"api_key": true')).toBe('"api_key": true');
  });

  it('masks lowercase schemes but not prose (S4)', () => {
    expect(maskSecrets('bearer abc.def.ghi')).toBe('bearer ••••.ghi');
    expect(maskSecrets('basic ZWxhc3RpYzpzZWNyZXQ=')).toBe('basic ••••ZXQ=');
    expect(maskSecrets('use basic authentication here')).toBe('use basic authentication here');
    expect(maskSecrets('Basic usage notes')).toBe('Basic usage notes');
  });

  it('masks letters-only long runs but keeps lowercase words and SHAs (S5, I4)', () => {
    const upper = 'ABCDEFGHIJKLMNOPQRSTUVWXYZABCDEFGHIJKLMN';
    expect(maskSecrets(`x ${upper} y`)).toBe('x ••••KLMN y');
    const mixed = 'AbCdEfGhIjKlMnOpQrStUvWxYzAbCdEfGhIjKl';
    expect(maskSecrets(mixed)).toBe('••••IjKl');
    const word = 'abcdefghijklmnopqrstuvwxyzabcdefghijkl';
    expect(maskSecrets(word)).toBe(word);
    const sha = 'da39a3ee5e6b4b0d3255bfef95601890afd80709';
    expect(maskSecrets(`commit ${sha}`)).toBe(`commit ${sha}`);
    const sha256 = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
    expect(maskSecrets(sha256)).toBe(sha256);
  });

  it('keeps identifier names (env vars, snake_case) but still masks tokens with underscores', () => {
    const fp = 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855';
    const line = `NODE_REPL_TRUSTED_BROWSER_CLIENT_SHA256S = "${fp}"`;
    expect(maskSecrets(line)).toBe(line);
    expect(maskSecrets('AWS_REGION_US_EAST_1_ENDPOINT_OVERRIDE2=x')).toBe('AWS_REGION_US_EAST_1_ENDPOINT_OVERRIDE2=x');
    expect(maskSecrets('some_long_identifier_name_v2_with_more')).toBe('some_long_identifier_name_v2_with_more');
    expect(maskSecrets('ghp_AbC123dEf456GhI789jKl012MnO345pQr6')).toBe('••••pQr6');
    expect(maskSecrets('x ABCD1234EFGH5678IJKL9012MNOP3456QRST y')).toBe('x ••••QRST y');
  });

  it('masks JWTs', () => {
    expect(maskSecrets('t=eyJhbGciOi.eyJzdWIiOiIx.c2lnbmF0dXJl x')).toContain('••••');
    expect(maskSecrets('eyJhbGciOi.eyJzdWIiOiIx.c2lnbmF0dXJl')).toBe('••••dXJl');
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

  it('masks every leaf below a sensitive key (S3)', () => {
    const input = { password: ['abcdefgh'], secret: { a: 'xyzxyzxyz', b: [{ c: 'qwertyuiop' }] }, Token: 123456, max_tokens: 4096, ok: true };
    const out = maskObject(input);
    expect(out).toEqual({
      password: ['••••efgh'],
      secret: { a: '••••zxyz', b: [{ c: '••••uiop' }] },
      Token: '••••3456',
      max_tokens: 4096,
      ok: true,
    });
    expect(input.password).toEqual(['abcdefgh']);
  });
});
