// MCP (Model Context Protocol) integration.
// Connects to configured stdio MCP servers, lists their tools, and exposes them
// to the agent loop. Tool names are namespaced as mcp__<server>__<tool> so they
// don't collide with built-in tools.
const { Client } = require('@modelcontextprotocol/sdk/client/index.js');
const { StdioClientTransport } = require('@modelcontextprotocol/sdk/client/stdio.js');

const SEP = '__';
const PREFIX = 'mcp';

class McpManager {
  constructor() {
    this.servers = new Map(); // name -> { client, transport, tools: [], status, error }
  }

  status() {
    return [...this.servers.entries()].map(([name, s]) => ({
      name, status: s.status, error: s.error || null, toolCount: s.tools.length,
      tools: s.tools.map((t) => t.name),
    }));
  }

  async connect({ name, command, args, env }) {
    await this.disconnect(name);
    const entry = { client: null, transport: null, tools: [], status: 'connecting', error: null };
    this.servers.set(name, entry);
    try {
      const transport = new StdioClientTransport({
        command,
        args: args || [],
        env: { ...process.env, ...(env || {}) },
      });
      const client = new Client({ name: 'dog-llm', version: '0.5.0' }, { capabilities: {} });
      await client.connect(transport);
      const { tools } = await client.listTools();
      entry.client = client;
      entry.transport = transport;
      entry.tools = tools || [];
      entry.status = 'connected';
    } catch (err) {
      entry.status = 'error';
      entry.error = String(err.message || err);
    }
    return this.status().find((s) => s.name === name);
  }

  async disconnect(name) {
    const s = this.servers.get(name);
    if (s && s.client) { try { await s.client.close(); } catch {} }
    this.servers.delete(name);
  }

  async connectAll(configs) {
    for (const cfg of configs || []) {
      if (cfg && cfg.name && cfg.command) await this.connect(cfg);
    }
    return this.status();
  }

  // Tool definitions in Ollama/OpenAI shape, namespaced.
  toolDefs() {
    const defs = [];
    for (const [name, s] of this.servers) {
      if (s.status !== 'connected') continue;
      for (const t of s.tools) {
        defs.push({
          type: 'function',
          function: {
            name: `${PREFIX}${SEP}${name}${SEP}${t.name}`,
            description: (t.description || `Tool ${t.name} from ${name}`).slice(0, 1000),
            parameters: t.inputSchema || { type: 'object', properties: {} },
          },
        });
      }
    }
    return defs;
  }

  isMcpTool(toolName) {
    return typeof toolName === 'string' && toolName.startsWith(PREFIX + SEP);
  }

  async callTool(toolName, args) {
    const rest = toolName.slice((PREFIX + SEP).length);
    const idx = rest.indexOf(SEP);
    const server = rest.slice(0, idx);
    const tool = rest.slice(idx + SEP.length);
    const s = this.servers.get(server);
    if (!s || s.status !== 'connected') throw new Error(`MCP server '${server}' not connected`);
    const res = await s.client.callTool({ name: tool, arguments: args || {} });
    // Flatten text content for the model.
    const text = (res.content || [])
      .map((c) => (c.type === 'text' ? c.text : JSON.stringify(c)))
      .join('\n');
    return { content: text, isError: !!res.isError };
  }
}

module.exports = { McpManager };
