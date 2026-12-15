import { isDeepStrictEqual } from 'node:util';
import { cpSync, readFileSync } from 'node:fs';
import { defineConfig } from 'rolldown';

// One file, dist/sb.js, with the private workspace packages (schema, core, index, mcp) bundled in. Their npm dependencies
// stay imports, which the cli's own dependencies install: the build fails unless those match the bundled packages' pins.
const dependencies = (dir) => JSON.parse(readFileSync(new URL(`${dir}/package.json`, import.meta.url), 'utf8')).dependencies ?? {};
const own = dependencies('.');
const bundled = Object.fromEntries(
  ['../schema', '../core', '../index', '../mcp']
    .flatMap((dir) => Object.entries(dependencies(dir)))
    .filter(([, version]) => !version.startsWith('workspace:')),
);
if (!isDeepStrictEqual(own, bundled)) {
  throw new Error(`packages/cli dependencies ${JSON.stringify(own)} must equal those of schema, core, index and mcp: ${JSON.stringify(bundled)}`);
}
const external = Object.keys(own);

export default defineConfig({
  input: 'src/sb.ts',
  platform: 'node',
  external: (id) => external.some((d) => id === d || id.startsWith(`${d}/`)),
  output: { file: 'dist/sb.js', format: 'esm' },
  // The dashboard page's script and styles, which the core reads beside its module: here beside dist/sb.js.
  plugins: [{ name: 'dashboard', writeBundle: () => cpSync(new URL('../core/src/dashboard', import.meta.url), new URL('dist/dashboard', import.meta.url), { recursive: true }) }],
});
