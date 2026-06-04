// Deep Research: plan -> search -> read sources -> synthesize a cited report.
// Mirrors the multi-step research flow from Odysseus, built on web.js + Ollama.

function extractJsonArray(text) {
  if (!text) return null;
  const m = text.match(/\[[\s\S]*\]/);
  if (!m) return null;
  try {
    const arr = JSON.parse(m[0]);
    return Array.isArray(arr) ? arr.filter((x) => typeof x === 'string' && x.trim()) : null;
  } catch { return null; }
}

// deps: { chat, web, send }
//   chat: async ({model, messages}) => assistantMessage
//   web:  { webSearch, webFetch }
//   send: (event, payload) => void
async function runResearch({ query, model, chat, web, send, maxQueries = 4, maxSources = 5 }) {
  send('research:step', { kind: 'plan', text: 'Planning research questions…' });

  // 1) Plan a handful of focused search queries.
  let queries = [];
  try {
    const plan = await chat({
      model,
      messages: [
        { role: 'system', content: `You are a research planner. Given a topic, output ONLY a JSON array of ${maxQueries} concise, diverse web-search queries that together cover the topic. No prose, just the array.` },
        { role: 'user', content: query },
      ],
    });
    queries = extractJsonArray(plan.content) || [];
  } catch { /* fall through */ }
  if (!queries.length) queries = [query];
  queries = queries.slice(0, maxQueries);
  send('research:step', { kind: 'queries', queries });

  // 2) Search each query.
  const found = []; // {title, url, snippet}
  const seenUrls = new Set();
  for (const q of queries) {
    send('research:step', { kind: 'search', query: q });
    try {
      const results = await web.webSearch(q, 4);
      send('research:step', { kind: 'search_results', query: q, count: results.length });
      for (const r of results) {
        if (!seenUrls.has(r.url)) { seenUrls.add(r.url); found.push(r); }
      }
    } catch (e) {
      send('research:step', { kind: 'search_error', query: q, error: String(e.message || e) });
    }
  }

  // 3) Read the most promising unique sources.
  const sources = [];
  for (const r of found.slice(0, maxSources)) {
    send('research:step', { kind: 'read', url: r.url, title: r.title });
    try {
      const page = await web.webFetch(r.url, 4000);
      sources.push({ title: r.title, url: r.url, content: page.content });
    } catch (e) {
      send('research:step', { kind: 'read_error', url: r.url, error: String(e.message || e) });
    }
  }

  if (!sources.length) {
    send('research:error', { error: 'No sources could be retrieved. Check your internet connection.' });
    return;
  }

  // 4) Synthesize a cited report.
  send('research:step', { kind: 'synthesize', count: sources.length });
  const sourceBlock = sources
    .map((s, i) => `[${i + 1}] ${s.title}\nURL: ${s.url}\n${s.content}`)
    .join('\n\n---\n\n');

  const report = await chat({
    model,
    messages: [
      { role: 'system', content: 'You are a meticulous research analyst. Write a well-structured Markdown report that synthesizes the provided sources. Use headings, bullet points, and inline citations like [1], [2] that refer to the numbered sources. End with a "## Sources" section listing each source as a numbered markdown link. Do not invent facts beyond the sources.' },
      { role: 'user', content: `Research topic: ${query}\n\nSources:\n\n${sourceBlock}` },
    ],
  });

  send('research:final', {
    report: report.content || '(no report generated)',
    sources: sources.map((s, i) => ({ n: i + 1, title: s.title, url: s.url })),
  });
}

module.exports = { runResearch };
