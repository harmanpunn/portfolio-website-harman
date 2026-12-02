// Use dynamic import to avoid CommonJS/ES module conflicts
let Client;

async function initializeNotion() {
  if (!Client) {
    const notionModule = await import('@notionhq/client');
    Client = notionModule.Client;
  }
}

// Helper function to extract text from Notion rich text with formatting
function getPlainText(richText) {
  return richText?.map(t => t.plain_text).join('') || '';
}

// Helper function to convert rich text with annotations to Markdown
function richTextToMarkdown(richText) {
  if (!richText || !Array.isArray(richText)) return '';
  
  return richText.map(textObj => {
    let text = textObj.plain_text || '';
    const annotations = textObj.annotations || {};
    
    // Apply formatting based on annotations
    if (annotations.bold) {
      text = `**${text}**`;
    }
    if (annotations.italic) {
      text = `*${text}*`;
    }
    if (annotations.code) {
      text = `\`${text}\``;
    }
    if (annotations.strikethrough) {
      text = `~~${text}~~`;
    }
    if (annotations.underline) {
      // Markdown doesn't have native underline, but we can use HTML
      text = `<u>${text}</u>`;
    }
    
    // Handle links
    if (textObj.href) {
      text = `[${text}](${textObj.href})`;
    }
    
    return text;
  }).join('');
}

// Convert Notion blocks to Markdown
function blockToMarkdown(block, depth = 0) {
  const { type } = block;
  const indent = '  '.repeat(depth); // 2 spaces per depth level
  
  switch (type) {
    case 'paragraph':
      return richTextToMarkdown(block.paragraph.rich_text) + '\n\n';
    case 'heading_1':
      return `# ${richTextToMarkdown(block.heading_1.rich_text)}\n\n`;
    case 'heading_2':
      return `## ${richTextToMarkdown(block.heading_2.rich_text)}\n\n`;
    case 'heading_3':
      return `### ${richTextToMarkdown(block.heading_3.rich_text)}\n\n`;
    case 'bulleted_list_item':
      return `${indent}- ${richTextToMarkdown(block.bulleted_list_item.rich_text)}\n`;
    case 'numbered_list_item':
      // For nested numbered items, use bullet points to avoid numbering conflicts
      if (depth > 0) {
        return `${indent}- ${richTextToMarkdown(block.numbered_list_item.rich_text)}\n`;
      }
      return `${indent}1. ${richTextToMarkdown(block.numbered_list_item.rich_text)}\n`;
    case 'code':
      const language = block.code.language || '';
      const code = getPlainText(block.code.rich_text); // Code blocks don't need rich formatting
      const languageLabel = language.charAt(0).toUpperCase() + language.slice(1) || 'Code';
      return `\`\`\`${language}\n${code}\n\`\`\`\n\n`;
    case 'quote':
      return `> ${richTextToMarkdown(block.quote.rich_text)}\n\n`;
    case 'divider':
      return '---\n\n';
    case 'image':
      const imageUrl = block.image.external?.url || block.image.file?.url;
      const caption = richTextToMarkdown(block.image.caption || []);
      return `![${caption}](${imageUrl})\n\n`;
    default:
      return '';
  }
}

// Get page content from blocks
async function getPageContent(notion, pageId) {
  const response = await notion.blocks.children.list({
    block_id: pageId,
    page_size: 100,
  });

  let content = '';
  for (const block of response.results) {
    content += await blockToMarkdownWithChildren(notion, block);
  }

  return content;
}

// Convert block to markdown and handle children recursively
async function blockToMarkdownWithChildren(notion, block, depth = 0) {
  let content = blockToMarkdown(block, depth);
  
  // If the block has children, fetch and process them
  if (block.has_children) {
    try {
      const childrenResponse = await notion.blocks.children.list({
        block_id: block.id,
        page_size: 100,
      });
      
      for (const childBlock of childrenResponse.results) {
        content += await blockToMarkdownWithChildren(notion, childBlock, depth + 1);
      }
    } catch (error) {
      console.error('Error fetching child blocks:', error);
    }
  }
  
  return content;
}

// Format post data - using blocks for content
function formatPost(page, content) {
  const properties = page.properties;
  
  // Helper function to get property value safely
  const getPropertyValue = (propName, type) => {
    const prop = properties[propName];
    if (!prop) return null;
    
    switch (type) {
      case 'title':
        return getPlainText(prop.title || []);
      case 'rich_text':
        return getPlainText(prop.rich_text || []);
      case 'select':
        return prop.select?.name || '';
      case 'multi_select':
        return prop.multi_select?.map(item => item.name) || [];
      case 'date':
        return prop.date?.start || '';
      case 'files':
        return prop.files?.[0]?.external?.url || prop.files?.[0]?.file?.url || '';
      case 'checkbox':
        return prop.checkbox || false;
      default:
        return '';
    }
  };
  
  // Use your actual database property names
  const title = getPropertyValue('Title', 'title') || 'Untitled';
  
  // Generate slug from title if not available
  const slug = title.toLowerCase()
                   .replace(/[^a-z0-9\s-]/g, '') // Remove special characters
                   .replace(/\s+/g, '-') // Replace spaces with hyphens
                   .trim() || page.id;
                   
  const excerpt = getPropertyValue('Description', 'rich_text') || 
                  content.substring(0, 200) + '...';
                  
  const publishedDate = getPropertyValue('Publish Date', 'date') || 
                       new Date().toISOString();
                       
  const tags = getPropertyValue('Categories', 'multi_select') || [];
  
  const status = getPropertyValue('Status', 'select') || 'Draft';
  
  const isPublic = getPropertyValue('Public', 'checkbox');
  
  // No cover image property in your schema
  const coverImage = '';
  
  return {
    id: page.id,
    title,
    slug,
    excerpt,
    content, // Use the blocks content
    publishedDate,
    tags,
    status,
    isPublic,
    coverImage,
    last_edited_time: page.last_edited_time
  };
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

  // Force cache headers - override Vercel defaults
  res.setHeader('Cache-Control', 'public, s-maxage=300, max-age=300, stale-while-revalidate=600');
  res.setHeader('CDN-Cache-Control', 's-maxage=300');
  res.setHeader('Vercel-CDN-Cache-Control', 's-maxage=300');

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
      error: 'Server configuration error: NOTION_TOKEN not found',
      details: 'Please check environment variables in Vercel dashboard'
    });
  }

  if (!process.env.NOTION_DATABASE_ID) {
    console.error('NOTION_DATABASE_ID environment variable is not set');
    return res.status(500).json({ 
      error: 'Server configuration error: NOTION_DATABASE_ID not found',
      details: 'Please check environment variables in Vercel dashboard'
    });
  }

  try {
    // Initialize Notion client
    await initializeNotion();
    const notion = new Client({
      auth: process.env.NOTION_TOKEN,
    });
    const databaseId = process.env.NOTION_DATABASE_ID;

    console.log('Notion client initialized successfully');

    const { slug } = req.query;

    if (slug && typeof slug === 'string') {
      console.log('Fetching single post with slug:', slug);
      
      // Get a single post by slug - simplified query
      const response = await notion.databases.query({
        database_id: databaseId
        // We'll search through all posts and find by slug in the results
      });

      // Find the post with matching slug
      const allPosts = await Promise.all(
        response.results.map(async (page) => {
          const content = await getPageContent(notion, page.id);
          return formatPost(page, content);
        })
      );
      
      // Filter for published and public posts, then find by slug
      const publishedPosts = allPosts.filter(post => 
        post.status === 'Published' && post.isPublic === true
      );
      
      const post = publishedPosts.find(p => p.slug === slug);
      
      if (!post) {
        console.log('No published post found with slug:', slug);
        return res.status(404).json({ error: 'Post not found' });
      }

      console.log('Successfully fetched post:', post.title);
      return res.status(200).json(post);
    } else {
      console.log('Fetching all posts');
      
      // Get all posts - remove filters for now to see what we get
      const response = await notion.databases.query({
        database_id: databaseId
        // Remove filters and sorting for now - we'll handle filtering on the client side
      });

      console.log('Found', response.results.length, 'posts');

      const allPosts = await Promise.all(
        response.results.map(async (page) => {
          const content = await getPageContent(notion, page.id);
          return formatPost(page, content);
        })
      );

      // Filter for published and public posts
      const publishedPosts = allPosts.filter(post => 
        post.status === 'Published' && post.isPublic === true
      );

      console.log('Successfully processed', publishedPosts.length, 'published posts');
      return res.status(200).json(publishedPosts);
    }
  } catch (error) {
    console.error('Notion API error:', error);
    
    // Return more specific error information
    if (error.code === 'unauthorized') {
      return res.status(401).json({ 
        error: 'Notion API authentication failed',
        details: 'Check if your NOTION_TOKEN is valid and has access to the database'
      });
    }
    
    if (error.code === 'object_not_found') {
      return res.status(404).json({ 
        error: 'Notion database not found',
        details: 'Check if your NOTION_DATABASE_ID is correct and the database is shared with your integration'
      });
    }

    return res.status(500).json({
      error: 'Failed to fetch from Notion',
      details: error.message || 'Unknown error occurred'
    });
  }
}