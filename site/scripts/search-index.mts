// The Pagefind search index of the built site, written to build/pagefind. The search of the CedarLoom hub
// (https://cedarloom.github.io/) merges it from there; this site has no search of its own.
// Each page is indexed by its route: with trailingSlash false the build writes wiki.html for /wiki, and a
// result linking the .html file would open the router's 404 page. Only the page's article counts, without its table
// of contents; the 404 page has none and stays out.
import {readdirSync, readFileSync} from 'node:fs';
import {join} from 'node:path';
import {fileURLToPath} from 'node:url';
import * as pagefind from 'pagefind';

const build = fileURLToPath(new URL('../build/', import.meta.url));
const fail = (errors: string[]) => {
  if (errors.length) throw new Error(errors.join('\n'));
};

const {index, errors} = await pagefind.createIndex({rootSelector: 'article', excludeSelectors: ['.theme-doc-toc-mobile']});
fail(errors);
if (!index) throw new Error('Pagefind created no index');
const pages = readdirSync(build, {recursive: true, encoding: 'utf8'}).filter((file) => file.endsWith('.html') && file !== '404.html');
for (const file of pages) {
  const url = `/${file.replace(/(^|\/)index\.html$/, '$1').replace(/\.html$/, '')}`;
  fail((await index.addHTMLFile({url, content: readFileSync(join(build, file), 'utf8')})).errors);
}
fail((await index.writeFiles({outputPath: join(build, 'pagefind')})).errors);
await pagefind.close();
console.log(`Pagefind indexed ${pages.length} pages in build/pagefind`);
