#!/usr/bin/env node
// Copies the dashboard's libraries from .github/vendor/node_modules/ into vendor/, each with its license file.
//   cd .github/vendor && npm ci --ignore-scripts   install the versions of .github/vendor/package.json first
//   node .github/scripts/vendor-libs.mjs           copy them into vendor/
//   node .github/scripts/vendor-libs.mjs --check   fail when vendor/ differs from the installed copies
import { copyFileSync, mkdirSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const root = fileURLToPath(new URL('../..', import.meta.url));
const modules = join(root, '.github/vendor/node_modules');
// Each package's files, by their path in the package; each lands in vendor/<package>/ under its file name.
const FILES = {
  'chart.js': ['dist/chart.umd.min.js', 'LICENSE.md'],
  'chartjs-chart-matrix': ['dist/chartjs-chart-matrix.min.js', 'LICENSE'],
  cytoscape: ['dist/cytoscape.min.js', 'LICENSE'],
};
const pairs = Object.entries(FILES).flatMap(([pkg, files]) => files.map((f) => [join(modules, pkg, f), join(root, 'vendor', pkg, f.split('/').pop())]));

const read = (file) => {
  try {
    return readFileSync(file);
  } catch (e) {
    if (e.code === 'ENOENT') return null;
    throw e;
  }
};

const check = process.argv[2] === '--check';
if (process.argv.length > (check ? 3 : 2)) {
  console.error('usage: vendor-libs.mjs [--check]');
  process.exit(2);
}
const missing = pairs.filter(([src]) => read(src) === null).map(([src]) => src);
if (missing.length) {
  console.error(`not installed: ${missing.join(', ')}\nrun: cd .github/vendor && npm ci --ignore-scripts`);
  process.exit(1);
}
if (check) {
  const wanted = new Set(pairs.map(([, dest]) => dest));
  const extra = readdirSync(join(root, 'vendor'), { recursive: true, withFileTypes: true })
    .filter((e) => e.isFile() && !wanted.has(join(e.parentPath, e.name)))
    .map((e) => join(e.parentPath, e.name));
  const differ = pairs.filter(([src, dest]) => !read(src).equals(read(dest) ?? Buffer.alloc(0))).map(([, dest]) => dest);
  for (const f of differ) console.error(`differs from the installed package: ${f}`);
  for (const f of extra) console.error(`not a vendored file: ${f}`);
  if (differ.length || extra.length) {
    console.error('delete each file that is not vendored, then run: node .github/scripts/vendor-libs.mjs');
    process.exit(1);
  }
  console.log('vendor/ matches .github/vendor/package.json');
} else {
  for (const [src, dest] of pairs) {
    mkdirSync(dirname(dest), { recursive: true });
    copyFileSync(src, dest);
    console.log(`copied ${dest}`);
  }
}
