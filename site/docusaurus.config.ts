import {themes as prismThemes} from 'prism-react-renderer';
import type {Config} from '@docusaurus/types';
import type * as Preset from '@docusaurus/preset-classic';

const repo = 'https://github.com/CedarLoom/vault';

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
  title: 'vault',
  tagline: 'cvault: the core CLI and write gateway for Markdown vaults in git.',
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
      title: 'vault',
      items: [
        {label: 'Commands', to: '/commands', position: 'left'},
        {label: 'schema.json', to: '/schema', position: 'left'},
        {label: 'GitHub', href: repo, position: 'right'},
      ],
    },
    footer: {
      links: [
        {
          title: 'Docs',
          items: [
            {label: 'Home', to: '/'},
            {label: 'Commands', to: '/commands'},
            {label: 'Git and profiles', to: '/git-and-profiles'},
          ],
        },
        {
          title: 'Project',
          items: [
            {label: 'GitHub', href: repo},
            {label: 'npm', href: 'https://www.npmjs.com/package/@cedarloom/vault'},
            {label: 'License', href: `${repo}/blob/main/LICENSE`},
          ],
        },
        {
          title: 'CedarLoom',
          items: [
            {label: 'CedarLoom', href: 'https://cedarloom.github.io/'},
            {label: 'second-brain', href: 'https://cedarloom.github.io/second-brain/'},
            {label: 'Workflow', href: 'https://cedarloom.github.io/cedarloom/'},
          ],
        },
      ],
      copyright: 'Code and docs under the MIT license.',
    },
    prism: {theme: lightCode, darkTheme: prismThemes.dracula},
  } satisfies Preset.ThemeConfig,
};

export default config;
