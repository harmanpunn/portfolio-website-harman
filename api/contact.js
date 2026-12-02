// Use dynamic import to avoid CommonJS/ES module conflicts
let nodemailer;

async function initializeNodemailer() {
  if (!nodemailer) {
    const nodemailerModule = await import('nodemailer');
    // Nodemailer exports are different, need to handle both default and named exports
    nodemailer = nodemailerModule.default || nodemailerModule;
  }
}

// Only these origins may call this endpoint from a browser. The form is served
// from the same origin, so it needs no cross-origin access at all; `*` only
// made the endpoint easier to drive from someone else's page.
const ALLOWED_ORIGINS = [
  'https://harmanpunn.me',
  'https://www.harmanpunn.me',
  'http://localhost:8080',
  'http://localhost:5173',
];

// Length caps. Without these a single request can carry up to Vercel's 4.5MB
// body limit straight into an email.
const LIMITS = { name: 100, email: 254, subject: 200, message: 5000 };

// Per-IP rate limit. This lives in module scope, so it is shared across
// requests handled by the same warm instance and resets on a cold start.
// It is a speed bump, not a guarantee: it does not coordinate across
// instances or regions, and it does not survive IP rotation. The durable
// version of this control is a Vercel WAF rate-limit rule on /api/contact.
const RATE_LIMIT_WINDOW_MS = 60 * 60 * 1000;
const RATE_LIMIT_MAX = 3;
const recentHits = new Map();

function clientIp(req) {
  const forwarded = req.headers['x-forwarded-for'];
  if (typeof forwarded === 'string' && forwarded.length > 0) {
    return forwarded.split(',')[0].trim();
  }
  return req.headers['x-real-ip'] || 'unknown';
}

function isRateLimited(ip) {
  const now = Date.now();
  const cutoff = now - RATE_LIMIT_WINDOW_MS;

  // Opportunistic cleanup so the map cannot grow without bound on a
  // long-lived instance.
  for (const [key, stamps] of recentHits) {
    const live = stamps.filter((t) => t > cutoff);
    if (live.length === 0) recentHits.delete(key);
    else recentHits.set(key, live);
  }

  const stamps = (recentHits.get(ip) || []).filter((t) => t > cutoff);
  if (stamps.length >= RATE_LIMIT_MAX) return true;

  stamps.push(now);
  recentHits.set(ip, stamps);
  return false;
}

// Sanitize user input to prevent XSS/HTML injection in emails
function escapeHtml(text) {
  if (!text) return '';
  const htmlEntities = {
    '&': '&amp;',
    '<': '&lt;',
    '>': '&gt;',
    '"': '&quot;',
    "'": '&#39;'
  };
  return String(text).replace(/[&<>"']/g, char => htmlEntities[char]);
}

// A newline in a value that reaches an email header is a header-injection
// attempt. Nodemailer encodes headers, so this is defence in depth.
function singleLine(text) {
  return String(text ?? '').replace(/[\r\n]+/g, ' ').trim();
}

export default async function handler(req, res) {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'POST, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  if (req.method !== 'POST') {
    return res.status(405).json({ error: 'Method not allowed' });
  }

  if (!process.env.GMAIL_USER || !process.env.GMAIL_APP_PASSWORD) {
    console.error('Gmail credentials not configured');
    return res.status(500).json({ error: 'Email service not configured' });
  }

  const ip = clientIp(req);
  if (isRateLimited(ip)) {
    console.warn(`Rate limit hit for ${ip}`);
    return res.status(429).json({
      error: 'Too many requests',
      details: 'Please wait a while before sending another message.'
    });
  }

  try {
    await initializeNodemailer();

    const { name, email, subject, message, website } = req.body || {};

    // Honeypot: the real form leaves this hidden field empty. Answer 200 so a
    // bot cannot distinguish rejection from success, but send nothing.
    if (website) {
      console.warn(`Honeypot triggered for ${ip}`);
      return res.status(200).json({ success: true, message: 'Message sent successfully!' });
    }

    if (!name || !email || !subject || !message) {
      return res.status(400).json({
        error: 'Missing required fields',
        details: 'Name, email, subject, and message are all required'
      });
    }

    for (const [field, max] of Object.entries(LIMITS)) {
      const value = { name, email, subject, message }[field];
      if (String(value).length > max) {
        return res.status(400).json({
          error: 'Field too long',
          details: `${field} must be ${max} characters or fewer`
        });
      }
    }

    const emailRegex = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
    if (!emailRegex.test(email)) {
      return res.status(400).json({
        error: 'Invalid email format',
        details: 'Please provide a valid email address'
      });
    }

    const transporter = nodemailer.createTransport({
      service: 'gmail',
      auth: {
        user: process.env.GMAIL_USER,
        pass: process.env.GMAIL_APP_PASSWORD,
      },
    });

    await transporter.verify();

    const safeName = escapeHtml(name);
    const safeEmail = escapeHtml(email);
    const safeSubject = escapeHtml(subject);
    const safeMessage = escapeHtml(message).replace(/\n/g, '<br>');

    // NOTE: this handler deliberately sends exactly ONE email, to the site
    // owner. It previously also sent an "auto-reply" to the address supplied
    // in the request body, which made the endpoint an open relay: any caller
    // could have mail delivered to an arbitrary third party, from this Gmail
    // account, with a caller-controlled subject and body. Restoring a
    // confirmation email safely requires double opt-in (confirm the address
    // before sending to it), not just a rate limit.
    await transporter.sendMail({
      from: process.env.GMAIL_USER,
      to: process.env.GMAIL_USER,
      subject: `Portfolio Contact: ${singleLine(subject).slice(0, LIMITS.subject)}`,
      replyTo: singleLine(email),
      html: `
        <div style="font-family: Arial, sans-serif; max-width: 600px; margin: 0 auto;">
          <h2 style="color: #3b82f6; border-bottom: 2px solid #e5e7eb; padding-bottom: 10px;">
            New Contact Form Submission
          </h2>

          <div style="background-color: #f9fafb; padding: 20px; border-radius: 8px; margin: 20px 0;">
            <p><strong>Name:</strong> ${safeName}</p>
            <p><strong>Email:</strong> ${safeEmail}</p>
            <p><strong>Subject:</strong> ${safeSubject}</p>
          </div>

          <div style="margin: 20px 0;">
            <h3 style="color: #374151;">Message:</h3>
            <div style="background-color: #ffffff; padding: 15px; border-left: 4px solid #3b82f6; border-radius: 4px;">
              ${safeMessage}
            </div>
          </div>

          <div style="margin-top: 30px; padding-top: 20px; border-top: 1px solid #e5e7eb; font-size: 12px; color: #6b7280;">
            <p>Sent from the portfolio contact form. Reply directly to respond to ${safeName}.</p>
          </div>
        </div>
      `,
    });

    return res.status(200).json({
      success: true,
      message: 'Message sent successfully! I will get back to you soon.'
    });

  } catch (error) {
    // Log the detail server-side; return a generic message. Echoing
    // error.message handed callers internal failure detail.
    console.error('Email sending error:', error);
    return res.status(500).json({
      error: 'Failed to send email',
      details: 'Something went wrong sending your message. Please try again later.'
    });
  }
}
