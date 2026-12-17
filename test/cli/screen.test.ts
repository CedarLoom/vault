import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CvError } from '../../cli/src/config.ts';
import { holdsTerm, loadRules, maskSensitive, parseRules, screenLine, screenText, SECRETS } from '../../cli/src/screen.ts';

function withTemp(fn: (dir: string) => void): void {
  const dir = mkdtempSync(join(tmpdir(), 'cvault-screen-'));
  try { fn(dir); } finally { rmSync(dir, { recursive: true, force: true }); }
}

describe('screen', () => {
  it('detects all 16 secret patterns without echoing the matched secret', () => {
    expect(SECRETS).toHaveLength(16);
    const samples: [string, string][] = [
      ['private key', ['-----BEGIN ', 'RSA PRIVATE KEY-----'].join('')],
      ['AWS access key', ['AKIA', '1234567890ABCDEF'].join('')],
      ['Google API key', ['AIza', 'A'.repeat(35)].join('')],
      ['GitHub token', ['ghp_', 'a'.repeat(36)].join('')],
      ['GitLab token', ['glpat-', 'b'.repeat(20)].join('')],
      ['Slack token', ['xoxb-', '123456-', 'c'.repeat(12)].join('')],
      ['Slack webhook', ['/services/T', '12345678/B', '12345678/', 'd'.repeat(20)].join('')],
      ['Stripe secret key', ['sk_live_', 'e'.repeat(24)].join('')],
      ['Anthropic API key', ['sk-ant-', 'f'.repeat(24)].join('')],
      ['OpenAI API key', ['sk-proj-', 'g'.repeat(24)].join('')],
      ['URL with password', 'https://user:s3cr3tp4ss@example.com/db'],
      ['npm token', ['npm_', 'h'.repeat(36)].join('')],
      ['PyPI token', ['pypi-', 'i'.repeat(32)].join('')],
      ['JWT', ['eyJ' + 'a'.repeat(12), 'eyJ' + 'b'.repeat(12), 'c'.repeat(12)].join('.')],
      ['Bearer token', ['Bearer ', 'j'.repeat(28)].join('')],
      ['generic secret assignment', 'my_api_key = "not-a-placeholder-secret-1234"'],
    ];
    for (const [kind, sample] of samples) {
      const hit = screenLine([], sample, { checkRules: false, checkContacts: false });
      expect(hit?.kind, kind).toBe('secret');
      expect(hit?.rule, kind).toBe(`secret: ${kind}`);
      expect(hit?.reason, kind).not.toContain(sample);
    }
  });

  it('ignores placeholder secret assignments and URL variables', () => {
    const safe = [
      'api_key: $MY_API_KEY',
      'secret = "${APP_SECRET}"',
      'token: <paste-token-here>',
      'auth_token=****************',
      'https://user:$DB_PASS@example.com/db',
      'https://user:****@example.com/db',
    ];
    for (const line of safe) {
      expect(screenLine([], line, { checkRules: false, checkContacts: false }), line).toBeUndefined();
    }
  });

  it('matches Skip terms whole-word with Unicode, camelCase, and multi-word phrases', () => {
    expect(holdsTerm('met hr today', 'hr')).toBe(true);
    expect(holdsTerm('HRPolicy.md', 'hr')).toBe(true);
    expect(holdsTerm('three items', 'hr')).toBe(false);
    expect(holdsTerm('José arrived', 'jose')).toBe(true);
    expect(holdsTerm('PayPalReport', 'paypal')).toBe(true);
    expect(holdsTerm('paypalreport', 'paypal')).toBe(false);
    expect(holdsTerm('secret   project\nAlpha', 'project alpha')).toBe(true);
    expect(holdsTerm('ProjectAlpha', 'project alpha')).toBe(true);

    const rules = parseRules('# People\nSkip: project alpha\nSkip: hr\n');
    expect(screenText(rules, 'Notes on\nProject Alpha here', { checkRules: true, checkContacts: false })).toHaveLength(1);
    expect(screenText(rules, 'three chairs', { checkRules: true, checkContacts: false })).toHaveLength(0);
  });

  it('detects contact details only when checkContacts is enabled', () => {
    expect(screenLine([], 'mail alice@example.com', { checkRules: false, checkContacts: false })).toBeUndefined();
    expect(screenLine([], 'mail alice@example.com', { checkRules: false, checkContacts: true })?.rule).toBe('personal: email address');
    expect(screenLine([], 'call +1 555-234-5678', { checkRules: false, checkContacts: true })?.rule).toBe('personal: phone number');
    expect(screenLine([], 'git@github.com:org/repo.git', { checkRules: false, checkContacts: true })).toBeUndefined();
  });

  it('fails closed with exit 2 when rules.md is missing in team mode, allows in personal mode', () => {
    withTemp((dir) => {
      const personal = loadRules(dir, 'personal');
      expect(personal).toEqual({ rules: [], missing: true });
      expect(() => loadRules(dir, 'team')).toThrow(CvError);
      try { loadRules(dir, 'team'); } catch (e) { expect((e as CvError).exitCode).toBe(2); }
      writeFileSync(join(dir, 'rules.md'), '## Keep out\nSkip: secretword\n');
      expect(loadRules(dir, 'team')).toEqual({ rules: [{ heading: 'Keep out', terms: ['secretword'] }], missing: false });
    });
  });

  it('masks secrets and contacts in output', () => {
    const token = ['npm_', 'z'.repeat(36)].join('');
    const out = maskSensitive(`contact bob@example.com with ${token}`);
    expect(out).not.toContain('bob@example.com');
    expect(out).not.toContain(token);
    expect(out).toContain('[REDACTED]');
  });
});
