import { describe, expect, it } from 'vitest';
import {
  appendSectionLines,
  ensureBlockId,
  extractWikilinks,
  parseFrontMatter,
  removeSection,
  replaceSection,
  sectionNonBlankLines,
  setFrontMatterProperty,
  stampSourceBullets,
} from '../../cli/src/markdown.ts';

describe('markdown', () => {
  it('parses and updates front matter byte-preserving with LF and CRLF', () => {
    const crlf = '---\r\ntitle: "Keep: quotes"\r\nstatus: draft\r\ntags:\r\n  - one\r\n  - two\r\n---\r\n\r\nBody line\r\n';
    const fm = parseFrontMatter(crlf);
    expect(fm?.data).toEqual({ title: 'Keep: quotes', status: 'draft', tags: ['one', 'two'] });

    const updated = setFrontMatterProperty(crlf, 'status', 'active');
    expect(updated).toBe('---\r\ntitle: "Keep: quotes"\r\nstatus: active\r\ntags:\r\n  - one\r\n  - two\r\n---\r\n\r\nBody line\r\n');

    const added = setFrontMatterProperty(updated, 'updated', '2026-12-17');
    expect(added).toContain('updated: 2026-12-17\r\n---\r\n');
    expect(added.endsWith('\r\nBody line\r\n')).toBe(true);
  });

  it('replaces and removes sections without touching unrelated bytes or fenced headings', () => {
    const doc = [
      '---',
      'title: Demo',
      '---',
      '',
      '## Keep',
      '',
      '```md',
      '## Target',
      '```',
      '',
      '## Target',
      '',
      'old line',
      '### Sub',
      'sub line',
      '',
      '## After',
      '',
      'tail',
      '',
    ].join('\n');

    const replaced = replaceSection(doc, '## Target', ['new line']);
    expect(replaced).toContain('```md\n## Target\n```');
    expect(replaced).toContain('## Target\n\nnew line\n\n## After\n\ntail\n');

    const removed = removeSection(doc, '## Target');
    expect(removed?.removedLines).toEqual(['old line', '### Sub', 'sub line']);
    expect(removed?.text).toContain('```md\n## Target\n```');
    expect(removed?.text).toContain('## After\n\ntail\n');
    expect(sectionNonBlankLines(doc, 'Target')).toEqual(['old line', '### Sub', 'sub line']);
  });

  it('adds short block id to sourced bullets and deduplicates on append', () => {
    expect(ensureBlockId('- plain bullet', () => 'abc1234')).toBe('- plain bullet');
    expect(ensureBlockId('- fact (source: [[sources/a.md]])', () => 'abc1234')).toBe('- fact (source: [[sources/a.md]]) ^abc1234');
    expect(ensureBlockId('- fact (source: x) ^keep1', () => 'abc1234')).toBe('- fact (source: x) ^keep1');

    const doc = '# Note\n\n## Log\n\n- first (source: s1) ^aaa1111\n';
    const res = appendSectionLines(doc, '## Log', [
      '- first (source: s1)',
      '- second (source: s2)',
    ]);
    expect(res.added).toHaveLength(1);
    expect(res.added[0]).toMatch(/^- second \(source: s2\) \^[0-9a-f]{7}$/);
    expect(res.text.split('- first').length - 1).toBe(1);

    const stamped = stampSourceBullets('---\ntitle: T\n---\n- item (source: [[s]])\n');
    expect(stamped).toMatch(/- item \(source: \[\[s\]\]\) \^[0-9a-f]{7}\n$/);
  });

  it('extracts wikilinks outside fenced and inline code', () => {
    const doc = 'See [[Alpha]] and [[topics/beta#sec|Beta]] not `[[Inline]]`.\n```\n[[Fenced]]\n```\n';
    expect(extractWikilinks(doc)).toEqual(['Alpha', 'topics/beta']);
  });
});
