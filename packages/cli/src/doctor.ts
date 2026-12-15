// `sb doctor`: prints the crontab line that runs the daily command headless at 7:00 in the configured vault, with the
// config folder as SECOND_BRAIN_HOME and as an added folder, as cron passes no SECOND_BRAIN_HOME, and `Bash(sb *)` as
// the only shell commands it allows. A vault or config folder below the home folder is written as `$HOME/...`. It
// writes nothing. On macOS, a vault under ~/Desktop or ~/Documents gets the privacy warning on stderr first. Exit 0,
// 2 on a bad call or an error.
import { homedir } from 'node:os';
import { isAbsolute, relative } from 'node:path';
import { privacyWarning } from '@second-brain/core';
import { configHome, configuredVault } from './config.ts';

// A folder as a double-quoted shell word. A `%` would end the command in a crontab line and a line break the line.
function quoted(folder: string) {
  if (/[%\r\n]/.test(folder)) throw new Error(`a crontab line cannot hold this folder: ${JSON.stringify(folder)}`);
  const below = relative(homedir(), folder);
  const escaped = (text: string) => text.replace(/[\\"$`]/g, '\\$&');
  const home = below !== '' && !below.startsWith('..') && !isAbsolute(below);
  return home ? `"$HOME/${escaped(below)}"` : `"${escaped(folder)}"`;
}

export function doctor(args: string[]): number {
  if (args.length > 0) {
    console.error('usage: sb doctor');
    return 2;
  }
  let line;
  let warning;
  try {
    const config = quoted(configHome());
    const vault = configuredVault();
    warning = privacyWarning(vault);
    line = `0 7 * * * cd ${quoted(vault)} && PATH="$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin" ` +
      `SECOND_BRAIN_HOME=${config} claude -p "/second-brain:daily" --permission-mode acceptEdits --add-dir ${config} ` +
      '--allowedTools "Bash(sb *)" Read >> /tmp/second-brain-daily.log 2>&1';
  } catch (error) {
    console.error(`sb doctor: ${(error as Error).message}`);
    return 2;
  }
  if (warning) console.error(warning);
  console.log(line);
  return 0;
}
