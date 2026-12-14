// The rules commands of `sb`, by the rules of the vault's rules.md:
//   sb rules screen   moves each inbox file a rule forbids to inbox/skipped/ and logs it in skipped.log; for a Skip line
//                     rule, files a copy without the forbidden lines in the original's place. Prints each log line.
//   sb rules audit    prints each note that may break a rule, with the rule's heading, and each note line that may hold
//                     a secret, with its line number and the secret's kind, tab-separated; changes nothing
// A file or note that failed goes to stderr as `sb rules: <message>` and the others go on: exit 1 for a file not
// screened, 0 for a note not audited. Exit 2 on a bad call or an error that stops the run.
import { audit, ensureVault, screenInbox } from '@second-brain/core';
import { configFile, configuredVault } from './config.ts';
import { print } from './inbox.ts';

function rules(args: string[]) {
  const [action, ...rest] = args;
  if (rest.length > 0 || (action !== 'screen' && action !== 'audit')) {
    console.error('usage: sb rules screen | sb rules audit');
    return 2;
  }
  if (action === 'screen') return print('rules', () => screenInbox(ensureVault(configuredVault(), configFile())));
  // A note the audit cannot read is reported, as the audit lists what may break a rule and moves nothing.
  const status = print('rules', function* () {
    for (const row of audit(ensureVault(configuredVault(), configFile()))) yield row instanceof Error ? row : row.join('\t');
  });
  return status === 1 ? 0 : status;
}

export const rulesCommands: [string, (args: string[]) => number][] = [['rules', rules]];
