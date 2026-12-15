// The confirmation tokens of the in-place edits a human must approve (ADR-002): a preview issues one for the change it
// shows, and the edit takes it once. A token is 128 random bits as 32 hex digits. Its grant lies in the config folder as
// `tokens/<sha256 of the token>.json`, readable only by the user: the op, the line's block id or the Health finding's
// id, the date the edit writes and `bind`, a hash of the vault's real path and the change (for a tick the note path,
// line number and line before and after the edit; for a supersede those and the new line as given and as written; for
// a health answer or its undo the changes; for a forget each note's path, bytes before and text after), never their
// text. A forget's id is `person`, never the person's note: an unused grant stays in the folder.
// The token guides an agent to show the user the change first; it is no boundary against the agent, which reads it.
import { createHash, randomBytes } from 'node:crypto';
import {
  chmodSync, closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readdirSync, readFileSync, unlinkSync,
  writeFileSync,
} from 'node:fs';
import { join } from 'node:path';

// A token that is missing, used, for another line, or whose line changed after its preview. The edit writes nothing.
export class TokenError extends Error {
  name = 'TokenError';
}

// What a token allows: the op, the block id of its line or the Health id, the date the edit writes and the hash of the
// change shown.
export type Grant = { op: 'tick' | 'forget' | 'supersede' | 'answer' | 'undo'; id: string; date: string; bind: string };
const ops: unknown[] = ['tick', 'forget', 'supersede', 'answer', 'undo'];

const sha256 = (text: string) => createHash('sha256').update(text).digest('hex');
const code = (error: unknown) => (error as NodeJS.ErrnoException).code;
const folder = (home: string) => join(home, 'tokens');
const file = (home: string, token: string) => join(folder(home), `${sha256(token)}.json`);

// The hash a grant binds its change with: the parts joined by NUL, so no two lists of parts give the same input.
export const bindOf = (parts: string[]) => sha256(parts.join('\0'));

// Issues a token for the grant and returns it. The folder `tokens/` is made, or kept, with mode 0700; the grant file
// appears by an exclusive create.
export function issue(home: string, grant: Grant) {
  const dir = folder(home);
  try {
    mkdirSync(dir, 0o700);
  } catch (error) {
    if (code(error) !== 'EEXIST') throw error;
  }
  if (!lstatSync(dir).isDirectory()) throw new Error(`${dir} is not a folder`);
  chmodSync(dir, 0o700);
  const token = randomBytes(16).toString('hex');
  const fd = openSync(file(home, token), constants.O_WRONLY | constants.O_CREAT | constants.O_EXCL | constants.O_NOFOLLOW, 0o600);
  try {
    writeFileSync(fd, `${JSON.stringify(grant)}\n`);
    fsyncSync(fd);
  } finally {
    closeSync(fd);
  }
  return token;
}

// The grant of a token. Throws TokenError for a text that is no token, a token never issued or already used, and a
// grant file that is not a regular file with one link or not a grant.
export function grantOf(home: string, token: string): Grant {
  if (!/^[0-9a-f]{32}$/.test(token)) throw new TokenError('refused: no confirmation token; preview the change first');
  let text;
  try {
    const fd = openSync(file(home, token), constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    try {
      const opened = fstatSync(fd);
      if (!opened.isFile() || opened.nlink !== 1) throw new TokenError('refused: the token\'s grant is not a regular file');
      text = readFileSync(fd, 'utf8');
    } finally {
      closeSync(fd);
    }
  } catch (error) {
    if (code(error) === 'ENOENT') throw new TokenError('refused: the token is unknown or was used; preview the change again');
    throw error;
  }
  let grant;
  try {
    grant = JSON.parse(text);
  } catch {}
  if (!ops.includes(grant?.op) || typeof grant.id !== 'string' || typeof grant.date !== 'string' || typeof grant.bind !== 'string') {
    throw new TokenError('refused: the token\'s grant is broken; preview the change again');
  }
  return { op: grant.op, id: grant.id, date: grant.date, bind: grant.bind };
}

// Uses the token up: its grant file goes. Throws when it is gone.
export function redeem(home: string, token: string) {
  unlinkSync(file(home, token));
}

// Removes every unused grant of the op, such as the forget previews a forget made obsolete. A grant file that is no
// regular file or no grant stays.
export function dropGrants(home: string, op: Grant['op']) {
  let names;
  try {
    names = readdirSync(folder(home));
  } catch (error) {
    if (code(error) === 'ENOENT') return;
    throw error;
  }
  for (const name of names.filter((each) => /^[0-9a-f]{64}\.json$/.test(each))) {
    const path = join(folder(home), name);
    let grant;
    try {
      // Read through one descriptor opened without following a link, so the file checked is the file read.
      const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
      try {
        if (!fstatSync(fd).isFile()) continue;
        grant = JSON.parse(readFileSync(fd, 'utf8'));
      } finally {
        closeSync(fd);
      }
    } catch {
      continue;
    }
    if (grant?.op === op) unlinkSync(path);
  }
}
