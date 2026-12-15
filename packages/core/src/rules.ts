// The user's rules in rules.md, applied to the inbox and the notes, by the rule reader and the secret patterns of the
// write screen (screen.ts). Each rule sits under its own heading; a line `Skip: <text>` in a rule names text that marks
// a file the rule forbids (case-insensitive, in the file's name or content; an inbox file's name includes its folder,
// such as web-shop/notes.txt). A line `Skip line: <text>` names text that marks the lines a rule forbids: the inbox
// screen files a .txt or .md file without them and skips any other file, or one with the text in its name, whole. The
// daily run skips a file whole too when the lines its plan files from it hold a Skip term (daily.ts applyPlan).
import { isUtf8 } from 'node:buffer';
import { appendFileSync, existsSync, lstatSync, readdirSync, readFileSync, realpathSync, statSync } from 'node:fs';
import { basename, dirname, join, relative, resolve, sep } from 'node:path';
import { inboxFiles, localDate, moveInto, writeNew } from './inbox.ts';
import { holds, type Rule, rules as readRules, secrets } from './screen.ts';
import { findTranscript } from './vault.ts';

type Terms = 'terms' | 'lineTerms';

// The first rule with a term of the given kinds in the name or content. The name is the file's name, or for an inbox
// file its path in inbox/, so a rule also matches the project folder it sits in.
// shortcut: reads files as UTF-8, so only plain-text content matches; in .msg (UTF-16), .docx, .pdf and other binary
// formats only the name does; the daily run then matches the lines its plan files from them. Decode per format if
// that matters.
function ruleFor(rules: Rule[], name: string, content: string, kinds: Terms[] = ['terms', 'lineTerms']) {
  const text = `${name}\n${content}`;
  return rules.find((rule) => kinds.some((kind) => rule[kind].some((term) => holds(text, term))));
}

// The conflicts block of a daily review, up to the next heading or the end. Its lines name each rule, so it would flag
// itself.
const conflicts = /^### Possible rule conflicts[ \t]*\r?\n[\s\S]*?(?=\n#{1,6} |(?![\s\S]))/gm;

// Logs a file moved to inbox/skipped/: the date, its stored name, the rule and the given fields, never its content.
function log(vault: string, dest: string, ...fields: string[]) {
  const line = [localDate(), basename(dest).replace(/[\t\r\n]/g, ' '), ...fields].join('\t');
  appendFileSync(join(vault, 'skipped.log'), `${line}\n`);
  return line;
}

// Moves an inbox file to inbox/skipped/ without overwriting anything and returns its new path; any other file is
// refused.
function moveSkipped(vault: string, file: string) {
  const inbox = realpathSync(join(vault, 'inbox'));
  const src = resolve(file);
  // The real folder, so a file reached through a symbolic link to a folder counts as outside the inbox. macOS ignores
  // Unicode normalization in names, so the path matches a listed one in any normalization; a symbolic link beside it on
  // Linux stays refused.
  const rel = existsSync(src) && lstatSync(src).isFile() ?
    relative(inbox, join(realpathSync(dirname(src)), basename(src))).split(sep).join('/').normalize('NFC') :
    null;
  if (!rel || !inboxFiles(vault).some((listed) => listed.normalize('NFC') === rel)) {
    throw new Error(`not a file in ${inbox} or one of its folders: ${file}`);
  }
  return moveInto(src, join(inbox, 'skipped'));
}

// Moves the inbox file out of the inbox's way under the rule with that heading, and logs it.
export function skip(vault: string, file: string, heading: string) {
  if (!readRules(vault).some((rule) => rule.heading === heading)) {
    throw new Error(`no rule with the heading "${heading}" in ${join(vault, 'rules.md')}`);
  }
  return log(vault, moveSkipped(vault, file), heading);
}

// Moves the file to inbox/skipped/ and files in its place a copy, with its mode and times, without the lines that hold
// a Skip line term; logs their count, never their text. The log comes first, so a failed copy leaves the original
// logged. A file that changed since it was read stays skipped whole: a copy of the read bytes would miss its new lines.
function dropLines(vault: string, src: string, buf: Buffer, rules: Rule[], heading: string) {
  const dest = moveSkipped(vault, src);
  if (!readFileSync(dest).equals(buf)) return log(vault, dest, heading);
  const terms = rules.flatMap((rule) => rule.lineTerms);
  const lines = buf.toString('utf8').split(/(?<=\n)/);
  const kept = lines.filter((line) => !terms.some((term) => holds(line, term)));
  const line = log(vault, dest, heading, `dropped lines: ${lines.length - kept.length}`);
  try {
    writeNew(src, kept.join(''), statSync(dest));
  } catch (error) {
    throw new Error(`the original is in inbox/skipped/ as ${basename(dest)} and logged, but its copy was not written: ${(error as Error).message}`);
  }
  return line;
}

// The text a rule is matched against: a session pointer whose host gave no transcript path is matched with the path
// its transcript is found at, as if the host had given it, so a rule on the path skips it either way.
function screened(name: string, content: string) {
  if (!/\.json$/i.test(name)) return content;
  let pointer;
  try {
    pointer = JSON.parse(content);
  } catch {
    return content;
  }
  return pointer?.session_id !== undefined && pointer.transcript_path === null ?
    `${content}\n${findTranscript(pointer.agent, pointer.session_id) ?? ''}` :
    content;
}

// The rules of a set-up vault: without rules.md, the screen and the audit stop before they read or move a file.
function vaultRules(vault: string): Rule[] {
  if (!existsSync(join(vault, 'rules.md'))) throw new Error(`no rules.md in ${vault}`);
  return readRules(vault);
}

// Screens the inbox files (inboxFiles) of the vault. A Skip term anywhere skips the file whole; so does a Skip line
// term in its name, or in a file other than valid UTF-8 .txt or .md: mail wraps a sentence over lines, JSON breaks, a
// session pointer stands for a whole transcript and binary formats corrupt. Yields each log line, or the Error of a
// file not screened, so the rest go on; an unreadable inbox folder throws.
export function* screenInbox(vault: string): Generator<string | Error> {
  const rules = vaultRules(vault);
  const inbox = join(vault, 'inbox');
  for (const name of inboxFiles(vault)) {
    try {
      const path = join(inbox, name);
      const buf = readFileSync(path);
      const content = screened(name, buf.toString('utf8'));
      const plain = /\.(txt|md)$/i.test(name) && isUtf8(buf);
      const rule = ruleFor(rules, name, content, ['terms']) ?? ruleFor(rules, name, plain ? '' : content, ['lineTerms']);
      if (rule) {
        yield skip(vault, path, rule.heading);
        continue;
      }
      const lineRule = ruleFor(rules, '', content, ['lineTerms']);
      if (lineRule) yield dropLines(vault, path, buf, rules, lineRule.heading);
    } catch (error) {
      yield new Error(`${name} not screened: ${(error as Error).message}`);
    }
  }
}

// The Markdown notes of the vault outside the inbox, which screenInbox covers, that may break a rule; nothing is moved
// or changed. Yields [note, heading] for a rule, [note, 'line <n>', kind] for a likely secret, or the Error of an entry
// not audited, so the rest go on. The rule check leaves out rules.md and goals.md, which name the rules, and the
// conflicts block of a daily review, which names each rule, so the next audit would flag it. The secret check reads
// every line of every note, fenced code included.
export function* audit(vault: string): Generator<string[] | Error> {
  const rules = vaultRules(vault);
  function* walk(dir: string): Generator<string[] | Error> {
    let entries;
    try {
      entries = readdirSync(dir, { withFileTypes: true });
    } catch (error) {
      yield new Error(`${relative(vault, dir)} not audited: ${(error as Error).message}`);
      return;
    }
    for (const entry of entries) {
      const path = join(dir, entry.name);
      if (entry.name.startsWith('.')) continue;
      if (entry.isDirectory() && path !== join(vault, 'inbox')) yield* walk(path);
      else if (entry.isFile() && entry.name.endsWith('.md')) {
        const note = relative(vault, path);
        let text;
        try {
          text = readFileSync(path, 'utf8');
        } catch (error) {
          yield new Error(`${note} not audited: ${(error as Error).message}`);
          continue;
        }
        const named = dir === vault && (entry.name === 'rules.md' || entry.name === 'goals.md');
        const rule = !named && ruleFor(rules, entry.name, dir === join(vault, 'daily') ? text.replace(conflicts, '') : text);
        if (rule) yield [note, rule.heading];
        const lines = text.split(/\r?\n/);
        for (const [k, line] of lines.entries()) {
          for (const [kind, pattern] of secrets) if (pattern.test(line)) yield [note, `line ${k + 1}`, kind];
        }
      }
    }
  }
  yield* walk(vault);
}
