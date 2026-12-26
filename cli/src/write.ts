import { randomBytes } from 'node:crypto';
import {
  closeSync, constants, existsSync, fstatSync, fsyncSync, lstatSync,
  mkdirSync, openSync, readFileSync, renameSync, unlinkSync, writeFileSync,
} from 'node:fs';
import { basename, dirname, join } from 'node:path';
import { type Config, CvError, errCode, lockPath, validateRelPath } from './config.ts';
import { assertGitRepo, changedPaths, commitPaths, requireReviewBranch } from './git.ts';
import {
  appendSectionLines, parseFrontMatter, removeSection, replaceSection,
  sectionNonBlankLines, setFrontMatterProperty, stampSourceBullets,
} from './markdown.ts';
import { getPreset, isWritableNotePath, validateFrontMatter } from './presets.ts';
import { loadRules, type Rule, screenLine, screenText } from './screen.ts';

export const MAX_SOURCE_BYTES = 262_144;
const O_RO_NF = constants.O_RDONLY | constants.O_NOFOLLOW | (constants.O_NONBLOCK ?? 0);
const O_WR_EXCL = constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW;

export function withLock<T>(file: string, fn: () => T): T {
  mkdirSync(dirname(file), { recursive: true });
  let acquired = false;
  for (let i = 0; i < 3 && !acquired; i++) {
    try {
      const fd = openSync(file, O_WR_EXCL, 0o600);
      writeFileSync(fd, `${process.pid}\n`, 'utf8');
      closeSync(fd);
      acquired = true;
    } catch (e) {
      if (errCode(e) !== 'EEXIST') throw new CvError(2, `cannot create lock ${file}: ${(e as Error).message}`);
      const pid = Number.parseInt((() => { try { return readFileSync(file, 'utf8'); } catch { return ''; } })().trim(), 10);
      let alive = Number.isInteger(pid) && pid > 0;
      if (alive) { try { process.kill(pid, 0); } catch (ke) { alive = errCode(ke) === 'EPERM'; } }
      if (!alive) { try { unlinkSync(file); continue; } catch { /* fall through */ } }
      throw new CvError(2, `vault is locked by another process (${file})`);
    }
  }
  if (!acquired) throw new CvError(2, `vault is locked by another process (${file})`);
  try { return fn(); } finally { try { unlinkSync(file); } catch { /* ignore */ } }
}

export function assertNoSymlinkPath(root: string, rel: string): string {
  let cur = root;
  for (const part of rel.split('/')) {
    cur = join(cur, part);
    if (lstatSync(cur, { throwIfNoEntry: false })?.isSymbolicLink()) {
      throw new CvError(2, `${rel}: symbolic link is not allowed`);
    }
  }
  return cur;
}

export function readFileNoFollow(filePath: string, label: string, maxBytes?: number): Buffer {
  let fd: number;
  try { fd = openSync(filePath, O_RO_NF); } catch (e) {
    if (errCode(e) === 'ELOOP') throw new CvError(2, `${label}: symbolic link is not allowed`);
    if (errCode(e) === 'ENOENT') throw new CvError(2, `${label}: file not found`);
    throw new CvError(2, `${label}: cannot open: ${(e as Error).message}`);
  }
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile()) throw new CvError(2, `${label}: not a regular file`);
    if (maxBytes !== undefined && stat.size > maxBytes) throw new CvError(1, `${label}: exceeds ${maxBytes} bytes`);
    const buf = readFileSync(fd);
    if (maxBytes !== undefined && buf.byteLength > maxBytes) throw new CvError(1, `${label}: exceeds ${maxBytes} bytes`);
    return buf;
  } finally { closeSync(fd); }
}

export function readInputBytes(from: string, maxBytes?: number): Buffer {
  if (from !== '-') return readFileNoFollow(from, from, maxBytes);
  const buf = readFileSync(0);
  if (maxBytes !== undefined && buf.byteLength > maxBytes) throw new CvError(1, `stdin: exceeds ${maxBytes} bytes`);
  return buf;
}

export function decodeUtf8Strict(buf: Buffer, label: string): string {
  if (buf.includes(0)) throw new CvError(1, `${label}: contains NUL byte (binary file)`);
  try { return new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(buf); }
  catch { throw new CvError(1, `${label}: invalid UTF-8`); }
}

export function writeAtomic(filePath: string, data: string | Buffer, mode = 0o644): void {
  const dir = dirname(filePath);
  mkdirSync(dir, { recursive: true });
  const temp = join(dir, `.${basename(filePath)}.${process.pid}.${randomBytes(4).toString('hex')}.tmp`);
  const fd = openSync(temp, O_WR_EXCL, mode);
  try {
    writeFileSync(fd, data);
    fsyncSync(fd);
    closeSync(fd);
    renameSync(temp, filePath);
  } catch (e) {
    try { closeSync(fd); } catch { /* ignore */ }
    try { unlinkSync(temp); } catch { /* ignore */ }
    throw new CvError(2, `cannot write ${filePath}: ${(e as Error).message}`);
  }
}

function rollback(backups: Map<string, string | null>): void {
  for (const [abs, prev] of backups) {
    try { if (prev === null) unlinkSync(abs); else writeAtomic(abs, prev); } catch { /* ignore */ }
  }
}

function commitWithRollback(root: string, paths: string[], msg: string, backups: Map<string, string | null>): void {
  try { commitPaths(root, paths, msg); } catch (e) { rollback(backups); throw e; }
}

function assertClean(rules: readonly Rule[], label: string, text: string, checkContacts: boolean): void {
  const p = screenLine(rules, label, { checkRules: true, checkContacts });
  if (p) throw new CvError(1, `${label}: ${p.reason}`);
  const h = screenText(rules, text, { checkRules: true, checkContacts })[0];
  if (h) throw new CvError(1, `${label}${h.line ? `:${h.line}` : ''}: ${h.reason}`);
}

function writeNewFile(cfg: Config, rel: string, data: string | Buffer, msg: string): { path: string } {
  withLock(lockPath(), () => {
    const root = assertGitRepo(cfg.vault);
    const abs = assertNoSymlinkPath(root, rel);
    if (existsSync(abs)) throw new CvError(3, `${rel}: already exists`);
    writeAtomic(abs, data);
    commitWithRollback(root, [rel], msg, new Map([[abs, null]]));
  });
  return { path: rel };
}

function readPlan(from: string): Record<string, unknown>[] {
  let parsed: unknown;
  try { parsed = JSON.parse(decodeUtf8Strict(readInputBytes(from), from)); }
  catch (e) { if (e instanceof CvError) throw e; throw new CvError(2, `${from}: invalid JSON`); }
  const edits = (parsed as { edits?: unknown } | null)?.edits;
  if (!Array.isArray(edits) || edits.some((x) => !x || typeof x !== 'object')) {
    throw new CvError(2, `${from}: plan must contain an "edits" array of objects`);
  }
  return edits as Record<string, unknown>[];
}

export function addNote(cfg: Config, relArg: string, from: string): { path: string } {
  const preset = getPreset(cfg.mode);
  const rel = validateRelPath(relArg);
  const ok = isWritableNotePath(preset, rel, false);
  if (!ok.ok) throw new CvError(ok.code, ok.reason);
  const text = decodeUtf8Strict(readInputBytes(from), from);
  const fm = parseFrontMatter(text);
  if (fm?.error) throw new CvError(1, `${rel}: ${fm.error}`);
  if (fm?.data) {
    const err = validateFrontMatter(preset, fm.data)[0];
    if (err) throw new CvError(1, `${rel}: ${err}`);
  }
  assertClean(loadRules(cfg.vault, cfg.mode).rules, rel, text, preset.noPersonalData);
  return writeNewFile(cfg, rel, stampSourceBullets(text), `cvault: add ${rel}`);
}

export function appendLines(cfg: Config, from: string): { updated: { path: string; added: number }[] } {
  const preset = getPreset(cfg.mode);
  const edits = readPlan(from).map((e, i) => {
    if (typeof e.path !== 'string' || typeof e.heading !== 'string' || !Array.isArray(e.lines) || e.lines.some((l) => typeof l !== 'string')) {
      throw new CvError(2, `edit[${i}]: requires path, heading, and string lines`);
    }
    const rel = validateRelPath(e.path);
    const ok = isWritableNotePath(preset, rel, true);
    if (!ok.ok) throw new CvError(ok.code, ok.reason);
    return { path: rel, heading: e.heading, lines: e.lines as string[] };
  });
  const { rules } = loadRules(cfg.vault, cfg.mode);
  for (const e of edits) assertClean(rules, e.path, [e.heading, ...e.lines].join('\n'), preset.noPersonalData);

  return withLock(lockPath(), () => {
    const root = assertGitRepo(cfg.vault);
    const orig = new Map<string, string>();
    const cur = new Map<string, string>();
    const counts = new Map<string, number>();
    for (const e of edits) {
      let text = cur.get(e.path);
      if (text === undefined) {
        text = decodeUtf8Strict(readFileNoFollow(assertNoSymlinkPath(root, e.path), e.path), e.path);
        orig.set(e.path, text);
      }
      const res = appendSectionLines(text, e.heading, e.lines);
      cur.set(e.path, res.text);
      counts.set(e.path, (counts.get(e.path) ?? 0) + res.added.length);
    }
    const updated: { path: string; added: number }[] = [];
    const backups = new Map<string, string | null>();
    for (const [rel, next] of cur) {
      const prev = orig.get(rel)!;
      if (next === prev) continue;
      backups.set(join(root, rel), prev);
      writeAtomic(join(root, rel), next);
      updated.push({ path: rel, added: counts.get(rel) ?? 0 });
    }
    if (updated.length > 0) {
      commitWithRollback(root, updated.map((u) => u.path), `cvault: append ${updated.map((u) => u.path).join(', ')}`, backups);
    }
    return { updated };
  });
}

type RewriteEdit =
  | { kind: 'replace'; path: string; heading: string; lines: string[] }
  | { kind: 'remove'; path: string; heading: string; keptIn: string }
  | { kind: 'property'; path: string; property: string; value: unknown };

function isSubseq(needle: string[], hay: string[]): boolean {
  let i = 0;
  for (const line of needle) { while (i < hay.length && hay[i] !== line) i++; if (i++ >= hay.length) return false; }
  return true;
}

function lineDiff(before: string, after: string): string {
  const a = before.split(/\r?\n/);
  const b = after.split(/\r?\n/);
  return [...a.filter((l) => !b.includes(l)).map((l) => `- ${l}`), ...b.filter((l) => !a.includes(l)).map((l) => `+ ${l}`)].join('\n');
}

export function rewriteNotes(
  cfg: Config,
  from: string,
  yes: boolean,
): { applied: boolean; changes: { path: string; summary: string; diff: string }[] } {
  if (cfg.mode !== 'team') throw new CvError(1, 'note rewrite is only allowed in team mode');
  requireReviewBranch(cfg.vault);
  const preset = getPreset('team');
  const edits: RewriteEdit[] = readPlan(from).map((e, i) => {
    if (typeof e.path !== 'string') throw new CvError(2, `edit[${i}]: requires path`);
    const rel = validateRelPath(e.path);
    const ok = isWritableNotePath(preset, rel, true);
    if (!ok.ok) throw new CvError(ok.code, ok.reason);
    if (e.remove === true && typeof e.heading === 'string' && typeof e.keptIn === 'string') {
      return { kind: 'remove', path: rel, heading: e.heading, keptIn: validateRelPath(e.keptIn) };
    }
    if (typeof e.heading === 'string' && Array.isArray(e.lines) && e.lines.every((l) => typeof l === 'string')) {
      return { kind: 'replace', path: rel, heading: e.heading, lines: e.lines as string[] };
    }
    if (typeof e.property === 'string' && 'value' in e) return { kind: 'property', path: rel, property: e.property, value: e.value };
    throw new CvError(2, `edit[${i}]: invalid rewrite edit shape`);
  });
  const editedPaths = new Set(edits.map((e) => e.path));
  for (const e of edits) {
    if (e.kind === 'remove' && editedPaths.has(e.keptIn)) throw new CvError(1, `${e.path}: keptIn cannot be edited in the same plan`);
  }
  const { rules } = loadRules(cfg.vault, 'team');

  const compute = (root: string) => {
    const orig = new Map<string, string>();
    const cur = new Map<string, string>();
    const notes = new Map<string, string[]>();
    const kept = new Set<string>();
    const read = (rel: string) => decodeUtf8Strict(readFileNoFollow(assertNoSymlinkPath(root, rel), rel), rel);
    const load = (rel: string) => cur.get(rel) ?? (() => { const t = read(rel); orig.set(rel, t); cur.set(rel, t); return t; })();
    for (const e of edits) {
      const prev = load(e.path);
      if (e.kind === 'replace') {
        assertClean(rules, e.path, [e.heading, ...e.lines].join('\n'), true);
        const next = replaceSection(prev, e.heading, e.lines);
        if (next !== prev) { cur.set(e.path, next); notes.set(e.path, [...(notes.get(e.path) ?? []), `replace ${e.heading}`]); }
      } else if (e.kind === 'property') {
        assertClean(rules, e.path, `${e.property}: ${JSON.stringify(e.value)}`, true);
        const next = setFrontMatterProperty(prev, e.property, e.value);
        const fm = parseFrontMatter(next);
        if (fm?.error) throw new CvError(1, `${e.path}: ${fm.error}`);
        const err = fm?.data ? validateFrontMatter(preset, fm.data)[0] : undefined;
        if (err) throw new CvError(1, `${e.path}: ${err}`);
        if (next !== prev) { cur.set(e.path, next); notes.set(e.path, [...(notes.get(e.path) ?? []), `set ${e.property}`]); }
      } else {
        const keptText = read(e.keptIn);
        const rem = removeSection(prev, e.heading);
        if (!rem) continue;
        if (!isSubseq(rem.removedLines, sectionNonBlankLines(keptText, e.heading))) {
          throw new CvError(1, `${e.path}: removed section "${e.heading}" is not fully kept in ${e.keptIn}`);
        }
        cur.set(e.path, rem.text);
        kept.add(e.keptIn);
        notes.set(e.path, [...(notes.get(e.path) ?? []), `remove ${e.heading} (kept in ${e.keptIn})`]);
      }
    }
    const changes = [...cur.entries()]
      .filter(([rel, next]) => next !== orig.get(rel))
      .map(([rel, next]) => ({ path: rel, summary: (notes.get(rel) ?? []).join('; '), diff: lineDiff(orig.get(rel)!, next) }));
    return { orig, cur, kept, changes };
  };

  const preview = compute(assertGitRepo(cfg.vault));
  if (!yes) return { applied: false, changes: preview.changes };

  return withLock(lockPath(), () => {
    const root = assertGitRepo(cfg.vault);
    requireReviewBranch(root);
    const plan = compute(root);
    for (const [rel, text] of preview.orig) {
      if (plan.orig.get(rel) !== text) throw new CvError(2, `${rel}: changed after preview; run again`);
    }
    if (plan.changes.length === 0) return { applied: true, changes: [] };
    const backups = new Map<string, string | null>();
    const toCommit = plan.changes.map((c) => c.path);
    for (const c of plan.changes) {
      backups.set(join(root, c.path), plan.orig.get(c.path)!);
      writeAtomic(join(root, c.path), plan.cur.get(c.path)!);
    }
    const dirty = changedPaths(root);
    // A keptIn file moved away since the check must not have its deletion committed.
    for (const k of plan.kept) if (dirty.has(k) && !toCommit.includes(k) && existsSync(join(root, k))) toCommit.push(k);
    commitWithRollback(root, toCommit, `cvault: rewrite ${plan.changes.map((c) => c.path).join(', ')}`, backups);
    return { applied: true, changes: plan.changes };
  });
}

export function addSource(cfg: Config, from: string, toArg: string): { path: string } {
  const preset = getPreset(cfg.mode);
  const rel = validateRelPath(toArg);
  if (!rel.startsWith('sources/')) throw new CvError(1, `${rel}: source destination must be under sources/`);
  if (!rel.endsWith('.md')) throw new CvError(1, `${rel}: source must be a .md file`);
  const buf = readInputBytes(from, MAX_SOURCE_BYTES);
  const text = decodeUtf8Strict(buf, from);
  assertClean(loadRules(cfg.vault, cfg.mode).rules, rel, text, preset.noPersonalData);
  return writeNewFile(cfg, rel, buf, `cvault: source ${rel}`);
}
