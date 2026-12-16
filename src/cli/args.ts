// The command line helpers of the commands that take free text, such as `cvault add achievement` and `cvault decision supersede`.

// parseArgs reads a value that starts with `-` after its option, as in `--text -1`, as a missing value: join such a value
// to its string option, as `--text=-1`. A value that starts with `--` stays an option, so a missing value and an unknown
// option stay errors; `--text=--x` passes it.
export function joinDashValues(args: string[], strings: Set<string>) {
  const joined: string[] = [];
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === undefined) continue;
    const next = args[i + 1];
    if (arg === '--') return [...joined, ...args.slice(i)];
    if (strings.has(arg) && next?.startsWith('-') && !next.startsWith('--')) joined.push(`${arg}=${args[++i]}`);
    else joined.push(arg);
  }
  return joined;
}
