import { spawnSync } from 'node:child_process';
import { existsSync, lstatSync, readdirSync, realpathSync } from 'node:fs';
import { basename, join, resolve } from 'node:path';
import { CvError, errCode, loadConfig, tryLoadConfig } from './config.ts';
import { hasGitRepo, readBaseFile, resolveBaseRef, stagedBlobs, trackedAndUnignoredFiles } from './git.ts';
import { extractWikilinks, parseFrontMatter } from './markdown.ts';
import { getPreset, isManagedNote, isNotePath, type Mode, type Preset, validateFrontMatter } from './presets.ts';
import { loadRules, maskSensitive, type Rule, screenLine, screenText } from './screen.ts';
import { decodeUtf8Strict, MAX_SOURCE_BYTES, readFileNoFollow } from './write.ts';

export const STALE_DAYS = 90;
export interface CheckFinding { code: string; path: string; line?: number; message: string; severity: 'error' | 'warning'; }
export interface CheckResult { ok: boolean; mode: Mode; findings: CheckFinding[]; }
export interface CheckOptions { path?: string; staged?: boolean; ci?: boolean; base?: string; mode?: Mode; now?: Date; }

export const detectMode = (root: string): Mode =>
  existsSync(join(root, 'sources')) || existsSync(join(root, 'index.md')) ? 'team' : 'personal';

export const escapeWorkflow = (s: string): string => s.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

function walkFiles(root: string, dir = ''): string[] {
  const out: string[] = [];
  for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
    if (e.name === '.git' || e.name === 'node_modules' || e.isSymbolicLink()) continue;
    const rel = dir ? `${dir}/${e.name}` : e.name;
    if (dir === '' && (e.name === 'inbox' || e.name === 'archive')) continue;
    if (e.isDirectory()) out.push(...walkFiles(root, rel));
    else if (e.isFile()) out.push(rel);
  }
  return out.sort();
}

function checkSource(rel: string, buf: Buffer, out: CheckFinding[]): void {
  if (!rel.endsWith('.md')) {
    out.push({ code: 'source-ext', path: rel, message: 'sources/ accepts .md files only', severity: 'error' });
    return;
  }
  if (buf.byteLength > MAX_SOURCE_BYTES) {
    out.push({ code: 'source-size', path: rel, message: `source exceeds ${MAX_SOURCE_BYTES} bytes`, severity: 'error' });
  }
  try { decodeUtf8Strict(buf, rel); }
  catch (e) { out.push({ code: 'source-binary', path: rel, message: (e as Error).message, severity: 'error' }); }
}

function screenBuffer(preset: Preset, rules: readonly Rule[], rel: string, buf: Buffer, out: CheckFinding[]): void {
  const opts = { checkRules: isNotePath(preset, rel), checkContacts: preset.noPersonalData };
  const p = screenLine(rules, rel, opts);
  if (p) out.push({ code: `screen-${p.kind}`, path: rel, message: p.reason, severity: 'error' });
  for (const h of screenText(rules, buf.toString('utf8'), opts)) {
    out.push({ code: `screen-${h.kind}`, path: rel, line: h.line, message: h.reason, severity: 'error' });
  }
}

function runGitleaksStaged(root: string): CheckFinding[] {
  if (process.env.CVAULT_NO_GITLEAKS) return [];
  const res = spawnSync('gitleaks', ['protect', '--staged', '--no-banner', '--redact'], { cwd: root, encoding: 'utf8', stdio: 'ignore' });
  if (errCode(res.error) === 'ENOENT' || res.status === 0) return [];
  return [{ code: 'gitleaks', path: '.', message: 'gitleaks detected a potential secret in staged changes', severity: 'error' }];
}

function resolveTarget(opts: CheckOptions): { root: string; mode: Mode } {
  if (opts.ci || opts.path) {
    const root = resolve(opts.path ?? '.');
    return { root, mode: opts.mode ?? detectMode(root) };
  }
  const cfg = opts.staged ? tryLoadConfig() : loadConfig();
  if (opts.staged) {
    const cwd = resolve('.');
    if (hasGitRepo(cwd)) {
      const realCwd = realpathSync(cwd);
      const same = cfg && existsSync(cfg.vault) && realpathSync(cfg.vault) === realCwd;
      return { root: realCwd, mode: opts.mode ?? (same ? cfg.mode : detectMode(realCwd)) };
    }
  }
  if (!cfg) throw new CvError(2, 'not inside a git vault and no config found');
  return { root: cfg.vault, mode: opts.mode ?? cfg.mode };
}

function parseIsoDate(value: unknown): Date | undefined {
  const str = value instanceof Date ? value.toISOString().slice(0, 10) : typeof value === 'string' ? value : '';
  if (!/^\d{4}-\d{2}-\d{2}$/.test(str)) return undefined;
  const d = new Date(`${str}T00:00:00Z`);
  return Number.isNaN(d.getTime()) ? undefined : d;
}

function checkNotesGraph(preset: Preset, notes: Map<string, string>, allFiles: readonly string[], now: Date, out: CheckFinding[]): void {
  const targets = new Map<string, string[]>();
  const addTarget = (k: string, rel: string) => targets.set(k, [...(targets.get(k) ?? []), rel]);
  for (const rel of allFiles) {
    if (rel.startsWith('inbox/') || rel.startsWith('archive/') || rel.startsWith('.')) continue;
    addTarget(rel.toLowerCase(), rel);
    if (rel.includes('/')) addTarget(basename(rel).toLowerCase(), rel);
    if (rel.endsWith('.md')) {
      const noExt = rel.slice(0, -3);
      addTarget(noExt.toLowerCase(), rel);
      addTarget(basename(noExt).toLowerCase(), rel);
    }
  }
  for (const [rel, text] of notes) {
    const aliases = parseFrontMatter(text)?.data?.aliases;
    if (Array.isArray(aliases)) {
      for (const a of aliases) if (typeof a === 'string' && a.trim()) addTarget(a.trim().toLowerCase(), rel);
    }
  }
  const inbound = new Map<string, Set<string>>();
  for (const [rel, text] of notes) {
    for (const raw of extractWikilinks(text)) {
      const matched = targets.get(raw.replace(/^\//, '').toLowerCase());
      if (!matched?.length) {
        out.push({ code: 'broken-wikilink', path: rel, message: `broken wikilink [[${raw}]]`, severity: 'error' });
        continue;
      }
      if (rel === 'index.md' || rel === 'log.md') continue;
      for (const dest of matched) {
        if (dest !== rel) inbound.set(dest, (inbound.get(dest) ?? new Set()).add(rel));
      }
    }
  }
  const cutoff = now.getTime() - STALE_DAYS * 86_400_000;
  for (const [rel, text] of notes) {
    const fm = parseFrontMatter(text);
    if (fm?.error) out.push({ code: 'front-matter-invalid', path: rel, message: fm.error, severity: 'error' });
    else if (fm?.data) {
      for (const err of validateFrontMatter(preset, fm.data)) {
        out.push({ code: 'front-matter-invalid', path: rel, message: err, severity: 'error' });
      }
      const d = parseIsoDate(fm.data.updated ?? fm.data.reviewed ?? fm.data.date);
      if (d && d.getTime() < cutoff) {
        out.push({ code: 'note-stale', path: rel, message: `note has not been updated in over ${STALE_DAYS} days`, severity: 'error' });
      }
    }
    const isRootView = !rel.includes('/') && preset.rootViews.includes(rel);
    if (!isRootView && !(inbound.get(rel)?.size)) {
      out.push({ code: 'note-orphan', path: rel, message: 'note has no inbound wikilinks', severity: 'error' });
    }
  }
}

export function checkVault(opts: CheckOptions = {}): CheckResult {
  const { root, mode } = resolveTarget(opts);
  const preset = getPreset(mode);
  const findings: CheckFinding[] = [];
  let baseRules: string | undefined;
  if (opts.ci && hasGitRepo(root)) {
    const baseRef = resolveBaseRef(root, opts.base);
    if (baseRef) baseRules = readBaseFile(root, baseRef, 'rules.md') ?? undefined;
    if (mode === 'team' && !existsSync(join(root, 'rules.md'))) throw new CvError(2, 'rules.md is required in team mode');
  }
  const { rules, missing } = loadRules(root, mode, baseRules);
  if (missing) findings.push({ code: 'rules-missing', path: 'rules.md', message: 'rules.md not found', severity: 'warning' });

  if (opts.staged) {
    for (const blob of stagedBlobs(root)) {
      if (blob.path.startsWith('inbox/') || blob.path.startsWith('archive/')) continue;
      if (blob.path.startsWith('sources/')) checkSource(blob.path, blob.data, findings);
      screenBuffer(preset, rules, blob.path, blob.data, findings);
    }
    findings.push(...runGitleaksStaged(root));
    return { ok: findings.every((f) => f.severity !== 'error'), mode, findings };
  }

  const files = hasGitRepo(root) ? trackedAndUnignoredFiles(root) : walkFiles(root);
  const notes = new Map<string, string>();
  for (const file of files) {
    // Links and rules compare the composed spelling; Linux opens a file only by its own.
    const rel = file.normalize('NFC');
    if (rel.startsWith('inbox/') || rel.startsWith('archive/')) continue;
    const abs = join(root, file);
    const stat = lstatSync(abs, { throwIfNoEntry: false });
    if (!stat || stat.isSymbolicLink() || !stat.isFile()) continue;
    let buf: Buffer;
    try { buf = readFileNoFollow(abs, rel); } catch { continue; }
    if (rel.startsWith('sources/')) checkSource(rel, buf, findings);
    screenBuffer(preset, rules, rel, buf, findings);
    if (isManagedNote(preset, rel)) notes.set(rel, buf.toString('utf8'));
  }
  checkNotesGraph(preset, notes, files.map((file) => file.normalize('NFC')), opts.now ?? new Date(), findings);
  return { ok: findings.every((f) => f.severity !== 'error'), mode, findings };
}

export function formatFindings(result: CheckResult, ci: boolean): string {
  return result.findings.map((f) => {
    const msg = maskSensitive(f.message);
    if (ci) return `::${f.severity} file=${escapeWorkflow(f.path)}${f.line ? `,line=${f.line}` : ''},title=${escapeWorkflow(f.code)}::${escapeWorkflow(msg)}`;
    return `${f.severity} [${f.code}] ${f.path}${f.line ? `:${f.line}` : ''}: ${msg}`;
  }).join('\n');
}
