// Web integration: search the web and fetch/read pages.
// Runs in the Electron main process (Node) so there are no CORS limits.
// Uses DuckDuckGo's HTML endpoint for search — no API key required.

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 ' +
  '(KHTML, like Gecko) Chrome/124.0 Safari/537.36';

function decodeEntities(s) {
  return s
    .replace(/&amp;/g, '&')
    .replace(/&lt;/g, '<')
    .replace(/&gt;/g, '>')
    .replace(/&quot;/g, '"')
    .replace(/&#x27;/g, "'")
    .replace(/&#39;/g, "'")
    .replace(/&nbsp;/g, ' ');
}

function stripTags(html) {
  return decodeEntities(
    html
      .replace(/<script[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' ')
  )
    .replace(/[ \t]+/g, ' ')
    .replace(/\n\s*\n\s*\n+/g, '\n\n')
    .trim();
}

// DuckDuckGo wraps result links as /l/?uddg=<encoded real url> — unwrap them.
function unwrapDdgUrl(href) {
  try {
    const m = href.match(/[?&]uddg=([^&]+)/);
    if (m) return decodeURIComponent(m[1]);
    if (href.startsWith('//')) return 'https:' + href;
    return href;
  } catch {
    return href;
  }
}

async function webSearch(query, limit = 6) {
  const res = await fetch('https://html.duckduckgo.com/html/', {
    method: 'POST',
    headers: { 'User-Agent': UA, 'Content-Type': 'application/x-www-form-urlencoded' },
    body: new URLSearchParams({ q: query }).toString(),
  });
  if (!res.ok) throw new Error(`Search failed: HTTP ${res.status}`);
  const html = await res.text();

  const results = [];
  // Each result block contains a result__a anchor and a result__snippet.
  const blockRe = /<a[^>]*class="result__a"[^>]*href="([^"]+)"[^>]*>([\s\S]*?)<\/a>([\s\S]*?)(?=<a[^>]*class="result__a"|<\/div>\s*<\/div>\s*<\/div>|$)/g;
  let m;
  while ((m = blockRe.exec(html)) && results.length < limit) {
    const url = unwrapDdgUrl(m[1]);
    const title = stripTags(m[2]);
    const snipMatch = m[3].match(/class="result__snippet"[^>]*>([\s\S]*?)<\/a>/);
    const snippet = snipMatch ? stripTags(snipMatch[1]) : '';
    if (title && url.startsWith('http')) results.push({ title, url, snippet });
  }
  return results;
}

async function webFetch(url, maxChars = 6000) {
  if (!/^https?:\/\//i.test(url)) url = 'https://' + url;
  const res = await fetch(url, { headers: { 'User-Agent': UA }, redirect: 'follow' });
  if (!res.ok) throw new Error(`Fetch failed: HTTP ${res.status}`);
  const ctype = res.headers.get('content-type') || '';
  let text;
  if (ctype.includes('text/html')) {
    const html = await res.text();
    const titleM = html.match(/<title[^>]*>([\s\S]*?)<\/title>/i);
    const title = titleM ? stripTags(titleM[1]) : '';
    // Prefer the <body> if present.
    const bodyM = html.match(/<body[\s\S]*?>([\s\S]*)<\/body>/i);
    text = (title ? `# ${title}\n\n` : '') + stripTags(bodyM ? bodyM[1] : html);
  } else if (ctype.includes('application/json')) {
    text = await res.text();
  } else {
    text = await res.text();
  }
  const truncated = text.length > maxChars;
  return { url, content: text.slice(0, maxChars), truncated };
}

module.exports = { webSearch, webFetch };
