import {themes as prismThemes} from 'prism-react-renderer';
import type {Config} from '@docusaurus/types';
import type * as Preset from '@docusaurus/preset-classic';
import {readFileSync} from 'node:fs';

const repo = 'https://github.com/CedarLoom/vault';
// The CedarLoom hub's page on giving money to the project.
const sponsor = 'https://cedarloom.github.io/sponsor';
// The product switcher every CedarLoom site shares: each main product of products.json in @cedarloom/brand with its line,
// in its order and in the same tab; this site's own entry is its home page.
const {products}: {products: {name: string; menu?: string; line?: string; docs: string; status?: 'experimental'; main?: true}[]} = JSON.parse(
  readFileSync(require.resolve('@cedarloom/brand/products.json'), 'utf8'),
);
const switcher = products.filter(({main}) => main).map(({name, menu = name, line, docs, status}) => {
  const html = `<span>${menu}${status === 'experimental' ? ' (Experimental)' : ''} <span class="product-line">${line}</span></span>`;
  return docs === 'https://cedarloom.github.io/vault/' ? {html, to: '/'} : {html, href: docs, target: '_self'};
});

// The GitHub code theme with its light token colors darkened to meet WCAG AA contrast on its surface.
const darker: Record<string, string> = {
  '#999988': '#6a6a5a',
  '#e3116c': '#c80f5f',
  '#36acaa': '#1f7a78',
  '#00a4db': '#00749c',
  '#d73a49': '#c22d3c',
};
const lightCode = {
  ...prismThemes.github,
  styles: prismThemes.github.styles.map((s) => ({
    ...s,
    style: {...s.style, color: darker[s.style.color ?? ''] ?? s.style.color},
  })),
};

const config: Config = {
  title: 'CedarLoom Vault',
  tagline: 'cvault CLI, second-brain, and team wiki packs for Hermes Agent, Obsidian, and git.',
  favicon: 'favicon.svg',
  future: {v4: true},
  url: 'https://cedarloom.github.io',
  baseUrl: '/vault/',
  organizationName: 'CedarLoom',
  projectName: 'vault',
  trailingSlash: false,
  onBrokenLinks: 'throw',
  onBrokenAnchors: 'throw',
  markdown: {
    format: 'detect',
    hooks: {onBrokenMarkdownLinks: 'throw'},
  },
  i18n: {defaultLocale: 'en', locales: ['en']},
  presets: [
    [
      'classic',
      {
        docs: {
          path: 'docs',
          routeBasePath: '/',
          sidebarPath: './sidebars.ts',
        },
        blog: false,
        theme: {customCss: './src/css/custom.css'},
      } satisfies Preset.Options,
    ],
  ],
  themeConfig: {
    colorMode: {respectPrefersColorScheme: true},
    metadata: [
      {name: 'theme-color', content: '#f6f5f3', media: '(prefers-color-scheme: light)'},
      {name: 'theme-color', content: '#121416', media: '(prefers-color-scheme: dark)'},
    ],
    navbar: {
      title: 'CedarLoom Vault',
      items: [
        {label: 'Get started', to: '/get-started', position: 'left'},
        {label: 'Second brain', to: '/second-brain', position: 'left'},
        {label: 'Wiki', to: '/wiki', position: 'left'},
        {label: 'CLI', to: '/cli', position: 'left'},
        {type: 'dropdown', label: 'Products', position: 'right', items: switcher},
        {label: 'Sponsor', href: sponsor, target: '_self', position: 'right', className: 'site-link sponsor-link'},
        {label: 'GitHub', href: repo, position: 'right'},
      ],
    },
    footer: {
      links: [
        {
          title: 'Docs',
          items: [
            {label: 'Overview', to: '/'},
            {label: 'Get started', to: '/get-started'},
            {label: 'CLI reference', to: '/cli'},
            {label: 'Hermes and security', to: '/hermes-and-security'},
          ],
        },
        {
          title: 'Packs',
          items: [
            {label: 'Second brain', to: '/second-brain'},
            {label: 'Team wiki', to: '/wiki'},
            {label: 'Obsidian', to: '/obsidian'},
          ],
        },
        {
          title: 'Project',
          items: [
            {label: 'GitHub', href: repo},
            {label: 'Sponsor', href: sponsor, target: '_self', className: 'site-link sponsor-link'},
            {label: 'npm', href: 'https://www.npmjs.com/package/@cedarloom/vault'},
            {label: 'CedarLoom', href: 'https://cedarloom.github.io/'},
            {label: 'License', href: `${repo}/blob/main/LICENSE`},
          ],
        },
      ],
      copyright: 'Code and docs under the MIT license.',
    },
    prism: {theme: lightCode, darkTheme: prismThemes.dracula},
  } satisfies Preset.ThemeConfig,
};

export default config;
