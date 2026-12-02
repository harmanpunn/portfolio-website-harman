#!/usr/bin/env node
import fs from 'fs/promises';
import path from 'path';
import { fileURLToPath } from 'url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const distDir = path.join(__dirname, '../dist');

// Escape text for interpolation into HTML (attribute values and element text).
export function escapeHtml(value) {
  return String(value ?? '')
    .replace(/&/g, '&amp;')
    .replace(/</g, '&lt;')
    .replace(/>/g, '&gt;')
    .replace(/"/g, '&quot;');
}

// IMPORTANT: every html.replace() below passes a FUNCTION, never a template
// string. In a replacement string, `$1`, `$&`, `` $` `` and `$'` are special,
// so post content containing them gets mangled. A post described as costing
// "$1.58" turned the literal `$1` into the whole captured <meta> tag, whose
// `>` closed the attribute early and spilled the rest of the sentence into
// the page body. A replacement function receives the text verbatim.

// The per-post HTML transform, separated from file IO so it can be unit
// tested. Returns the rewritten HTML; never mutates its arguments.
export function injectPostTags(html, post) {
        // Generate blog post specific SEO tags
        const blogTitle = `${post.title} | Harmanpreet Singh`;
        const blogDescription = post.excerpt;
        const blogUrl = `https://harmanpunn.me/blog/${post.slug}`;
        const blogImage = post.coverImage || "https://harmanpunn.me/og-image.jpg";
        
        // Generate article-specific JSON-LD
        const articleJsonLd = {
          "@context": "https://schema.org",
          "@type": "Article",
          "headline": post.title,
          "description": post.excerpt,
          "author": {
            "@type": "Person",
            "@id": "https://harmanpunn.me/#person",
            "name": "Harmanpreet Singh",
            "url": "https://harmanpunn.me"
          },
          "publisher": {
            "@type": "Person",
            "@id": "https://harmanpunn.me/#person"
          },
          "datePublished": post.publishedDate,
          "dateModified": post.last_edited_time,
          "url": blogUrl,
          "image": blogImage,
          "keywords": post.tags.join(', '),
          "articleSection": "Technology",
          "wordCount": Math.floor(post.content.length / 5) // Approximate word count
        };
        
        // Replace title
        html = html.replace(
          /<title>.*?<\/title>/,
          () => `<title>${escapeHtml(blogTitle)}</title>`
        );
        
        // Replace meta description
        html = html.replace(
          /<meta name="description" content=".*?"/,
          () => `<meta name="description" content="${escapeHtml(blogDescription)}"`
        );
        
        // Replace Open Graph tags
        html = html.replace(
          /<meta property="og:title" content=".*?"/,
          () => `<meta property="og:title" content="${escapeHtml(blogTitle)}"`
        );
        html = html.replace(
          /<meta property="og:description" content=".*?"/,
          () => `<meta property="og:description" content="${escapeHtml(blogDescription)}"`
        );
        html = html.replace(
          /<meta property="og:type" content=".*?"/,
          `<meta property="og:type" content="article"`
        );
        html = html.replace(
          /<meta property="og:url" content=".*?"/,
          () => `<meta property="og:url" content="${escapeHtml(blogUrl)}"`
        );
        html = html.replace(
          /<meta property="og:image" content=".*?"/,
          () => `<meta property="og:image" content="${escapeHtml(blogImage)}"`
        );
        
        // Add article-specific Open Graph tags
        const articleMetaTags = `
    <meta property="article:published_time" content="${post.publishedDate}" />
    <meta property="article:modified_time" content="${post.last_edited_time}" />
    <meta property="article:author" content="Harmanpreet Singh" />
    <meta property="article:section" content="Technology" />
    ${post.tags.map(tag => `<meta property="article:tag" content="${escapeHtml(tag)}" />`).join('\n    ')}`;
        
        // Insert article meta tags after existing og:image tag
        html = html.replace(
          /<meta property="og:image"[^>]*>/,
          (match) => `${match}${articleMetaTags}`
        );
        
        // Add canonical URL
        const canonicalTag = `<link rel="canonical" href="${blogUrl}" />`;
        html = html.replace(
          /<meta property="og:image:height"[^>]*>/,
          (match) => `${match}\n    \n    ${canonicalTag}`
        );
        
        // Update Twitter meta tags
        html = html.replace(
          /<meta name="twitter:image" content=".*?"/,
          () => `<meta name="twitter:image" content="${escapeHtml(blogImage)}"`
        );
        
        // Add Twitter-specific meta tags for articles
        const twitterMetaTags = `
    <meta name="twitter:title" content="${escapeHtml(blogTitle)}" />
    <meta name="twitter:description" content="${escapeHtml(blogDescription)}" />`;
        
        html = html.replace(
          /<meta name="twitter:image"[^>]*>/,
          (match) => `${match}${twitterMetaTags}`
        );
        
        // Replace or add JSON-LD structured data for the article
        // JSON.stringify does not escape < or >, so a title or description
        // containing "</script>" would close this script element and inject
        // arbitrary markup into the page. \u003c is a valid JSON escape that
        // parses back to "<", so the data is unchanged but the raw text can
        // never contain a closing tag.
        const jsonLdScript = `<script type="application/ld+json">
${JSON.stringify(articleJsonLd, null, 2).replace(/</g, '\\u003c')}
    </script>`;
        
        // Find and replace the existing JSON-LD script
        html = html.replace(
          /<script type="application\/ld\+json">[\s\S]*?<\/script>/,
          () => jsonLdScript
        );
        
  return html;
}

/**
 * Inject proper SEO meta tags into generated HTML files
 */
async function injectSEOTags() {
  console.log('🔧 Starting SEO tag injection...');
  
  try {
    // Load blog post data
    const postsPath = path.join(__dirname, '../public/static-data/posts.json');
    const posts = JSON.parse(await fs.readFile(postsPath, 'utf-8'));
    
    // Process each blog post HTML file
    for (const post of posts) {
      const htmlPath = path.join(distDir, 'blog', post.slug, 'index.html');
      
      try {
        let html = await fs.readFile(htmlPath, 'utf-8');
        
        html = injectPostTags(html, post);

        // Write updated HTML
        await fs.writeFile(htmlPath, html, 'utf-8');
        console.log(`✅ Updated SEO tags for: ${post.title}`);
        
      } catch (error) {
        console.warn(`⚠️  Could not update SEO tags for ${post.slug}:`, error.message);
      }
    }
    
    console.log('🎉 SEO tag injection completed!');
    
  } catch (error) {
    console.error('❌ Error during SEO tag injection:', error);
    process.exit(1);
  }
}

// Run only when invoked directly (npm run inject-seo), so tests can import
// the helpers without triggering a build step.
if (import.meta.url === `file://${process.argv[1]}`) {
  injectSEOTags();
}