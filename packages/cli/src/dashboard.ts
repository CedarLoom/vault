// The dashboard command of `sb`, by the brand/ of the plugin folder <dir>:
//   sb dashboard --dir <dir>          reads the configured vault, writes $SECOND_BRAIN_HOME/dashboard.html with mode 0600,
//                                     appends the day's task counts to $SECOND_BRAIN_HOME/tasks.csv, prints the page's path
//   sb dashboard --dir <dir> --json   prints the data the page embeds as JSON and writes no file
// While the config's dashboard is "off", both write and print nothing but that.
// Exit 0 on success, 2 on a bad call or an error.
import { parseArgs } from 'node:util';
import { dashboard } from '@second-brain/core';
import { configFile, configHome, loadConfig } from './config.ts';

const usage = 'usage: sb dashboard --dir <plugin folder> [--json]';

function dashboardCommand(args: string[]) {
  let parsed;
  try {
    parsed = parseArgs({ args, options: { dir: { type: 'string' }, json: { type: 'boolean' } } });
  } catch {
    parsed = undefined;
  }
  const dir = parsed?.values.dir;
  if (dir === undefined) {
    console.error(usage);
    return 2;
  }
  try {
    const config = loadConfig();
    if (config === null) throw new Error(`no config at ${configFile()}; run: sb init --vault <path>`);
    console.log(dashboard(configHome(), config, dir, { json: parsed?.values.json === true }));
    return 0;
  } catch (error) {
    console.error(`sb dashboard: ${(error as Error).message}`);
    return 2;
  }
}

export const dashboardCommands: [string, (args: string[]) => number][] = [['dashboard', dashboardCommand]];
