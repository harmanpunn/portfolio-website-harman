#!/usr/bin/env node

// Build-time content fetcher for SSG
import { writeFileSync, mkdirSync, existsSync } from 'fs';
import { dirname } from 'path';
import { fileURLToPath } from 'url';
import { config } from 'dotenv';

const __filename = fileURLToPath(import.meta.url);
const __dirname = dirname(__filename);

// Load environment variables from .env.local
config({ path: '.env.local' });

// Configuration
const NOTION_TOKEN = process.env.NOTION_TOKEN || process.env.VITE_NOTION_TOKEN;
const NOTION_DATABASE_ID = process.env.NOTION_DATABASE_ID || process.env.VITE_NOTION_DATABASE_ID;

// Writes placeholder posts so `npm run dev` works without Notion access.
// This used to run at module load and end in process.exit(0), which meant
// importing this file anywhere without credentials (CI, unit tests) killed the
// process. It is now only called from the direct-invocation path below.
function writeFallbackContent() {
  console.log('\u26a0\ufe0f Notion credentials not found. Creating fallback static content...');

  // Fixed timestamp, never new Date(): routes.tsx bakes loader data into the
  // prerendered HTML, and a value that changes between runs shows up as a
  // React #418 hydration mismatch.
  const FALLBACK_TIME = '2026-01-01T00:00:00.000Z';

  // Same shape formatPost produces, so every later build step (routes.tsx
  // getStaticPaths, inject-seo, generate-sitemap) reads these exactly as it
  // reads real posts.
  const fallbackPosts = [
    {
      id: 'sample-1',
      title: 'Getting Started with AI',
      slug: 'getting-started-with-ai',
      excerpt: 'An introduction to artificial intelligence and its applications in modern development.',
      content: '# Getting Started with AI\n\nThis is a sample post used when Notion credentials are absent.\n\n',
      publishedDate: '2024-01-15',
      tags: ['AI', 'Machine Learning'],
      status: 'Published',
      isPublic: true,
      coverImage: '',
      last_edited_time: FALLBACK_TIME,
    },
    {
      id: 'sample-2',
      title: 'Building Modern Web Applications',
      slug: 'building-modern-web-applications',
      excerpt: 'Learn how to build scalable and performant web applications using modern technologies.',
      content: '# Building Modern Web Applications\n\nThis is a sample post used when Notion credentials are absent.\n\n',
      publishedDate: '2024-01-20',
      tags: ['Web Development', 'React'],
      status: 'Published',
      isPublic: true,
      coverImage: '',
      last_edited_time: FALLBACK_TIME,
    },
  ];

  // public/static-data, NOT src/data. The rest of the build reads from
  // public/static-data; writing anywhere else left inject-seo to die on a
  // missing posts.json, which made the build impossible without credentials.
  const staticDir = './public/static-data';
  mkdirSync(staticDir, { recursive: true });

  writeFileSync(`${staticDir}/posts.json`, JSON.stringify(fallbackPosts, null, 2));

  fallbackPosts.forEach((post) => {
    writeFileSync(`${staticDir}/post-${post.slug}.json`, JSON.stringify(post, null, 2));
  });

  writeFileSync(
    `${staticDir}/metadata.json`,
    JSON.stringify(
      fallbackPosts.map(({ id, slug, last_edited_time }) => ({ id, slug, last_edited_time })),
      null,
      2,
    ),
  );

  console.log(`\u2705 Created ${fallbackPosts.length} fallback posts in ${staticDir}/`);
}

// Dynamic import for Notion client
let Client;

async function initializeNotion() {
  if (!Client) {
    const notionModule = await import('@notionhq/client');
    Client = notionModule.Client;
  }
}

// Helper functions (copied from your API)
function getPlainText(richText) {
  return richText?.map(t => t.plain_text).join('') || '';
}

function richTextToMarkdown(richText) {
  if (!richText || !Array.isArray(richText)) return '';
  
  return richText.map(textObj => {
    let text = textObj.plain_text || '';
    const annotations = textObj.annotations || {};
    
    if (annotations.bold) text = `**${text}**`;
    if (annotations.italic) text = `*${text}*`;
    if (annotations.code) text = `\`${text}\``;
    if (annotations.strikethrough) text = `~~${text}~~`;
    if (annotations.underline) text = `<u>${text}</u>`;
    
    if (textObj.href) text = `[${text}](${textObj.href})`;
    
    return text;
  }).join('');
}

// Notion serves uploaded files from S3 behind signed URLs that expire in about
// 24 hours. Baking one into the static build means the media 404s the next day,
// so every Notion-hosted file is downloaded into public/blog-media/<slug>/ at
// build time and rewritten to a site-relative path. External URLs are already
// stable and pass through untouched.
const MEDIA_ROOT = './public/blog-media';

function slugifyTitle(title) {
  return title.toLowerCase()
              .replace(/[^a-z0-9\s-]/g, '')
              .replace(/\s+/g, '-')
              .trim();
}

// Single source of truth for a page's slug, so the media folder and the post
// URL can never drift apart.
function getPageSlug(page) {
  const title = getPlainText(page.properties.Title?.title || []) || 'Untitled';
  return slugifyTitle(title) || page.id;
}

async function localizeMedia(block, slug) {
  const data = block[block.type] || {};

  const externalUrl = data.external?.url;
  if (externalUrl) return externalUrl;

  const signedUrl = data.file?.url;
  if (!signedUrl) return '';

  const fileName = signedUrl.split('?')[0].split('/').pop();
  if (!fileName) return signedUrl;

  const dir = `${MEDIA_ROOT}/${slug}`;
  const destPath = `${dir}/${fileName}`;
  const publicPath = `/blog-media/${slug}/${fileName}`;

  // Same file referenced twice in one post: only fetch it once.
  if (existsSync(destPath)) return publicPath;

  try {
    const response = await fetch(signedUrl);
    if (!response.ok) throw new Error(`HTTP ${response.status}`);
    mkdirSync(dir, { recursive: true });
    writeFileSync(destPath, Buffer.from(await response.arrayBuffer()));
    console.log(`   \u2b07 ${publicPath}`);
    return publicPath;
  } catch (error) {
    // Fall back to the signed URL: a post with media that expires tomorrow
    // still beats a post with the block silently missing.
    console.error(`   \u26a0 media download failed for ${fileName}: ${error.message}`);
    return signedUrl;
  }
}

// A Notion table's text lives in table_row.cells, NOT in child blocks, so the
// generic child-block recursion cannot reach it. Render the whole table here.
function tableToMarkdown(tableBlock, rowBlocks) {
  const rows = rowBlocks
    .filter(row => row.type === 'table_row')
    .map(row => (row.table_row.cells || []).map(cell =>
      richTextToMarkdown(cell).replace(/\|/g, '\\|').replace(/\s*\n\s*/g, ' ').trim()
    ));

  if (rows.length === 0) return '';

  const width = tableBlock.table?.table_width || rows[0].length;
  const pad = (cells) => {
    const padded = cells.slice(0, width);
    while (padded.length < width) padded.push('');
    return padded;
  };

  // GFM requires a header row. When Notion says there isn't one, emit an empty
  // header so the table still renders as a table instead of as raw pipes.
  const hasHeader = tableBlock.table?.has_column_header === true;
  const header = hasHeader ? pad(rows[0]) : Array(width).fill('');
  const body = (hasHeader ? rows.slice(1) : rows).map(pad);

  return [
    `| ${header.join(' | ')} |`,
    `| ${Array(width).fill('---').join(' | ')} |`,
    ...body.map(row => `| ${row.join(' | ')} |`),
  ].join('\n') + '\n\n';
}

function blockToMarkdown(block, depth = 0) {
  const { type } = block;
  const indent = '  '.repeat(depth);
  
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
      if (depth > 0) {
        return `${indent}- ${richTextToMarkdown(block.numbered_list_item.rich_text)}\n`;
      }
      return `${indent}1. ${richTextToMarkdown(block.numbered_list_item.rich_text)}\n`;
    case 'code':
      const language = block.code.language || '';
      const code = getPlainText(block.code.rich_text);
      return `\`\`\`${language}\n${code}\n\`\`\`\n\n`;
    case 'quote':
      return `> ${richTextToMarkdown(block.quote.rich_text)}\n\n`;
    case 'divider':
      return '---\n\n';
    // 'image' and 'video' need an await to localize their URL, so they are
    // handled in blockToMarkdownWithChildren before this switch runs.
    // 'column_list'/'column' carry no text of their own; their children are
    // picked up by the recursion, which flattens columns into normal flow.
    case 'column_list':
    case 'column':
      return '';
    default:
      return '';
  }
}

async function getPageContent(notion, pageId, slug) {
  const response = await notion.blocks.children.list({
    block_id: pageId,
    page_size: 100,
  });

  let content = '';
  for (const block of response.results) {
    content += await blockToMarkdownWithChildren(notion, block, slug);
  }

  return content;
}

async function blockToMarkdownWithChildren(notion, block, slug, depth = 0) {
  // Tables own their rows' text, so render the table as a unit and skip the
  // generic child recursion below (which would yield nothing for table_row).
  if (block.type === 'table') {
    try {
      const rowsResponse = await notion.blocks.children.list({
        block_id: block.id,
        page_size: 100,
      });
      return tableToMarkdown(block, rowsResponse.results);
    } catch (error) {
      console.error('Error fetching table rows:', error);
      return '';
    }
  }

  // Media needs an await to download, which the sync switch cannot do.
  // Videos are emitted with image syntax; BlogPost.tsx renders a <video> when
  // the src has a video extension.
  if (block.type === 'image' || block.type === 'video') {
    const url = await localizeMedia(block, slug);
    const caption = richTextToMarkdown(block[block.type]?.caption || []);
    return url ? `![${caption}](${url})\n\n` : '';
  }

  let content = blockToMarkdown(block, depth);
  
  if (block.has_children) {
    try {
      const childrenResponse = await notion.blocks.children.list({
        block_id: block.id,
        page_size: 100,
      });
      
      for (const childBlock of childrenResponse.results) {
        content += await blockToMarkdownWithChildren(notion, childBlock, slug, depth + 1);
      }
    } catch (error) {
      console.error('Error fetching child blocks:', error);
    }
  }
  
  return content;
}

function formatPost(page, content) {
  const properties = page.properties;
  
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
      case 'checkbox':
        return prop.checkbox || false;
      default:
        return '';
    }
  };
  
  const title = getPropertyValue('Title', 'title') || 'Untitled';
  const slug = getPageSlug(page);
                   
  const excerpt = getPropertyValue('Description', 'rich_text') || 
                  content.substring(0, 200) + '...';
                  
  const publishedDate = getPropertyValue('Publish Date', 'date') || 
                       new Date().toISOString();
                       
  const tags = getPropertyValue('Categories', 'multi_select') || [];
  const status = getPropertyValue('Status', 'select') || 'Draft';
  const isPublic = getPropertyValue('Public', 'checkbox');
  
  return {
    id: page.id,
    title,
    slug,
    excerpt,
    content,
    publishedDate,
    tags,
    status,
    isPublic,
    coverImage: '',
    last_edited_time: page.last_edited_time
  };
}

async function fetchAllPosts() {
  console.log('🚀 Starting build-time content fetch...');
  
  try {
    await initializeNotion();
    const notion = new Client({ auth: NOTION_TOKEN });

    console.log('📡 Querying Notion database...');
    const response = await notion.databases.query({
      database_id: NOTION_DATABASE_ID
    });

    console.log(`📄 Found ${response.results.length} posts`);

    // Gate on the Notion properties BEFORE fetching any content. Converting a
    // draft would download its media into public/, publishing unreleased
    // imagery at a guessable URL even though the post itself stays hidden.
    const publishablePages = response.results.filter(page => {
      const status = page.properties.Status?.select?.name;
      const isPublic = page.properties.Public?.checkbox === true;
      return status === 'Published' && isPublic;
    });

    const skipped = response.results.length - publishablePages.length;
    if (skipped > 0) {
      console.log(`⏭️  Skipping ${skipped} post(s) not marked Published + Public`);
    }

    const publishedPosts = await Promise.all(
      publishablePages.map(async (page) => {
        console.log(`⏳ Processing: ${getPlainText(page.properties.Title?.title || []) || 'Untitled'}`);
        const slug = getPageSlug(page);
        const content = await getPageContent(notion, page.id, slug);
        return formatPost(page, content);
      })
    );

    console.log(`✅ Processed ${publishedPosts.length} published posts`);

    // Create static data directory
    const staticDir = './public/static-data';
    mkdirSync(staticDir, { recursive: true });

    // Write posts data
    writeFileSync(
      `${staticDir}/posts.json`,
      JSON.stringify(publishedPosts, null, 2)
    );

    // Write individual post files
    publishedPosts.forEach(post => {
      writeFileSync(
        `${staticDir}/post-${post.slug}.json`,
        JSON.stringify(post, null, 2)
      );
    });

    // Write metadata for client-side caching
    const metadata = publishedPosts.map(post => ({
      id: post.id,
      slug: post.slug,
      last_edited_time: post.last_edited_time
    }));

    writeFileSync(
      `${staticDir}/metadata.json`,
      JSON.stringify(metadata, null, 2)
    );

    console.log('🎉 Build-time content fetch completed!');
    console.log(`📁 Generated files in ${staticDir}/`);
    
    return publishedPosts;
  } catch (error) {
    console.error('❌ Build-time fetch failed:', error);
    process.exit(1);
  }
}

// Run if called directly
if (import.meta.url === `file://${process.argv[1]}`) {
  if (!NOTION_TOKEN || !NOTION_DATABASE_ID) {
    writeFallbackContent();
  } else {
    fetchAllPosts();
  }
}

// Pure helpers are exported for unit tests; fetchAllPosts is the entry point.
export {
  fetchAllPosts,
  tableToMarkdown,
  blockToMarkdown,
  slugifyTitle,
  getPageSlug,
  richTextToMarkdown,
  getPlainText,
};
