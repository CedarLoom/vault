import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

const readCli = (name) => JSON.parse(readFileSync(new URL(`../cli/${name}`, import.meta.url), 'utf8'));

describe('shrinkwrap', () => {
  it('npm-shrinkwrap.json holds the version and dependencies of cli/package.json, and an integrity hash for every package', () => {
    const pkg = readCli('package.json');
    const shrinkwrap = readCli('npm-shrinkwrap.json');
    const root = shrinkwrap.packages[''];
    expect([shrinkwrap.version, root.version, root.dependencies]).toEqual([pkg.version, pkg.version, pkg.dependencies]);
    const pinned = Object.keys(pkg.dependencies).map((name) => [name, shrinkwrap.packages[`node_modules/${name}`]?.version]);
    expect(pinned).toEqual(Object.entries(pkg.dependencies));
    const unhashed = Object.entries(shrinkwrap.packages).filter(([path, entry]) => path !== '' && !entry.integrity).map(([path]) => path);
    expect(unhashed).toEqual([]);
  });
});
