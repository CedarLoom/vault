// `cvault session start|end`, which hooks/hook.mjs runs on each host's session start and end.
//   cvault session start --templates <folder> --schema <file>
//                                           reads one session as JSON on stdin, {folders}, writes the vault's
//                                           schema.json from the file when it has none, and prints the context it
//                                           starts with: the vault, the core file of the plugin's templates folder, and
//                                           the user's rules and goals. An error, such as of the vault's schema.json,
//                                           goes into that text, so the agent can tell the user.
//   cvault session end                          reads one session as JSON on stdin, {host, sessionId, transcriptPath, cwd,
//                                           folders, once}, and leaves one pointer to it in the vault's inbox/.
// The pointer names the session and its transcript; it copies nothing from it. The config's sessions key turns both
// off, or limits them to sessions in listed folders: a session outside gets no context and leaves
// no pointer, and touches neither the vault nor the config folder. Exit 0, 2 on a bad call or an error.
import { existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from 'node:fs';
import { isAbsolute, join, relative, resolve, sep } from 'node:path';
import { createSchema, ensureVault, expandHome, isHost, isSessionId, loadSchema, realPath, writePointer } from '@vault/core';
import type { Config } from '@vault/schema';
import { configFile, configHome, readConfig, resolveVault, updateConfig } from './config.ts';

// The user's rules and goals, so every skill and the daily run work by them.
// room: the characters the rest of the context leaves below the cut.
function guide(vault: string, room: number) {
  const how = 'Follow the rules in all work on the vault and its notes; weigh the work against the goals.';
  let text;
  try {
    text = `${how}\n\n${['rules.md', 'goals.md'].map((name) => readFileSync(join(vault, name), 'utf8').trim()).join('\n\n')}`;
  } catch (error) {
    return `second-brain: cannot load the rules and goals: ${(error as Error).message}. Tell the user, and work on the vault only once they are fixed.`;
  }
  // Claude Code cuts hook context over 10,000 characters to a preview, so longer files are named instead.
  return text.length < room ? text : `Read ${join(vault, 'rules.md')} and ${join(vault, 'goals.md')} before any work on the vault. ${how}`;
}

// The context line a session starts with, empty for a session outside the sessions key. It never throws: an error is
// surfaced to the session.
async function start(dir: string, schema: string, folders: unknown) {
  try {
    const parsed = readConfig();
    if (parsed === null) {
      return `second-brain: no vault set up yet (no ${configFile()}). When the user asks for one, have them run the second-brain brain-setup skill (/second-brain:brain-setup in Claude Code and Copilot CLI, $brain-setup in Codex, /brain-setup in Antigravity).`;
    }
    if (outside(parsed.sessions, folders)) return '';
    const config = resolveVault(parsed);
    const vault = ensureVault(config.vault, configFile());
    await createSchema(configHome(), vault, schema, { client: 'cvault' });
    loadSchema(vault);
    let notice = '';
    if (Object.hasOwn(parsed, 'people')) {
      if (parsed.people === 'roles') {
        notice = '\nsecond-brain notice: roles mode is gone; real names are written in the vault from now on. Tell the user once.';
      }
      updateConfig((data) => {
        delete data.people;
      });
    }
    const head = `second-brain vault: ${vault} (config ${configFile()}).\nsecond-brain core: file ${join(dir, 'core.md')}.${notice}`;
    return `${head}\n\n${guide(config.vault, 9000 - head.length)}`;
  } catch (error) {
    return `second-brain: ${(error as Error).message}`;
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

// Leaves one pointer to the session in inbox/, unless the sessions key leaves it out.
// once: the host ends a session on every turn, so one empty mark per session in <config folder>/<host>/ keeps it to the
// first pointer. The mark outlives the pointer's move out of inbox/ and keeps the vault untouched.
function end({ host, sessionId, transcriptPath, cwd, folders = [cwd], once = false }: Ended) {
  const parsed = readConfig();
  if (parsed === null || outside(parsed.sessions, folders)) return;
  const config = resolveVault(parsed);
  if (!isHost(host)) throw new Error(`unusable host: ${JSON.stringify(host)}`);
  if (!isSessionId(sessionId)) throw new Error(`unusable session id: ${JSON.stringify(sessionId)}`);
  const mark = once === true ? join(configHome(), host, sessionId) : null;
  // A later end has nothing to write, so it needs no vault.
  if (mark !== null && existsSync(mark)) return;
  // A missing vault fails before the mark, so the next end after it is back writes the pointer.
  ensureVault(config.vault, configFile());
  if (mark !== null) {
    mkdirSync(join(configHome(), host), { recursive: true });
    try {
      writeFileSync(mark, '', { flag: 'wx' });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'EEXIST') return;
      throw error;
    }
  }
  try {
    writePointer(config.vault, configFile(), { host, sessionId, transcriptPath, cwd });
  } catch (error) {
    // Without its pointer the mark would block every later end of the session.
    if (mark !== null) unlinkSync(mark);
    throw error;
  }
}

const usage = 'usage: cvault session start --templates <folder> --schema <file> | cvault session end';

// The session JSON object on stdin.
function input(): Record<string, unknown> {
  const value = JSON.parse(readFileSync(0, 'utf8') || '{}');
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('the session must be a JSON object');
  return value;
}

export async function session(args: string[]): Promise<number> {
  const [step, flag, dir, schemaFlag, schema, ...rest] = args;
  const starts = step === 'start' && flag === '--templates' && dir !== undefined && schemaFlag === '--schema' && schema !== undefined &&
    rest.length === 0;
  if (!starts && (step !== 'end' || args.length !== 1)) {
    console.error(usage);
    return 2;
  }
  try {
    if (starts) {
      const line = await start(dir, schema, input().folders);
      if (line !== '') console.log(line);
    } else end(input());
  } catch (error) {
    console.error(`cvault session: ${(error as Error).message}`);
    return 2;
  }
  return 0;
}
