import { readFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { describe, expect, it } from 'vitest';

const YAML = createRequire(new URL('../cli/package.json', import.meta.url))('yaml');
const read = (path) => readFileSync(new URL(`../${path}`, import.meta.url), 'utf8');

describe('shrinkwrap', () => {
  const pkg = JSON.parse(read('cli/package.json'));
  const shrinkwrap = JSON.parse(read('cli/npm-shrinkwrap.json'));
  const installed = Object.entries(shrinkwrap.packages).filter(([path]) => path !== '');

  it('npm-shrinkwrap.json holds the version and dependencies of cli/package.json', () => {
    const root = shrinkwrap.packages[''];
    expect([shrinkwrap.version, root.version, root.dependencies]).toEqual([pkg.version, pkg.version, pkg.dependencies]);
    const pinned = Object.keys(pkg.dependencies).map((name) => [name, shrinkwrap.packages[`node_modules/${name}`]?.version]);
    expect(pinned).toEqual(Object.entries(pkg.dependencies));
  });

  it('npm-shrinkwrap.json installs each package from the public registry with the integrity hash pnpm-lock.yaml tested', () => {
    // pnpm-lock.yaml holds one document for pnpm itself and one for the workspace; each may list packages.
    const locked = Object.assign({}, ...YAML.parseAllDocuments(read('pnpm-lock.yaml')).map((doc) => doc.toJS()?.packages ?? {}));
    const differing = installed
      .map(([path, entry]) => {
        const name = path.slice(path.lastIndexOf('node_modules/') + 'node_modules/'.length);
        return [path, entry.resolved?.startsWith('https://registry.npmjs.org/'), entry.integrity, locked[`${name}@${entry.version}`]?.resolution?.integrity];
      })
      .filter(([, registry, integrity, tested]) => !registry || integrity === undefined || integrity !== tested);
    expect(differing).toEqual([]);
  });
});
