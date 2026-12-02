import { describe, it, expect } from 'vitest';
import {
  tableToMarkdown,
  blockToMarkdown,
  slugifyTitle,
  richTextToMarkdown,
} from '../scripts/fetch-content.mjs';

// Minimal Notion rich-text object.
const rt = (text, annotations = {}) => ({ plain_text: text, annotations });
const row = (...cells) => ({ type: 'table_row', table_row: { cells: cells.map((c) => [rt(c)]) } });
const table = (width, hasHeader) => ({ type: 'table', table: { table_width: width, has_column_header: hasHeader } });

describe('tableToMarkdown', () => {
  // REGRESSION. Notion keeps table text in table_row.cells rather than child
  // blocks, so the block switch fell through to `default: return ''` and three
  // tables vanished from a published post entirely.
  it('renders rows as a GFM table', () => {
    const md = tableToMarkdown(table(2, true), [row('State', 'Fires when'), row('walk', 'fleet is calm')]);
    expect(md).toContain('| State | Fires when |');
    expect(md).toContain('| --- | --- |');
    expect(md).toContain('| walk | fleet is calm |');
  });

  it('emits an empty header row when Notion reports no column header', () => {
    const md = tableToMarkdown(table(2, false), [row('a', 'b')]);
    const lines = md.trim().split('\n');
    expect(lines[0]).toBe('|  |  |');
    expect(lines[1]).toBe('| --- | --- |');
    // The first row must stay in the body, not be eaten as a header.
    expect(lines[2]).toBe('| a | b |');
  });

  it('escapes pipes so a cell cannot forge a column', () => {
    const md = tableToMarkdown(table(1, false), [row('a | b')]);
    expect(md).toContain('a \\| b');
  });

  it('pads short rows out to the declared width', () => {
    const md = tableToMarkdown(table(3, false), [row('only')]);
    expect(md.trim().split('\n')[2]).toBe('| only |  |  |');
  });

  it('collapses newlines inside a cell', () => {
    const md = tableToMarkdown(table(1, false), [
      { type: 'table_row', table_row: { cells: [[rt('two\nlines')]] } },
    ]);
    expect(md).toContain('| two lines |');
    expect(md.trim().split('\n')).toHaveLength(3);
  });

  it('returns empty string when there are no rows', () => {
    expect(tableToMarkdown(table(2, true), [])).toBe('');
    expect(tableToMarkdown(table(2, true), [{ type: 'paragraph' }])).toBe('');
  });

  it('keeps inline formatting inside cells', () => {
    const md = tableToMarkdown(table(1, false), [
      { type: 'table_row', table_row: { cells: [[rt('bold', { bold: true })]] } },
    ]);
    expect(md).toContain('**bold**');
  });
});

describe('slugifyTitle', () => {
  it('lowercases and hyphenates', () => {
    expect(slugifyTitle('Hello World')).toBe('hello-world');
  });

  it('strips characters that do not belong in a URL', () => {
    // ':' and '&' are removed, and the whitespace run left behind collapses to
    // a single hyphen. This is the real published slug for that post.
    expect(slugifyTitle('Vygil AI: Autonomous Activity Tracking & Anomaly Detection'))
      .toBe('vygil-ai-autonomous-activity-tracking-anomaly-detection');
  });

  it('keeps an existing hyphen, which is why a " - " becomes three', () => {
    // Surrounding spaces each become a hyphen and the literal hyphen survives.
    expect(slugifyTitle('a - b')).toBe('a---b');
  });

  it('reproduces the live MCP post slug exactly', () => {
    // This slug is already published and indexed; changing it would 404.
    expect(slugifyTitle('Building Your Own MCP Server - Getting Started'))
      .toBe('building-your-own-mcp-server---getting-started');
  });

  it('returns empty string for a title with nothing usable', () => {
    expect(slugifyTitle('!!!')).toBe('');
  });
});

describe('blockToMarkdown', () => {
  it('renders the common block types', () => {
    expect(blockToMarkdown({ type: 'paragraph', paragraph: { rich_text: [rt('hi')] } })).toBe('hi\n\n');
    expect(blockToMarkdown({ type: 'heading_2', heading_2: { rich_text: [rt('H')] } })).toBe('## H\n\n');
    expect(blockToMarkdown({ type: 'quote', quote: { rich_text: [rt('q')] } })).toBe('> q\n\n');
    expect(blockToMarkdown({ type: 'divider' })).toBe('---\n\n');
  });

  it('renders fenced code with its language', () => {
    const md = blockToMarkdown({ type: 'code', code: { language: 'python', rich_text: [rt('x = 1')] } });
    expect(md).toBe('```python\nx = 1\n```\n\n');
  });

  // Columns carry no text of their own; the recursive walker picks up their
  // children, which flattens columns into normal document flow.
  it('treats column wrappers as pass-through', () => {
    expect(blockToMarkdown({ type: 'column_list' })).toBe('');
    expect(blockToMarkdown({ type: 'column' })).toBe('');
  });

  it('returns empty string for an unhandled block type', () => {
    expect(blockToMarkdown({ type: 'synced_block' })).toBe('');
  });
});

describe('richTextToMarkdown', () => {
  it('applies annotations and links', () => {
    expect(richTextToMarkdown([rt('b', { bold: true })])).toBe('**b**');
    expect(richTextToMarkdown([rt('c', { code: true })])).toBe('`c`');
    expect(richTextToMarkdown([{ plain_text: 'l', annotations: {}, href: 'https://x.test' }]))
      .toBe('[l](https://x.test)');
  });

  it('is safe on empty and malformed input', () => {
    expect(richTextToMarkdown([])).toBe('');
    expect(richTextToMarkdown(null)).toBe('');
    expect(richTextToMarkdown(undefined)).toBe('');
  });
});
