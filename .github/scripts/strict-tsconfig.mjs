// A config that drops a check, or whose extends chain stops setting it, would loosen typecheck silently.
import { execFileSync } from 'node:child_process';
import { resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const REQUIRED = ['strict', 'noUncheckedIndexedAccess', 'noImplicitOverride', 'noFallthroughCasesInSwitch'];
// The flags strict turns on, which a config may still set to false.
const STRICT_FLAGS = [
  'noImplicitAny',
  'strictNullChecks',
  'strictFunctionTypes',
  'strictBindCallApply',
  'strictPropertyInitialization',
  'strictBuiltinIteratorReturn',
  'noImplicitThis',
  'useUnknownInCatchVariables',
  'alwaysStrict',
];

/** The flags of the standard a config, as tsc --showConfig resolves it, lacks or turns off; none for a solution file. */
export function loosened(config) {
  const compilerOptions = config?.compilerOptions && typeof config.compilerOptions === 'object' ? config.compilerOptions : {};
  const files = Array.isArray(config?.files) ? config.files : [];
  const references = Array.isArray(config?.references) ? config.references : undefined;
  // tsc --showConfig omits a solution file's empty files list.
  if (references !== undefined && files.length === 0) return [];
  return [
    ...REQUIRED.filter((flag) => compilerOptions[flag] !== true),
    ...STRICT_FLAGS.filter((flag) => compilerOptions[flag] === false),
  ];
}

const repoRoot = fileURLToPath(new URL('../..', import.meta.url));
const tscBin = resolve(repoRoot, 'node_modules', '.bin', 'tsc');

if (import.meta.main) {
  const configs = execFileSync('git', ['ls-files', '*tsconfig*.json'], { cwd: repoRoot, encoding: 'utf8' })
    .split('\n')
    .filter(Boolean);
  const found = configs.flatMap((file) => {
    const resolved = JSON.parse(execFileSync(tscBin, ['--showConfig', '-p', file], { cwd: repoRoot, encoding: 'utf8' }));
    return loosened(resolved).map((flag) => `${file}: ${flag}`);
  });
  if (found.length > 0) {
    console.error(`TypeScript configs below the strict standard:\n${found.join('\n')}`);
    process.exit(1);
  }
  console.log(`All ${configs.length} TypeScript configs are strict.`);
}
