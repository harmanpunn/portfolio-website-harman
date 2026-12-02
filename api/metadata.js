// Use dynamic import to avoid CommonJS/ES module conflicts
let Client;

async function initializeNotion() {
  if (!Client) {
    const notionModule = await import('@notionhq/client');
    Client = notionModule.Client;
  }
}

// Helper function to extract text from Notion rich text
function getPlainText(richText) {
  return richText?.map(t => t.plain_text).join('') || '';
}

// Format post metadata only (for caching checks)
function formatPostMetadata(page) {
  const properties = page.properties;
  
  // Helper function to get property value safely
  const getPropertyValue = (propName, type) => {
    const prop = properties[propName];
    if (!prop) return null;
    
    switch (type) {
      case 'title':
        return getPlainText(prop.title || []);
      case 'select':
        return prop.select?.name || '';
      case 'checkbox':
        return prop.checkbox || false;
      default:
        return '';
    }
  };
  
  const title = getPropertyValue('Title', 'title') || 'Untitled';
  const slug = title.toLowerCase()
                   .replace(/[^a-z0-9\s-]/g, '')
                   .replace(/\s+/g, '-')
                   .trim() || page.id;
  const status = getPropertyValue('Status', 'select') || 'Draft';
  const isPublic = getPropertyValue('Public', 'checkbox');
  
  return {
    id: page.id,
    slug,
    title,
    status,
    isPublic,
    last_edited_time: page.last_edited_time
  };
}

// Browsers may only call this from the site's own origins. The previous
// wildcard made the endpoint trivially drivable from anyone else's page.
const ALLOWED_ORIGINS = [
  'https://harmanpunn.me',
  'https://www.harmanpunn.me',
  'http://localhost:8080',
  'http://localhost:5173',
];

// Per-IP rate limit. Vercel caches by full URL, so a unique ?slug= on each
// request is a guaranteed cache MISS and a full Notion round-trip (measured
// at ~4.7s in production). Unlimited, that is a cheap way to exhaust Notion's
// API rate limit, break the blog for real visitors, and bill compute.
//
// Module scope, so it is shared across requests served by one warm instance
// and resets on a cold start: a speed bump, not a guarantee. It does not
// coordinate across instances or survive IP rotation. The durable control is
// a Vercel WAF rate-limit rule on this path.
const RATE_LIMIT_WINDOW_MS = 60 * 1000;
const RATE_LIMIT_MAX = 30;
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

  // Opportunistic cleanup so the map cannot grow without bound.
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

// Every slug this site generates is lowercase letters, digits and hyphens.
// Rejecting anything else costs nothing and stops junk reaching Notion.
const SLUG_PATTERN = /^[a-z0-9-]{1,120}$/;

function applyCors(req, res) {
  const origin = req.headers.origin;
  if (origin && ALLOWED_ORIGINS.includes(origin)) {
    res.setHeader('Access-Control-Allow-Origin', origin);
    res.setHeader('Vary', 'Origin');
  }
  res.setHeader('Access-Control-Allow-Methods', 'GET, OPTIONS');
  res.setHeader('Access-Control-Allow-Headers', 'Content-Type');
}

// Rejections must never be cached. The handlers below set a public s-maxage
// before these checks run, so without this a single 429 would be stored by
// the CDN and replayed to every other visitor.
function rejectUncached(res, status, error) {
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('CDN-Cache-Control', 'no-store');
  res.setHeader('Vercel-CDN-Cache-Control', 'no-store');
  return res.status(status).json({ error });
}

export default async function handler(req, res) {
  applyCors(req, res);

  // Force cache headers for metadata (shorter cache time)
  res.setHeader('Cache-Control', 'public, s-maxage=60, max-age=60, stale-while-revalidate=120');
  res.setHeader('CDN-Cache-Control', 's-maxage=60');
  res.setHeader('Vercel-CDN-Cache-Control', 's-maxage=60');

  if (req.method === 'OPTIONS') {
    return res.status(200).end();
  }

  const ip = clientIp(req);
  if (isRateLimited(ip)) {
    console.warn(`Rate limit hit for ${ip}`);
    return rejectUncached(res, 429, 'Too many requests');
  }

  if (req.query.slug !== undefined && !SLUG_PATTERN.test(String(req.query.slug))) {
    return rejectUncached(res, 400, 'Invalid slug');
  }

  // Check if environment variables are set
  if (!process.env.NOTION_TOKEN) {
    console.error('NOTION_TOKEN environment variable is not set');
    return res.status(500).json({ 
      error: 'Server configuration error: NOTION_TOKEN not found'
    });
  }

  if (!process.env.NOTION_DATABASE_ID) {
    console.error('NOTION_DATABASE_ID environment variable is not set');
    return res.status(500).json({ 
      error: 'Server configuration error: NOTION_DATABASE_ID not found'
    });
  }

  try {
    await initializeNotion();
    
    const notion = new Client({
      auth: process.env.NOTION_TOKEN,
    });

    const databaseId = process.env.NOTION_DATABASE_ID;
    const { slug } = req.query;

    if (slug) {
      // Get metadata for specific post
      console.log('Fetching metadata for slug:', slug);
      
      const response = await notion.databases.query({
        database_id: databaseId
      });

      const allPosts = response.results.map(page => formatPostMetadata(page));
      
      // Filter for published and public posts, then find by slug
      const publishedPosts = allPosts.filter(post => 
        post.status === 'Published' && post.isPublic === true
      );
      
      const post = publishedPosts.find(p => p.slug === slug);
      
      if (!post) {
        console.log('No published post found with slug:', slug);
        return res.status(404).json({ error: 'Post not found' });
      }

      console.log('Successfully fetched metadata for:', post.title);
      return res.status(200).json({
        id: post.id,
        slug: post.slug,
        last_edited_time: post.last_edited_time
      });
    } else {
      // Get metadata for all posts
      console.log('Fetching metadata for all posts');
      
      const response = await notion.databases.query({
        database_id: databaseId
      });

      console.log('Found', response.results.length, 'posts');

      const allPosts = response.results.map(page => formatPostMetadata(page));

      // Filter for published and public posts
      const publishedPosts = allPosts.filter(post => 
        post.status === 'Published' && post.isPublic === true
      );

      const metadata = publishedPosts.map(post => ({
        id: post.id,
        slug: post.slug,
        last_edited_time: post.last_edited_time
      }));

      console.log('Successfully processed metadata for', metadata.length, 'published posts');
      return res.status(200).json(metadata);
    }
  } catch (error) {
    console.error('Notion API error:', error);
    
    // Return more specific error information
    if (error.code === 'unauthorized') {
      return res.status(401).json({ 
        error: 'Notion API authentication failed'
      });
    }
    
    if (error.code === 'object_not_found') {
      return res.status(404).json({ 
        error: 'Notion database not found'
      });
    }

    return res.status(500).json({ 
      error: 'Failed to fetch metadata from Notion',
      details: error.message || 'Unknown error occurred'
    });
  }
}
