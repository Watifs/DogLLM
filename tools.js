// Agent tool definitions (Ollama / OpenAI-compatible schema) and their executors.

const TOOL_DEFS = [
  {
    type: 'function',
    function: {
      name: 'web_search',
      description: 'Search the web for up-to-date information. Returns a list of results with titles, URLs, and snippets. Use this when you need current facts, news, or anything you are unsure about.',
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: 'The search query.' } },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'web_fetch',
      description: 'Fetch a web page by URL and return its readable text content. Use after web_search to read a promising result in full.',
      parameters: {
        type: 'object',
        properties: { url: { type: 'string', description: 'The full URL to fetch.' } },
        required: ['url'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'memory_search',
      description: "Search the user's long-term memory for relevant saved facts, preferences, or past notes.",
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: 'What to look for in memory.' } },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'memory_save',
      description: 'Save an important fact, preference, or piece of information to long-term memory so it can be recalled in future conversations.',
      parameters: {
        type: 'object',
        properties: { text: { type: 'string', description: 'The fact to remember (concise, self-contained).' } },
        required: ['text'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'document_search',
      description: "Search the user's own indexed documents and notes for relevant passages. Use this to ground answers in the user's personal files.",
      parameters: {
        type: 'object',
        properties: { query: { type: 'string', description: 'What to look for in the documents.' } },
        required: ['query'],
      },
    },
  },
  {
    type: 'function',
    function: {
      name: 'current_datetime',
      description: 'Get the current local date and time.',
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'recommend_models',
      description: "Recommend local LLMs that fit the user's hardware, ranked from most to least compatible. Use this whenever the user asks which models they can run, what to download, or for a model suggestion. Returns detected CPU/RAM/GPU plus each model with a verdict (runs fast on GPU / runs great / runs OK / tight fit / won't fit), download size, and the exact 'ollama pull' tag.",
      parameters: { type: 'object', properties: {} },
    },
  },
  {
    type: 'function',
    function: {
      name: 'calculate',
      description: 'Evaluate a basic arithmetic expression (supports + - * / % ** parentheses).',
      parameters: {
        type: 'object',
        properties: { expression: { type: 'string', description: 'e.g. "(1234 * 9) / 7"' } },
        required: ['expression'],
      },
    },
  },
];

function safeCalculate(expr) {
  if (!/^[\d\s+\-*/%.()]+$/.test(expr) && !/\*\*/.test(expr)) {
    if (!/^[\d\s+\-*/%.()e]+$/i.test(expr)) throw new Error('Unsupported characters in expression');
  }
  if (!/^[\d\s+\-*/%.()e]+$/i.test(expr.replace(/\*\*/g, '^').replace(/\^/g, '**'))) {
    throw new Error('Only numbers and + - * / % ** ( ) are allowed');
  }
  // eslint-disable-next-line no-new-func
  const val = Function(`"use strict"; return (${expr});`)();
  if (typeof val !== 'number' || !isFinite(val)) throw new Error('Did not evaluate to a finite number');
  return val;
}

// deps: { web, memory, docs }
function makeExecutor(deps) {
  return async function execute(name, args) {
    args = args || {};
    switch (name) {
      case 'document_search': {
        const hits = deps.docs ? await deps.docs.search(args.query, 6, 0.2) : [];
        return { passages: hits.map((h) => ({ title: h.title, text: h.text, score: Number(h.score.toFixed(3)) })) };
      }
      case 'web_search': {
        const results = await deps.web.webSearch(args.query, 6);
        return { results };
      }
      case 'web_fetch':
        return await deps.web.webFetch(args.url);
      case 'memory_search': {
        const hits = await deps.memory.search(args.query, 5, 0.15);
        return { memories: hits.map((h) => ({ text: h.text, score: Number(h.score.toFixed(3)) })) };
      }
      case 'memory_save': {
        const m = await deps.memory.add(args.text, 'agent');
        return { saved: true, id: m.id };
      }
      case 'recommend_models': {
        if (!deps.recommend) return { error: 'Hardware recommendation is unavailable.' };
        const { hardware, recommendations, bestPick } = await deps.recommend();
        return {
          hardware,
          bestPick,
          models: recommendations.map((r) => ({
            name: r.name,
            params_billion: r.params,
            download_gb: r.sizeGB,
            verdict: r.label,
            category: r.category,
            about: r.blurb,
          })),
        };
      }
      case 'current_datetime':
        return { datetime: new Date().toString(), iso: new Date().toISOString() };
      case 'calculate':
        return { result: safeCalculate(String(args.expression)) };
      default:
        return { error: `Unknown tool: ${name}` };
    }
  };
}

module.exports = { TOOL_DEFS, makeExecutor };
