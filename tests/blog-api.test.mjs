import { describe, it, expect, beforeEach, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  query: vi.fn(),
}));

vi.mock('@notionhq/client', () => ({
  Client: class {
    constructor() {
      this.databases = { query: mocks.query };
      this.blocks = { children: { list: vi.fn().mockResolvedValue({ results: [] }) } };
    }
  },
}));

const { default: notionHandler } = await import('../api/notion.js');
const { default: metadataHandler } = await import('../api/metadata.js');

function mockRes() {
  const res = { statusCode: 0, body: null, headers: {} };
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.end = () => res;
  return res;
}

let ipCounter = 0;
function req({ slug, origin, ip, method = 'GET' } = {}) {
  ipCounter += 1;
  const headers = { 'x-forwarded-for': ip || `10.1.0.${ipCounter}` };
  if (origin) headers.origin = origin;
  return { method, headers, query: slug === undefined ? {} : { slug } };
}

beforeEach(() => {
  mocks.query.mockReset().mockResolvedValue({ results: [] });
  process.env.NOTION_TOKEN = 'ntn_test';
  process.env.NOTION_DATABASE_ID = 'db_test';
});

// Each handler keeps its own module-scope limiter, so they are exercised
// separately rather than assumed to share state.
for (const [name, handler] of [['notion', notionHandler], ['metadata', metadataHandler]]) {
  describe(`${name}: slug validation`, () => {
    it.each([
      ['UPPERCASE', 'Not-Lower'],
      ['path traversal', '../../etc/passwd'],
      ['encoded traversal', '..%2F..%2Fetc'],
      ['query injection', 'a&b=c'],
      ['spaces', 'has spaces'],
      ['over-long', 'a'.repeat(121)],
      ['empty', ''],
    ])('rejects %s without calling Notion', async (_label, slug) => {
      const res = mockRes();
      await handler(req({ slug }), res);
      expect(res.statusCode).toBe(400);
      expect(mocks.query).not.toHaveBeenCalled();
    });

    it('accepts a real published slug', async () => {
      const res = mockRes();
      await handler(req({ slug: 'sage-the-wizard-who-watches-my-homelab' }), res);
      expect(res.statusCode).not.toBe(400);
    });
  });

  describe(`${name}: rate limiting`, () => {
    it('returns 429 past the per-minute allowance', async () => {
      const ip = `198.51.100.${name === 'notion' ? 1 : 2}`;
      let limited = 0;
      for (let i = 0; i < 40; i += 1) {
        const res = mockRes();
        await handler(req({ ip }), res);
        if (res.statusCode === 429) limited += 1;
      }
      expect(limited).toBeGreaterThan(0);
    });

    // A 429 cached by the CDN would be replayed to every other visitor,
    // turning one rate-limited client into a site-wide outage. These handlers
    // set a public s-maxage before the limiter runs, so the rejection has to
    // override it.
    it('marks a rate-limited response no-store', async () => {
      const ip = `203.0.113.${name === 'notion' ? 11 : 12}`;
      let rejected = null;
      for (let i = 0; i < 40; i += 1) {
        const res = mockRes();
        await handler(req({ ip }), res);
        if (res.statusCode === 429) { rejected = res; break; }
      }
      expect(rejected).not.toBeNull();
      expect(rejected.headers['cache-control']).toBe('no-store');
      expect(rejected.headers['vercel-cdn-cache-control']).toBe('no-store');
    });

    it('marks an invalid-slug response no-store', async () => {
      const res = mockRes();
      await handler(req({ slug: 'BAD SLUG' }), res);
      expect(res.statusCode).toBe(400);
      expect(res.headers['cache-control']).toBe('no-store');
      expect(rejectedIsPublic(res)).toBe(false);
    });
  });

  describe(`${name}: CORS`, () => {
    it('never sends a wildcard origin', async () => {
      const res = mockRes();
      await handler(req(), res);
      expect(res.headers['access-control-allow-origin']).not.toBe('*');
    });

    it('echoes an allowlisted origin', async () => {
      const res = mockRes();
      await handler(req({ origin: 'https://harmanpunn.me' }), res);
      expect(res.headers['access-control-allow-origin']).toBe('https://harmanpunn.me');
      expect(res.headers.vary).toBe('Origin');
    });

    it('omits the header for an unknown origin', async () => {
      const res = mockRes();
      await handler(req({ origin: 'https://evil.test' }), res);
      expect(res.headers['access-control-allow-origin']).toBeUndefined();
    });
  });
}

function rejectedIsPublic(res) {
  return String(res.headers['cache-control'] || '').includes('public');
}
