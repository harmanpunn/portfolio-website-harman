import { describe, it, expect } from 'vitest';

// This file deliberately does NOT mock nodemailer. tests/contact.test.mjs
// mocks it to assert handler behaviour, which means those 19 tests would keep
// passing even if the real module stopped loading. Crossing three majors
// (7 -> 10, where nodemailer migrated to TypeScript with separate ESM and
// CommonJS builds) is exactly the change that breaks interop silently, so the
// real module's shape is asserted here. Nothing below opens a connection.
describe('nodemailer real module interop', () => {
  it('resolves through the same default-or-namespace dance api/contact.js uses', async () => {
    const mod = await import('nodemailer');
    const nodemailer = mod.default || mod;
    expect(typeof nodemailer.createTransport).toBe('function');
  });

  it('builds a transport exposing the two methods the handler calls', async () => {
    const mod = await import('nodemailer');
    const nodemailer = mod.default || mod;
    const transport = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: 'test@example.test', pass: 'not-a-real-password' },
    });

    expect(typeof transport.sendMail).toBe('function');
    expect(typeof transport.verify).toBe('function');
  });

  // nodemailer 10 kept lib/well-known/services.json, which is what makes the
  // `service: 'gmail'` shorthand work. If a future release drops it, the
  // shorthand would silently resolve to nothing instead of Gmail's SMTP host.
  it('still resolves the "gmail" service shorthand to Gmail SMTP', async () => {
    const mod = await import('nodemailer');
    const nodemailer = mod.default || mod;
    const transport = nodemailer.createTransport({
      service: 'gmail',
      auth: { user: 'test@example.test', pass: 'not-a-real-password' },
    });

    const host = transport.transporter?.options?.host ?? transport.options?.host;
    expect(host).toBe('smtp.gmail.com');
  });

  it('is on a version past the SMTP/header-injection advisories', async () => {
    const { default: pkg } = await import('nodemailer/package.json', { with: { type: 'json' } });
    // The advisory range was <=10.1.3 (SMTP command injection via
    // envelope.size, CRLF injection via transport name, List-* header
    // injection), so a major check alone is not enough: 10.0.0 would satisfy
    // it while still being vulnerable. Compare the full version.
    const [major, minor, patch] = pkg.version.split('.').map(Number);
    const atLeast = (a, b, c) =>
      major > a || (major === a && (minor > b || (minor === b && patch >= c)));
    expect(atLeast(10, 1, 4), `nodemailer ${pkg.version} is within the advisory range`).toBe(true);
  });
});
