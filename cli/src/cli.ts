import { readFileSync } from 'node:fs';
import { parseArgs, type ParseArgsConfig } from 'node:util';
import { checkVault, formatFindings } from './check.ts';
import { CvError, loadConfig, lockPath } from './config.ts';
import { gitPush, stageAndCommitMarkdown } from './git.ts';
import { initVault } from './init.ts';
import { isMode, type Mode } from './presets.ts';
import { maskSensitive } from './screen.ts';
import { addNote, addSource, appendLines, rewriteNotes, withLock } from './write.ts';

const HELP = `Usage: cvault <command> [options]

Commands:
  init --vault <path> --mode personal|team [--obsidian <dir>] [--json]
  note add <relpath> --from <file|-> [--json]
  note append --from <plan.json|-> [--json]
  note rewrite --from <plan.json|-> [--yes] [--json]
  source add <file|-> --to <sources/...> [--json]
  check [<path>] [--ci] [--base <sha>] [--staged] [--mode personal|team] [--json]
  commit [-m <msg>] [--push] [--json]

Options:
  --version    Print version and exit
  -h, --help   Print help and exit`;

type FlagMap = Record<string, string | boolean | undefined>;

function parse(args: string[], options: NonNullable<ParseArgsConfig['options']>, allowPositionals = false): { values: FlagMap; positionals: string[] } {
  try {
    const res = parseArgs({ args, options, allowPositionals, strict: true });
    return { values: res.values as FlagMap, positionals: res.positionals };
  } catch (e) {
    throw new CvError(2, (e as Error).message);
  }
}

const str = (v: FlagMap, k: string): string | undefined => (typeof v[k] === 'string' ? v[k] : undefined);
const req = (v: FlagMap, k: string, usage: string): string => {
  const val = str(v, k);
  if (!val) throw new CvError(2, `--${k} ${usage} is required`);
  return val;
};
const parseMode = (raw: string | undefined, required: boolean): Mode | undefined => {
  if (raw === undefined) { if (required) throw new CvError(2, '--mode personal|team is required'); return undefined; }
  if (!isMode(raw)) throw new CvError(2, `invalid --mode "${raw}"; expected personal or team`);
  return raw;
};
const emit = (json: boolean, data: unknown, text: string): void => {
  const out = json ? JSON.stringify(data) : text;
  if (out || json) process.stdout.write(`${out}\n`);
};

export function run(argv: string[]): number {
  const wantJson = argv.includes('--json');
  try {
    if (argv.length === 0 || argv[0] === '-h' || argv[0] === '--help') { emit(false, null, HELP); return 0; }
    if (argv[0] === '--version') {
      const pkg = JSON.parse(readFileSync(new URL('../package.json', import.meta.url), 'utf8')) as { version: string };
      emit(false, null, pkg.version);
      return 0;
    }
    const [cmd, ...rest] = argv;
    if (cmd === 'init') {
      const { values: v } = parse(rest, { vault: { type: 'string' }, mode: { type: 'string' }, obsidian: { type: 'string' }, json: { type: 'boolean', default: false } });
      const res = initVault({ vault: req(v, 'vault', '<path>'), mode: parseMode(str(v, 'mode'), true)!, obsidian: str(v, 'obsidian') });
      if (res.warning) process.stderr.write(`${res.warning}\n`);
      emit(v.json === true, res, `initialized ${res.mode} vault at ${res.vault}`);
      return 0;
    }
    if (cmd === 'note') {
      const [sub, ...subArgs] = rest;
      if (sub === 'add') {
        const { values: v, positionals: p } = parse(subArgs, { from: { type: 'string' }, json: { type: 'boolean', default: false } }, true);
        if (!p[0] || p.length !== 1) throw new CvError(2, 'usage: cvault note add <relpath> --from <file|->');
        const res = addNote(loadConfig(), p[0], req(v, 'from', '<file|->'));
        emit(v.json === true, res, `added ${res.path}`);
        return 0;
      }
      if (sub === 'append') {
        const { values: v } = parse(subArgs, { from: { type: 'string' }, json: { type: 'boolean', default: false } });
        const res = appendLines(loadConfig(), req(v, 'from', '<plan.json|->'));
        emit(v.json === true, res, res.updated.length === 0 ? 'no change' : res.updated.map((u) => `updated ${u.path} (+${u.added})`).join('\n'));
        return 0;
      }
      if (sub === 'rewrite') {
        const { values: v } = parse(subArgs, { from: { type: 'string' }, yes: { type: 'boolean', default: false }, json: { type: 'boolean', default: false } });
        const res = rewriteNotes(loadConfig(), req(v, 'from', '<plan.json|->'), v.yes === true);
        emit(v.json === true, res, res.changes.length === 0 ? 'no change' : res.changes.map((c) => `${c.path}: ${c.summary}\n${c.diff}`).join('\n'));
        return 0;
      }
      throw new CvError(2, `unknown note subcommand: ${sub ?? '(none)'}`);
    }
    if (cmd === 'source') {
      const [sub, ...subArgs] = rest;
      if (sub !== 'add') throw new CvError(2, `unknown source subcommand: ${sub ?? '(none)'}`);
      const { values: v, positionals: p } = parse(subArgs, { to: { type: 'string' }, json: { type: 'boolean', default: false } }, true);
      if (!p[0] || p.length !== 1) throw new CvError(2, 'usage: cvault source add <file|-> --to <sources/...>');
      const res = addSource(loadConfig(), p[0], req(v, 'to', '<sources/...>'));
      emit(v.json === true, res, `added ${res.path}`);
      return 0;
    }
    if (cmd === 'check') {
      const { values: v, positionals: p } = parse(rest, {
        ci: { type: 'boolean', default: false }, base: { type: 'string' },
        staged: { type: 'boolean', default: false }, mode: { type: 'string' }, json: { type: 'boolean', default: false },
      }, true);
      if (p.length > 1) throw new CvError(2, 'usage: cvault check [<path>] [options]');
      const res = checkVault({ path: p[0], ci: v.ci === true, base: str(v, 'base'), staged: v.staged === true, mode: parseMode(str(v, 'mode'), false) });
      const masked = { ok: res.ok, mode: res.mode, findings: res.findings.map((f) => ({ ...f, message: maskSensitive(f.message) })) };
      emit(v.json === true, masked, formatFindings(res, v.ci === true));
      return res.ok ? 0 : 1;
    }
    if (cmd === 'commit') {
      const { values: v } = parse(rest, { message: { type: 'string', short: 'm' }, push: { type: 'boolean', default: false }, json: { type: 'boolean', default: false } });
      const cfg = loadConfig();
      const files = withLock(lockPath(), () => stageAndCommitMarkdown(cfg.vault, str(v, 'message') || 'cvault: commit notes'));
      if (v.push === true && cfg.mode === 'team') gitPush(cfg.vault);
      emit(v.json === true, { committed: files.length > 0, files }, files.length === 0 ? 'nothing to commit' : `committed ${files.length} file(s)`);
      return 0;
    }
    throw new CvError(2, `unknown command: ${cmd}\n${HELP}`);
  } catch (e) {
    const code = e instanceof CvError ? e.exitCode : 2;
    const msg = maskSensitive(e instanceof Error ? e.message : String(e));
    if (wantJson) emit(true, { ok: false, error: msg, exitCode: code }, '');
    else process.stderr.write(`${msg}\n`);
    return code;
  }
}
