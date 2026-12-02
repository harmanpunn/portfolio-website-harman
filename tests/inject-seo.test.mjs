import { describe, it, expect } from 'vitest';
import { escapeHtml, injectPostTags } from '../scripts/inject-seo-tags.mjs';

// A minimal stand-in for a built blog page: just the tags the injector rewrites.
const TEMPLATE = `<!DOCTYPE html><html><head>
<title>placeholder</title>
<meta name="description" content="placeholder" />
<meta property="og:title" content="placeholder" />
<meta property="og:description" content="placeholder" />
<meta property="og:type" content="website" />
<meta property="og:url" content="placeholder" />
<meta property="og:image" content="placeholder" />
<meta property="og:image:height" content="630" />
<meta name="twitter:image" content="placeholder" />
<script type="application/ld+json">{"@type":"WebSite"}</script>
</head><body></body></html>`;

function post(overrides = {}) {
  return {
    title: 'A Post',
    slug: 'a-post',
    excerpt: 'An ordinary description.',
    publishedDate: '2026-01-01',
    last_edited_time: '2026-01-02T00:00:00.000Z',
    tags: ['Tech'],
    content: 'x'.repeat(100),
    ...overrides,
  };
}

describe('escapeHtml', () => {
  it('escapes the five characters that break out of an attribute', () => {
    expect(escapeHtml(`&<>"`)).toBe('&amp;&lt;&gt;&quot;');
  });

  it('escapes & first so entities are not double-encoded', () => {
    expect(escapeHtml('a & <b>')).toBe('a &amp; &lt;b&gt;');
  });

  it('handles null and undefined without throwing', () => {
    expect(escapeHtml(null)).toBe('');
    expect(escapeHtml(undefined)).toBe('');
  });
});

describe('injectPostTags', () => {
  // REGRESSION. A description beginning "A $1.58 ..." shipped to production
  // mangled: `$1` in a String.replace replacement string is a backreference,
  // so it was substituted with the captured <meta> tag, whose `>` closed the
  // attribute early and spilled the rest of the sentence into the body.
  it('preserves a literal $1 in the description', () => {
    const desc = 'A $1.58 AI-generated mascot, and what it taught me.';
    const html = injectPostTags(TEMPLATE, post({ excerpt: desc }));

    expect(html).toContain(`content="${desc}"`);
    // The tell-tale symptom: a <meta> nested inside an attribute value.
    expect(html).not.toMatch(/content="[^"]*<meta/);
  });

  it('preserves every special replacement-string token', () => {
    for (const token of ['$1', '$&', '$`', "$'", '$$', '$2']) {
      const desc = `cost ${token} today`;
      const html = injectPostTags(TEMPLATE, post({ excerpt: desc }));
      // The value is HTML-escaped on the way in, so compare against that form:
      // a literal & must become &amp; inside an attribute.
      expect(html, `token ${token} was rewritten`).toContain(`content="${escapeHtml(desc)}"`);
      expect(html).not.toMatch(/content="[^"]*<meta/);
    }
  });

  it('does not duplicate the twitter:image tag', () => {
    const html = injectPostTags(TEMPLATE, post({ excerpt: 'A $1.58 mascot.' }));
    expect(html.match(/name="twitter:image"/g)).toHaveLength(1);
  });

  it('escapes HTML in the title and description', () => {
    const html = injectPostTags(
      TEMPLATE,
      post({ title: 'Tom & Jerry <script>', excerpt: 'a "quoted" <b>bold</b>' }),
    );
    expect(html).toContain('&lt;script&gt;');
    expect(html).toContain('&amp;');
    expect(html).toContain('&quot;quoted&quot;');
    expect(html).toContain('&lt;b&gt;bold&lt;/b&gt;');
  });

  it('emits JSON-LD that still parses when content has quotes and $ tokens', () => {
    const html = injectPostTags(
      TEMPLATE,
      post({ title: 'He said "hi"', excerpt: 'costs $1.58 & $2' }),
    );
    const match = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/);
    expect(match).not.toBeNull();
    expect(() => JSON.parse(match[1])).not.toThrow();
  });

  // REGRESSION. JSON.stringify leaves < and > untouched, so a title holding
  // "</script>" used to close the JSON-LD script element and inject markup.
  it('cannot break out of the JSON-LD script element', () => {
    const html = injectPostTags(
      TEMPLATE,
      post({ title: 'Evil </script><img src=x onerror=alert(1)>' }),
    );
    const block = html.match(/<script type="application\/ld\+json">([\s\S]*?)<\/script>/)[1];

    expect(block).not.toContain('</script>');
    expect(block).not.toContain('<img');
    // The data itself must survive intact, not be corrupted by the escaping.
    expect(JSON.parse(block).headline).toBe('Evil </script><img src=x onerror=alert(1)>');
  });

  it('sets the canonical URL and article type', () => {
    const html = injectPostTags(TEMPLATE, post({ slug: 'my-slug' }));
    expect(html).toContain('<link rel="canonical" href="https://harmanpunn.me/blog/my-slug" />');
    expect(html).toContain('content="article"');
  });
});
