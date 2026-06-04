// Agentic tool-use loop on top of Ollama's native function calling.
// Each turn is run non-streamed so tool calls can be parsed reliably; the loop
// continues feeding tool results back until the model produces a final answer.

const { TOOL_DEFS } = require('./tools');

// Some models don't emit native tool_calls — they print a JSON object like
// {"name":"web_search","arguments":{...}} in the message content instead.
// Detect and normalize that into the same shape as a native tool call.
function parseInlineToolCalls(content, toolNames) {
  if (!content) return null;
  const calls = [];
  // Find candidate JSON objects containing a "name" field.
  const re = /\{[\s\S]*?"name"\s*:\s*"([^"]+)"[\s\S]*?\}/g;
  let m;
  while ((m = re.exec(content))) {
    if (!toolNames.has(m[1])) continue;
    // Try to JSON.parse progressively larger slices starting at the match.
    for (let end = re.lastIndex; end <= content.length; end++) {
      try {
        const obj = JSON.parse(content.slice(m.index, end));
        if (obj && obj.name && toolNames.has(obj.name)) {
          calls.push({ function: { name: obj.name, arguments: obj.arguments || obj.parameters || {} } });
          re.lastIndex = end;
          break;
        }
      } catch { /* keep growing */ }
    }
  }
  return calls.length ? calls : null;
}

const AGENT_SYSTEM = `You are an autonomous assistant with access to tools (web search, web fetch, memory, datetime, calculator, model recommendations).
Think step by step. When a question needs current information or facts you are unsure about, use web_search and then web_fetch to read sources.
When the user asks which local LLMs they can run, what to download, or for a model recommendation, call recommend_models and present the results ranked from most to least compatible, noting the best pick for their hardware.
Save durable user facts/preferences with memory_save, and recall them with memory_search.
Only call tools that help; when you have enough information, give a clear, well-structured final answer that cites any URLs you used.`;

// chat: async ({model, messages, tools}) => assistantMessage (the full /api/chat message object)
// execute: async (toolName, args) => result object
// send: (event, payload) => void   forwards progress to the renderer
async function runAgent({ model, messages, chat, execute, send, maxSteps = 8, systemPrompt, tools }) {
  const toolDefs = tools && tools.length ? tools : TOOL_DEFS;
  const toolNames = new Set(toolDefs.map((t) => t.function.name));
  const convo = [
    { role: 'system', content: (systemPrompt ? systemPrompt + '\n\n' : '') + AGENT_SYSTEM },
    ...messages,
  ];

  for (let step = 0; step < maxSteps; step++) {
    const assistant = await chat({ model, messages: convo, tools: toolDefs });
    convo.push(assistant);

    // Native tool calls, or a JSON tool call embedded in content as a fallback.
    let calls = assistant.tool_calls || [];
    if (!calls.length) {
      const inline = parseInlineToolCalls(assistant.content, toolNames);
      if (inline) calls = inline;
    }
    if (!calls.length) {
      send('agent:final', { content: assistant.content || '' });
      return assistant.content || '';
    }

    for (const call of calls) {
      const name = call.function?.name;
      let args = call.function?.arguments;
      if (typeof args === 'string') { try { args = JSON.parse(args); } catch { args = {}; } }

      send('agent:step', { kind: 'tool_call', name, args });
      let result;
      try {
        result = await execute(name, args);
      } catch (err) {
        result = { error: String(err.message || err) };
      }
      send('agent:step', { kind: 'observation', name, result });

      convo.push({ role: 'tool', tool_name: name, content: JSON.stringify(result).slice(0, 8000) });
    }
  }

  // Ran out of steps — ask for a best-effort final answer without more tools.
  const wrap = await chat({ model, messages: [...convo, { role: 'user', content: 'Stop using tools and give your best final answer now based on what you have.' }] });
  send('agent:final', { content: wrap.content || '(no answer)' });
  return wrap.content || '';
}

module.exports = { runAgent };
