// pnpm-workspace.yaml forces a fixed domutils on Docusaurus and patches it. These consumers then run in no build of this
// site: cheerio selectors (the blog, which is off) and pretty-error (webpack's HTML error page). Goes with the override.
import assert from 'node:assert/strict';
import {createRequire} from 'node:module';
import {test} from 'node:test';

// the require function of the last package in a chain of dependencies, resolved the way each package resolves it
const from = (...chain) =>
  chain.reduce((parent, name) => createRequire(parent.resolve(name)), createRequire(import.meta.url));

test('cheerio selects', () => {
  const $ = from('@docusaurus/preset-classic', '@docusaurus/plugin-content-blog')('cheerio').load(
    '<div><p class="a">one</p><p>two</p></div>',
  );
  assert.equal($('p').text(), 'onetwo');
  // cheerio-select runs these itself
  assert.equal($('p:first').text(), 'one');
  assert.equal($('div:has(.a) > p:not(.a)').text(), 'two');
});

test('pretty-error renders an error with its stack', () => {
  // by its package.json: the package has no main module
  const PrettyError = from('@docusaurus/core/package.json', 'html-webpack-plugin')('pretty-error');
  const text = new PrettyError().render(new Error('boom'));
  assert.match(text, /boom/);
  assert.match(text, /domutils\.test\.mjs/);
});
