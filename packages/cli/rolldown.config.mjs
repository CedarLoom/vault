import { isDeepStrictEqual } from 'node:util';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'rolldown';

// One file, dist/cvault.js, with the private workspace packages (schema, core and index) bundled in. Their npm
// dependencies stay imports, which the cli's own dependencies install: the build fails unless those match the bundled
// packages' pins.
const dependencies = (dir) => JSON.parse(readFileSync(new URL(`${dir}/package.json`, import.meta.url), 'utf8')).dependencies ?? {};
const own = dependencies('.');
const bundled = Object.fromEntries(
  ['../schema', '../core', '../index']
    .flatMap((dir) => Object.entries(dependencies(dir)))
    .filter(([, version]) => !version.startsWith('workspace:')),
);
if (!isDeepStrictEqual(own, bundled)) {
  throw new Error(`packages/cli dependencies ${JSON.stringify(own)} must equal those of schema, core and index: ${JSON.stringify(bundled)}`);
}
const external = Object.keys(own);

export default defineConfig({
  input: 'src/cvault.ts',
  platform: 'node',
  external: (id) => external.some((d) => id === d || id.startsWith(`${d}/`)),
  output: { file: 'dist/cvault.js', format: 'esm' },
});
