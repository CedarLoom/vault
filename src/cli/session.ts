// `cvault session start|end`, which a product's hooks run on each host's session start and end.
//   cvault session start --schema <file>     reads one session as JSON on stdin, {folders}, writes the vault's
//                                           schema.json from the file when it has none, creates what is missing of
//                                           the vault, its .gitignore lines included outside a team vault, and prints the context it starts with: `vault: <path> (config
//                                           <file>).`, then the root files the schema's context names, in order. An
//                                           error, such as of the vault's schema.json, goes into that text, so the
//                                           agent can tell the user.
//   cvault session end                          reads one session as JSON on stdin, {host, sessionId, transcriptPath, cwd,
//                                           folders, once}, leaves one pointer to it in the vault's inbox/ and starts
//                                           `cvault session commit` detached, so the end returns at once: a host gives
//                                           its session-end hooks a short budget, such as 1.5 s in Claude Code.
//   cvault session commit                       commits the vault's changed notes as `cvault: session edits in <paths>`
//                                           (commitSession) and prints each path it committed.
// The pointer names the session and its transcript; it copies nothing from it. The config's sessions key turns both
// off, or limits them to sessions in listed folders: a session outside gets no context and leaves
// no pointer, and touches neither the vault nor the config folder. Exit 0, 2 on a bad call or an error.
import { spawn } from 'node:child_process';
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { dirname, isAbsolute, join, relative, resolve, sep } from 'node:path';
import { commitSession, createSchema, ensureVault, heldBack, expandHome, ignoreRaw, isHost, isSessionId, loadSchema, realPath, vaultFolder, writePointer } from '../core/index.ts';
import type { Config } from '../schema/index.ts';
import { configFile, configHome, readConfig, resolveVault } from './config.ts';

// The root files the schema's context names, so every skill and the daily run work by them; a missing one is left out.
// room: the characters the rest of the context leaves below the cut.
function guide(vault: string, files: readonly string[], room: number) {
  const how = 'Follow these files in all work on the vault and its notes.';
  let texts;
  try {
    texts = files.flatMap((name) => {
      try {
        return [readFileSync(join(vault, name), 'utf8').trim()];
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'ENOENT') return [];
        throw error;
      }
    });
  } catch (error) {
    return `cvault: cannot load ${files.join(', ')}: ${(error as Error).message}. Tell the user, and work on the vault only once they are fixed.`;
  }
  if (texts.length === 0) return '';
  const text = `${how}\n\n${texts.join('\n\n')}`;
  // Claude Code cuts hook context over 10,000 characters to a preview, so longer files are named instead.
  return text.length < room ? text : `Read ${files.map((name) => join(vault, name)).join(', ')} before any work on the vault. ${how}`;
}

// The context line naming the notes the session commit holds back for a rule, the first 20 and how many more, or why
// they were not checked; empty for none. Its error never costs the session its context.
function held(vault: string) {
  let notes;
  try {
    notes = heldBack(configHome(), vault);
  } catch (error) {
    return `\nheld-back notes not checked: ${(error as Error).message}`.replace(/[\0-\x09\x0b-\x1f\x7f]/g, '?');
  }
  if (notes.length === 0) return '';
  const named = notes.slice(0, 20).map(({ note, rule }) => `${note} (${rule})`.replace(/[\0-\x1f\x7f]/g, '?'));
  const more = notes.length > 20 ? ` and ${notes.length - 20} more` : '';
  return `\nheld back, uncommitted for a rule: ${named.join(', ')}${more}. Tell the user; a fixed line goes into the next session commit.`;
}

// The context a session starts with, empty for a session outside the sessions key. It never throws: an error is
// surfaced to the session.
async function start(schema: string, folders: unknown) {
  try {
    const parsed = readConfig();
    if (parsed === null) return `cvault: no vault set up yet (no ${configFile()}). Set one up when the user asks: cvault init --vault <path> --schema <file>.`;
    if (outside(parsed.sessions, folders)) return '';
    const vault = vaultFolder(resolveVault(parsed).vault, configFile());
    await createSchema(configHome(), vault, schema, { client: 'cvault' });
    ensureVault(vault, configFile());
    // A team vault gets them from cvault init or ensure: its check of the review branch asks the remote.
    const ignore = (parsed.profile ?? 'personal') === 'team' ? undefined : await ignoreRaw(configHome(), vault, { client: 'cvault' });
    const head = `vault: ${vault} (config ${configFile()}).${ignore ? `\n${ignore}` : ''}${held(vault)}`;
    const context = guide(vault, loadSchema(vault).context, 9000 - head.length);
    return context === '' ? head : `${head}\n\n${context}`;
  } catch (error) {
    return `cvault: ${(error as Error).message}`;
  }
}

// Whether the path is the folder or lies below it, with symlinks resolved, so a link out of the folder counts as outside.
// A folder that does not resolve, listed or the session's own, as on a symlink loop, holds no session.
function inside(dir: string, path: string) {
  let up;
  try {
    up = relative(realPath(dir), realPath(path));
  } catch {
    return false;
  }
  return up.split(sep)[0] !== '..' && !isAbsolute(up);
}

// Whether the sessions key leaves the session out: "off" leaves every session out; under allow, a session is in only
// when it names at least one folder and each lies in a listed one. folders: every folder the session names.
// The schema allows only "off" or a list of folders, each absolute or starting with ~/.
function outside(sessions: Config['sessions'], folders: unknown) {
  if (sessions === 'off') return true;
  if (sessions === undefined) return false;
  const allow = sessions.allow.map((dir) => resolve(expandHome(dir)));
  const list = Array.isArray(folders) ? folders : [];
  return !(list.length > 0 && list.every((f) => typeof f === 'string' && isAbsolute(f) && allow.some((dir) => inside(dir, f))));
}

type Ended = { host?: unknown; sessionId?: unknown; transcriptPath?: unknown; cwd?: unknown; folders?: unknown; once?: unknown };

// Leaves one pointer to the session in inbox/, unless the sessions key leaves it out, then starts the commit of the
// vault's changed notes detached (commit), on every end; a later end of a session whose vault is gone does nothing.
// The commit outlives the end and the host's hook; its errors go nowhere, and the next end tries again.
// once: the host ends a session on every turn, so one empty mark per session in <config folder>/<host>/ keeps it to the
// first pointer. The mark outlives the pointer's move out of inbox/ and keeps the inbox to one pointer per session.
async function end({ host, sessionId, transcriptPath, cwd, folders = [cwd], once = false }: Ended) {
  const parsed = readConfig();
  if (parsed === null || outside(parsed.sessions, folders)) return;
  const config = resolveVault(parsed);
  if (!isHost(host)) throw new Error(`unusable host: ${JSON.stringify(host)}`);
  if (!isSessionId(sessionId)) throw new Error(`unusable session id: ${JSON.stringify(sessionId)}`);
  const mark = once === true ? join(configHome(), host, sessionId) : null;
  if (mark === null || !existsSync(mark)) {
    // A missing vault fails before the mark, so the next end after it is back writes the pointer.
    vaultFolder(config.vault, configFile());
    pointer(config.vault, mark, { host, sessionId, transcriptPath, cwd });
  } else if (!existsSync(config.vault)) return;
  // A spawn that fails, such as for want of processes, leaves the commit to the next end. The commit gets the vault
  // this end wrote to, and commits nothing when the config names another by the time it reads it.
  spawn(process.execPath, [...process.execArgv, process.argv[1] as string, 'session', 'commit'], {
    detached: true, stdio: 'ignore', env: { ...process.env, [ENDED_VAULT]: config.vault },
  }).on('error', () => {}).unref();
}

// The environment variable through which an end names its vault to the commit it starts.
const ENDED_VAULT = 'CVAULT_ENDED_VAULT';

// Commits the configured vault's changed notes and prints each path committed.
async function commit() {
  const parsed = readConfig();
  if (parsed === null) throw new Error(`no config at ${configFile()}; run: cvault init --vault <path>`);
  const { vault: named } = resolveVault(parsed);
  const ended = process.env[ENDED_VAULT];
  if (ended !== undefined && ended !== named) throw new Error(`the session ended in the vault ${ended}, and the config now names ${named}`);
  const vault = vaultFolder(named, configFile());
  for (const path of await commitSession(configHome(), vault, { client: 'cvault' })) console.log(path);
}

// Writes the session's pointer, after its mark when it has one.
function pointer(vault: string, mark: string | null, session: Parameters<typeof writePointer>[2]) {
  if (mark !== null) {
    mkdirSync(dirname(mark), { recursive: true });
    try {
      writeFileSync(mark, '', { flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return;
      throw error;
    }
  }
  try {
    writePointer(vault, configFile(), session);
  } catch (error) {
    // Without its pointer the mark would block every later end of the session.
    if (mark !== null) unlinkSync(mark);
    throw error;
  }
}

const usage = 'usage: cvault session start --schema <file> | cvault session end | cvault session commit';

// The session JSON object on stdin.
function input(): Record<string, unknown> {
  const value = JSON.parse(readFileSync(0, 'utf8') || '{}');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('the session must be a JSON object');
  return value;
}

export async function session(args: string[]): Promise<number> {
  const [step, flag, schema, ...rest] = args;
  const starts = step === 'start' && flag === '--schema' && schema !== undefined && rest.length === 0;
  if (!starts && ((step !== 'end' && step !== 'commit') || args.length !== 1)) {
    console.error(usage);
    return 2;
  }
  try {
    if (starts) {
      const line = await start(schema, input().folders);
      if (line !== '') console.log(line);
    } else if (step === 'end') await end(input());
    else await commit();
  } catch (error) {
    console.error(`cvault session: ${(error as Error).message}`);
    return 2;
  }
  return 0;
}
