import { describe, it, expect, beforeEach, vi } from 'vitest';

const mocks = vi.hoisted(() => ({
  sendMail: vi.fn(),
  verify: vi.fn(),
}));

vi.mock('nodemailer', () => ({
  default: {
    createTransport: () => ({ sendMail: mocks.sendMail, verify: mocks.verify }),
  },
}));

const { default: handler } = await import('../api/contact.js');

const OWNER = 'owner@example.test';

function mockRes() {
  const res = { statusCode: 0, body: null, headers: {}, ended: false };
  res.setHeader = (k, v) => { res.headers[k.toLowerCase()] = v; };
  res.status = (c) => { res.statusCode = c; return res; };
  res.json = (b) => { res.body = b; return res; };
  res.end = () => { res.ended = true; return res; };
  return res;
}

// The rate limiter keeps per-IP state in module scope, so every test uses a
// distinct IP to stay independent of the others.
let ipCounter = 0;
function req(body = {}, { method = 'POST', origin, ip } = {}) {
  ipCounter += 1;
  const headers = { 'x-forwarded-for': ip || `10.0.0.${ipCounter}` };
  if (origin) headers.origin = origin;
  return { method, headers, body };
}

const valid = {
  name: 'Ada',
  email: 'ada@example.test',
  subject: 'Hello',
  message: 'A message.',
};

beforeEach(() => {
  mocks.sendMail.mockReset().mockResolvedValue({});
  mocks.verify.mockReset().mockResolvedValue(true);
  process.env.GMAIL_USER = OWNER;
  process.env.GMAIL_APP_PASSWORD = 'app-password';
});

describe('the email relay stays closed', () => {
  // REGRESSION. This endpoint used to send a second "auto-reply" to whatever
  // address arrived in the request body, making it an open relay: anyone could
  // have mail delivered to a third party from the owner's Gmail account.
  it('sends exactly one email, addressed only to the owner', async () => {
    const res = mockRes();
    await handler(req(valid), res);

    expect(res.statusCode).toBe(200);
    expect(mocks.sendMail).toHaveBeenCalledTimes(1);

    const sent = mocks.sendMail.mock.calls[0][0];
    expect(sent.to).toBe(OWNER);
    expect(sent.from).toBe(OWNER);
  });

  it('never sends anything to the address supplied by the caller', async () => {
    await handler(req({ ...valid, email: 'victim@elsewhere.test' }), mockRes());

    const recipients = mocks.sendMail.mock.calls.map((c) => c[0].to);
    expect(recipients).toEqual([OWNER]);
    expect(recipients).not.toContain('victim@elsewhere.test');
  });

  it('still sets reply-to so the owner can answer', async () => {
    await handler(req(valid), mockRes());
    expect(mocks.sendMail.mock.calls[0][0].replyTo).toBe('ada@example.test');
  });
});

describe('input validation', () => {
  it('rejects a missing field', async () => {
    const res = mockRes();
    await handler(req({ name: 'only' }), res);
    expect(res.statusCode).toBe(400);
    expect(mocks.sendMail).not.toHaveBeenCalled();
  });

  it('rejects a malformed email', async () => {
    const res = mockRes();
    await handler(req({ ...valid, email: 'not-an-email' }), res);
    expect(res.statusCode).toBe(400);
    expect(mocks.sendMail).not.toHaveBeenCalled();
  });

  it.each([
    ['name', 101],
    ['subject', 201],
    ['message', 5001],
  ])('rejects an over-long %s', async (field, length) => {
    const res = mockRes();
    await handler(req({ ...valid, [field]: 'x'.repeat(length) }), res);
    expect(res.statusCode).toBe(400);
    expect(res.body.error).toBe('Field too long');
    expect(mocks.sendMail).not.toHaveBeenCalled();
  });

  it('accepts a field exactly at the limit', async () => {
    const res = mockRes();
    await handler(req({ ...valid, message: 'x'.repeat(5000) }), res);
    expect(res.statusCode).toBe(200);
  });

  it('strips CR/LF from the subject so headers cannot be injected', async () => {
    await handler(req({ ...valid, subject: 'Hi\r\nBcc: attacker@evil.test' }), mockRes());
    const sent = mocks.sendMail.mock.calls[0][0];
    expect(sent.subject).not.toMatch(/[\r\n]/);
    expect(sent.subject).toContain('Bcc: attacker@evil.test'); // inert, on one line
  });

  it('escapes HTML in the message body', async () => {
    await handler(req({ ...valid, message: '<img src=x onerror=alert(1)>' }), mockRes());
    const html = mocks.sendMail.mock.calls[0][0].html;
    expect(html).not.toContain('<img');
    expect(html).toContain('&lt;img');
  });
});

describe('abuse controls', () => {
  it('drops honeypot submissions without sending, but answers 200', async () => {
    const res = mockRes();
    await handler(req({ ...valid, website: 'http://spam.test' }), res);
    expect(res.statusCode).toBe(200);
    expect(res.body.success).toBe(true); // indistinguishable from success
    expect(mocks.sendMail).not.toHaveBeenCalled();
  });

  it('rate limits the fourth request from one IP', async () => {
    const ip = '203.0.113.9';
    for (let i = 0; i < 3; i += 1) {
      const res = mockRes();
      await handler(req(valid, { ip }), res);
      expect(res.statusCode).toBe(200);
    }
    const blocked = mockRes();
    await handler(req(valid, { ip }), blocked);
    expect(blocked.statusCode).toBe(429);
    expect(mocks.sendMail).toHaveBeenCalledTimes(3);
  });

  it('rejects non-POST methods', async () => {
    const res = mockRes();
    await handler(req(valid, { method: 'GET' }), res);
    expect(res.statusCode).toBe(405);
    expect(mocks.sendMail).not.toHaveBeenCalled();
  });
});

describe('CORS', () => {
  it('never sends a wildcard origin', async () => {
    const res = mockRes();
    await handler(req(valid), res);
    expect(res.headers['access-control-allow-origin']).not.toBe('*');
  });

  it('echoes an allowlisted origin', async () => {
    const res = mockRes();
    await handler(req(valid, { origin: 'https://harmanpunn.me' }), res);
    expect(res.headers['access-control-allow-origin']).toBe('https://harmanpunn.me');
    expect(res.headers.vary).toBe('Origin');
  });

  it('omits the header for an unknown origin', async () => {
    const res = mockRes();
    await handler(req(valid, { origin: 'https://evil.test' }), res);
    expect(res.headers['access-control-allow-origin']).toBeUndefined();
  });
});

describe('error handling', () => {
  it('does not leak the internal error message', async () => {
    mocks.sendMail.mockRejectedValue(new Error('SMTP 535 secret-credential-detail'));
    const res = mockRes();
    await handler(req(valid), res);

    expect(res.statusCode).toBe(500);
    expect(JSON.stringify(res.body)).not.toContain('secret-credential-detail');
    expect(JSON.stringify(res.body)).not.toContain('535');
  });

  it('reports a configuration problem without sending', async () => {
    delete process.env.GMAIL_APP_PASSWORD;
    const res = mockRes();
    await handler(req(valid), res);
    expect(res.statusCode).toBe(500);
    expect(mocks.sendMail).not.toHaveBeenCalled();
  });
});
