// Electron main process for Odysseus — a self-hosted, local-first AI workspace.
// Talks to a local Ollama server, persists everything to disk, and exposes a
// small, safe IPC surface to the renderer via preload.js.
const { app, BrowserWindow, ipcMain, dialog, shell } = require('electron');
const { autoUpdater } = require('electron-updater');
const path = require('path');
const os = require('os');
const { Store } = require('./store');
const { MemoryStore, DocStore } = require('./rag');
const web = require('./web');
const { makeExecutor } = require('./tools');
const { runAgent } = require('./agent');
const { runResearch } = require('./research');
const mail = require('./mail');
const { TOOL_DEFS } = require('./tools');
const { McpManager } = require('./mcp');
const caldav = require('./caldav');
const { getHardware, rankModels } = require('./recommend');

let store;
let memory;       // MemoryStore (RAG)
let docs;         // DocStore (document RAG)
let execTool;     // agent tool executor
let mcpMgr;       // MCP server manager
let mainWindow;

const isDev = process.argv.includes('--dev');

function createWindow() {
  mainWindow = new BrowserWindow({
    width: 1280,
    height: 820,
    minWidth: 900,
    minHeight: 600,
    backgroundColor: '#16161e',
    titleBarStyle: 'default',
    webPreferences: {
      preload: path.join(__dirname, 'preload.js'),
      contextIsolation: true,
      nodeIntegration: false,
      sandbox: false,
    },
  });

  mainWindow.removeMenu();
  mainWindow.loadFile(path.join(__dirname, 'renderer', 'index.html'));
  if (isDev) mainWindow.webContents.openDevTools({ mode: 'detach' });

  // Open external links in the system browser, not inside the app.
  mainWindow.webContents.setWindowOpenHandler(({ url }) => {
    shell.openExternal(url);
    return { action: 'deny' };
  });
}

app.whenReady().then(() => {
  const dataDir = path.join(app.getPath('userData'), 'data');
  store = new Store(dataDir);
  memory = new MemoryStore(path.join(dataDir, 'memory.json'), embedText);
  docs = new DocStore(path.join(dataDir, 'docs.json'), embedText);
  execTool = makeExecutor({
    web,
    memory,
    docs,
    recommend: async () => {
      const hw = await getHardware();
      return { hardware: hw, ...rankModels(hw) };
    },
  });
  mcpMgr = new McpManager();
  // Connect any configured MCP servers in the background (non-blocking).
  mcpMgr.connectAll(store.getSettings().mcpServers || []).catch(() => {});
  registerIpc();
  createWindow();
  setupAutoUpdate();

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow();
  });
});

// ---------------------------------------------------------------------------
// Auto-update (electron-updater + GitHub releases)
// ---------------------------------------------------------------------------
// On launch the installed app phones home to the GitHub releases feed. If a
// newer version exists it is downloaded in the background; once ready the user
// is offered a one-click "restart & update". Only meaningful for the packaged
// NSIS install — in dev or the portable build the check simply no-ops.
let updateState = { status: 'idle', info: null, error: null, progress: 0 };

function sendUpdate(payload) {
  updateState = { ...updateState, ...payload };
  if (mainWindow && !mainWindow.isDestroyed()) {
    mainWindow.webContents.send('update:status', updateState);
  }
}

function setupAutoUpdate() {
  autoUpdater.autoDownload = true;
  autoUpdater.autoInstallOnAppQuit = true;

  autoUpdater.on('checking-for-update', () => sendUpdate({ status: 'checking', error: null }));
  autoUpdater.on('update-available', (info) => sendUpdate({ status: 'available', info }));
  autoUpdater.on('update-not-available', (info) => sendUpdate({ status: 'current', info }));
  autoUpdater.on('download-progress', (p) => sendUpdate({ status: 'downloading', progress: Math.round(p.percent || 0) }));
  autoUpdater.on('error', (err) => sendUpdate({ status: 'error', error: String(err?.message || err) }));
  autoUpdater.on('update-downloaded', async (info) => {
    sendUpdate({ status: 'downloaded', info });
    const { response } = await dialog.showMessageBox(mainWindow, {
      type: 'info',
      buttons: ['Restart now', 'Later'],
      defaultId: 0,
      cancelId: 1,
      title: 'Update ready',
      message: `Dog LLM ${info?.version || ''} has been downloaded.`,
      detail: 'Restart the app to finish updating. Your data is untouched.',
    });
    if (response === 0) {
      setImmediate(() => autoUpdater.quitAndInstall());
    }
  });

  // Only run real update checks for a packaged, updatable install.
  if (app.isPackaged) {
    autoUpdater.checkForUpdates().catch((e) => sendUpdate({ status: 'error', error: String(e?.message || e) }));
  } else {
    sendUpdate({ status: 'dev' });
  }
}

app.on('window-all-closed', () => {
  if (process.platform !== 'darwin') app.quit();
});

// ---------------------------------------------------------------------------
// Ollama helpers
// ---------------------------------------------------------------------------
function ollamaBase() {
  return store.getSettings().ollamaUrl.replace(/\/+$/, '');
}

async function ollamaFetch(pathname, opts = {}) {
  const res = await fetch(ollamaBase() + pathname, opts);
  if (!res.ok) {
    const text = await res.text().catch(() => '');
    throw new Error(`Ollama ${res.status}: ${text || res.statusText}`);
  }
  return res;
}

// Streams an NDJSON response body, invoking onLine(parsedObject) for each line.
async function streamNDJSON(res, onLine, shouldAbort) {
  const reader = res.body.getReader();
  const decoder = new TextDecoder();
  let buffer = '';
  while (true) {
    if (shouldAbort && shouldAbort()) {
      try { await reader.cancel(); } catch {}
      break;
    }
    const { done, value } = await reader.read();
    if (done) break;
    buffer += decoder.decode(value, { stream: true });
    let nl;
    while ((nl = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, nl).trim();
      buffer = buffer.slice(nl + 1);
      if (!line) continue;
      try { onLine(JSON.parse(line)); } catch { /* ignore partial/garbage */ }
    }
  }
  const tail = buffer.trim();
  if (tail) { try { onLine(JSON.parse(tail)); } catch {} }
}

// Embed text via Ollama's embedding endpoint (used by the RAG memory store).
async function embedText(text) {
  const model = store.getSettings().embedModel || 'nomic-embed-text';
  const res = await ollamaFetch('/api/embed', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify({ model, input: text }),
  });
  const data = await res.json();
  const vec = data.embeddings?.[0] || data.embedding;
  if (!vec) throw new Error('No embedding returned — is the embed model installed?');
  return vec;
}

// One-shot (non-streaming) chat turn — used by the agent loop.
async function chatOnce({ model, messages, tools }) {
  const body = { model, messages, stream: false };
  if (tools) body.tools = tools;
  const res = await ollamaFetch('/api/chat', {
    method: 'POST',
    headers: { 'Content-Type': 'application/json' },
    body: JSON.stringify(body),
  });
  const data = await res.json();
  return data.message || { role: 'assistant', content: '' };
}

// Track active streaming chat requests so the renderer can cancel them.
const activeChats = new Map(); // requestId -> { aborted: bool }

// ---------------------------------------------------------------------------
// IPC registration
// ---------------------------------------------------------------------------
function registerIpc() {
  // ---- system / settings ----
  ipcMain.handle('settings:get', () => store.getSettings());
  ipcMain.handle('settings:set', (_e, patch) => store.setSettings(patch));

  ipcMain.handle('system:info', async () => {
    const hw = await getHardware();
    return { ...hw, appVersion: app.getVersion(), electron: process.versions.electron };
  });

  // Curated model catalog ranked for this machine (most → least compatible).
  ipcMain.handle('recommend:models', async () => {
    const hw = await getHardware();
    return { hardware: hw, ...rankModels(hw) };
  });

  // ---- Ollama: connectivity & models ----
  ipcMain.handle('ollama:ping', async () => {
    try {
      const res = await ollamaFetch('/api/version');
      const data = await res.json();
      return { ok: true, version: data.version };
    } catch (e) {
      return { ok: false, error: String(e.message || e) };
    }
  });

  ipcMain.handle('ollama:list', async () => {
    const res = await ollamaFetch('/api/tags');
    const data = await res.json();
    return (data.models || []).map((m) => ({
      name: m.name,
      size: m.size,
      family: m.details?.family || '',
      parameterSize: m.details?.parameter_size || '',
      quantization: m.details?.quantization_level || '',
      modifiedAt: m.modified_at,
    }));
  });

  ipcMain.handle('ollama:show', async (_e, name) => {
    const res = await ollamaFetch('/api/show', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    return res.json();
  });

  ipcMain.handle('ollama:delete', async (_e, name) => {
    await ollamaFetch('/api/delete', {
      method: 'DELETE',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({ name }),
    });
    return { ok: true };
  });

  // ---- Ollama: pull a model (streams progress to renderer) ----
  ipcMain.handle('ollama:pull', async (e, { name, requestId }) => {
    const send = (payload) => e.sender.send('ollama:pull:progress', { requestId, ...payload });
    try {
      const res = await ollamaFetch('/api/pull', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ name, stream: true }),
      });
      await streamNDJSON(res, (obj) => send(obj));
      send({ done: true });
      return { ok: true };
    } catch (err) {
      send({ error: String(err.message || err), done: true });
      return { ok: false, error: String(err.message || err) };
    }
  });

  // ---- Ollama: streaming chat ----
  ipcMain.handle('ollama:chat', async (e, { requestId, model, messages, options }) => {
    const ctl = { aborted: false };
    activeChats.set(requestId, ctl);
    const send = (event, payload) => e.sender.send(event, { requestId, ...payload });
    try {
      const res = await ollamaFetch('/api/chat', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ model, messages, stream: true, options: options || {} }),
      });
      await streamNDJSON(
        res,
        (obj) => {
          if (obj.message?.content) send('ollama:chat:chunk', { content: obj.message.content });
          if (obj.done) {
            send('ollama:chat:done', {
              totalDuration: obj.total_duration,
              evalCount: obj.eval_count,
              promptEvalCount: obj.prompt_eval_count,
            });
          }
        },
        () => ctl.aborted
      );
      if (ctl.aborted) send('ollama:chat:done', { aborted: true });
      return { ok: true };
    } catch (err) {
      send('ollama:chat:error', { error: String(err.message || err) });
      return { ok: false, error: String(err.message || err) };
    } finally {
      activeChats.delete(requestId);
    }
  });

  ipcMain.handle('ollama:chat:stop', (_e, requestId) => {
    const ctl = activeChats.get(requestId);
    if (ctl) ctl.aborted = true;
    return { ok: true };
  });

  // ---- workspaces ----
  ipcMain.handle('ws:list', () => store.listWorkspaces());
  ipcMain.handle('ws:get', (_e, id) => store.getWorkspace(id));
  ipcMain.handle('ws:save', (_e, w) => store.saveWorkspace(w));
  ipcMain.handle('ws:delete', (_e, id) => store.deleteWorkspace(id));

  // ---- conversations ----
  ipcMain.handle('conv:list', (_e, workspaceId) => store.listConversations(workspaceId));
  ipcMain.handle('conv:get', (_e, id) => store.getConversation(id));
  ipcMain.handle('conv:save', (_e, c) => store.saveConversation(c));
  ipcMain.handle('conv:delete', (_e, id) => store.deleteConversation(id));

  // ---- notes / documents ----
  ipcMain.handle('note:list', () => store.listNotes());
  ipcMain.handle('note:get', (_e, id) => store.getNote(id));
  ipcMain.handle('note:save', (_e, n) => store.saveNote(n));
  ipcMain.handle('note:delete', (_e, id) => store.deleteNote(id));

  // ---- export a note to disk ----
  ipcMain.handle('note:export', async (_e, { title, body, ext }) => {
    const { canceled, filePath } = await dialog.showSaveDialog(mainWindow, {
      defaultPath: `${(title || 'document').replace(/[^\w\- ]+/g, '')}.${ext || 'md'}`,
      filters: [
        { name: 'Markdown', extensions: ['md'] },
        { name: 'Text', extensions: ['txt'] },
        { name: 'HTML', extensions: ['html'] },
      ],
    });
    if (canceled || !filePath) return { ok: false };
    require('fs').writeFileSync(filePath, body, 'utf-8');
    return { ok: true, filePath };
  });

  // ---- memory / RAG ----
  ipcMain.handle('mem:list', () => memory.list());
  ipcMain.handle('mem:add', (_e, text) => memory.add(text, 'manual'));
  ipcMain.handle('mem:delete', (_e, id) => memory.delete(id));
  ipcMain.handle('mem:clear', () => memory.clear());
  ipcMain.handle('mem:search', async (_e, query) => {
    try { return await memory.search(query, 8, 0.1); }
    catch (e) { return { error: String(e.message || e) }; }
  });

  // ---- web (exposed for a manual "search" affordance if needed) ----
  ipcMain.handle('web:search', (_e, q) => web.webSearch(q));
  ipcMain.handle('web:fetch', (_e, url) => web.webFetch(url));

  // ---- agent mode (tool-using loop, incl. MCP tools) ----
  ipcMain.handle('agent:run', async (e, { requestId, model, messages }) => {
    const send = (event, payload) => e.sender.send(event, { requestId, ...payload });
    const settings = store.getSettings();
    // Merge built-in tools with any connected MCP server tools.
    const mcpTools = mcpMgr.toolDefs();
    const tools = [...TOOL_DEFS, ...mcpTools];
    const execute = async (name, args) =>
      mcpMgr.isMcpTool(name) ? mcpMgr.callTool(name, args) : execTool(name, args);
    try {
      await runAgent({
        model,
        messages,
        chat: chatOnce,
        execute,
        send,
        tools,
        maxSteps: settings.agentMaxSteps || 8,
        systemPrompt: settings.systemPrompt || '',
      });
      return { ok: true };
    } catch (err) {
      send('agent:error', { error: String(err.message || err) });
      return { ok: false, error: String(err.message || err) };
    }
  });

  // ---- MCP server management ----
  ipcMain.handle('mcp:status', () => mcpMgr.status());
  ipcMain.handle('mcp:reconnect', async () => {
    // Disconnect everything, then reconnect from the saved config.
    for (const s of mcpMgr.status()) await mcpMgr.disconnect(s.name);
    return mcpMgr.connectAll(store.getSettings().mcpServers || []);
  });
  ipcMain.handle('mcp:disconnect', async (_e, name) => { await mcpMgr.disconnect(name); return mcpMgr.status(); });

  // ---- document RAG ----
  ipcMain.handle('doc:index', (_e, { docId, title, text }) => docs.indexDoc(docId, title, text));
  ipcMain.handle('doc:remove', (_e, docId) => docs.removeDoc(docId));
  ipcMain.handle('doc:list', () => docs.listDocs());
  ipcMain.handle('doc:clear', () => docs.clear());
  ipcMain.handle('doc:search', async (_e, query) => {
    try { return await docs.search(query, 6, 0.2); }
    catch (e) { return { error: String(e.message || e) }; }
  });

  // ---- RAG: relevant memory + document context for a message (used by chat) ----
  ipcMain.handle('mem:context', async (_e, query) => {
    if (!store.getSettings().useMemory) return '';
    const parts = [];
    try {
      const hits = await memory.search(query, 4, 0.35);
      if (hits.length) parts.push('Relevant things you remember about the user:\n' + hits.map((h) => `- ${h.text}`).join('\n'));
    } catch { /* ignore */ }
    try {
      const dh = await docs.search(query, 4, 0.4);
      if (dh.length) parts.push('Relevant excerpts from the user\'s documents:\n' +
        dh.map((d) => `- [${d.title}] ${d.text.slice(0, 300)}`).join('\n'));
    } catch { /* ignore */ }
    return parts.join('\n\n');
  });

  // ---- deep research ----
  ipcMain.handle('research:run', async (e, { requestId, model, query }) => {
    const send = (event, payload) => e.sender.send(event, { requestId, ...payload });
    try {
      await runResearch({ query, model, chat: chatOnce, web, send });
      return { ok: true };
    } catch (err) {
      send('research:error', { error: String(err.message || err) });
      return { ok: false, error: String(err.message || err) };
    }
  });

  // ---- email (IMAP/SMTP) ----
  const mailCfg = () => {
    const s = store.getSettings();
    return {
      imapHost: s.imapHost, imapPort: s.imapPort, imapSecure: s.imapSecure,
      smtpHost: s.smtpHost, smtpPort: s.smtpPort, smtpSecure: s.smtpSecure,
      emailUser: s.emailUser, emailPass: s.emailPass, emailFrom: s.emailFrom,
    };
  };
  ipcMain.handle('mail:test', async () => {
    try { return await mail.testConnection(mailCfg()); }
    catch (e) { return { ok: false, error: String(e.message || e) }; }
  });
  ipcMain.handle('mail:list', async (_e, n) => mail.listRecent(mailCfg(), n || 20));
  ipcMain.handle('mail:get', async (_e, uid) => mail.getMessage(mailCfg(), uid));
  ipcMain.handle('mail:send', async (_e, msg) => {
    try { return await mail.sendMail(mailCfg(), msg); }
    catch (e) { return { ok: false, error: String(e.message || e) }; }
  });

  // ---- calendar ----
  ipcMain.handle('cal:list', () => store.listEvents());
  ipcMain.handle('cal:save', (_e, ev) => store.saveEvent(ev));
  ipcMain.handle('cal:delete', (_e, id) => store.deleteEvent(id));

  // ---- CalDAV sync ----
  const caldavCfg = () => {
    const s = store.getSettings();
    return { caldavUrl: s.caldavUrl, caldavUser: s.caldavUser, caldavPass: s.caldavPass };
  };
  ipcMain.handle('caldav:test', async () => {
    try { return await caldav.testConnection(caldavCfg()); }
    catch (e) { return { ok: false, error: String(e.message || e) }; }
  });
  ipcMain.handle('caldav:sync', async () => {
    const cfg = caldavCfg();
    try {
      // Pull remote -> local (dedup by caldavUid)
      const remote = await caldav.pull(cfg);
      const local = store.listEvents();
      const haveUid = new Set(local.filter((e) => e.caldavUid).map((e) => e.caldavUid));
      let pulled = 0;
      for (const r of remote) {
        if (r.uid && !haveUid.has(r.uid)) {
          store.saveEvent({ title: r.title, date: r.date, time: r.time, caldavUid: r.uid, source: 'caldav' });
          pulled++;
        }
      }
      // Push local-only events -> remote, then tag them with the server uid.
      let pushed = 0;
      for (const e of local) {
        if (!e.caldavUid) {
          const { uid } = await caldav.push(cfg, e);
          store.saveEvent({ ...e, caldavUid: uid });
          pushed++;
        }
      }
      return { ok: true, pulled, pushed };
    } catch (e) {
      return { ok: false, error: String(e.message || e) };
    }
  });

  // ---- quick notes (plain) ----
  ipcMain.handle('qnote:list', () => store.listQuickNotes());
  ipcMain.handle('qnote:get', (_e, id) => store.getQuickNote(id));
  ipcMain.handle('qnote:save', (_e, n) => store.saveQuickNote(n));
  ipcMain.handle('qnote:delete', (_e, id) => store.deleteQuickNote(id));

  // ---- todos ----
  ipcMain.handle('todo:list', () => store.listTodos());
  ipcMain.handle('todo:save', (_e, t) => store.saveTodo(t));
  ipcMain.handle('todo:delete', (_e, id) => store.deleteTodo(id));

  // ---- vision (describe/analyze an image with a vision model) ----
  ipcMain.handle('vision:describe', async (_e, { model, prompt, imageB64 }) => {
    try {
      const msg = await chatOnce({
        model,
        messages: [{ role: 'user', content: prompt || 'Describe this image in detail.', images: [imageB64] }],
      });
      return { ok: true, content: msg.content || '' };
    } catch (err) {
      return { ok: false, error: String(err.message || err) };
    }
  });

  // ---- one-shot text completion (used by NL calendar parsing, etc.) ----
  ipcMain.handle('llm:once', async (_e, { model, messages }) => {
    try { const m = await chatOnce({ model, messages }); return { ok: true, content: m.content || '' }; }
    catch (err) { return { ok: false, error: String(err.message || err) }; }
  });

  // ---- auto-update ----
  ipcMain.handle('update:state', () => updateState);
  ipcMain.handle('update:check', async () => {
    if (!app.isPackaged) { sendUpdate({ status: 'dev' }); return { ok: false, error: 'Updates only run in the installed app.' }; }
    try { await autoUpdater.checkForUpdates(); return { ok: true }; }
    catch (e) { const error = String(e?.message || e); sendUpdate({ status: 'error', error }); return { ok: false, error }; }
  });
  ipcMain.handle('update:install', () => { autoUpdater.quitAndInstall(); return { ok: true }; });
}
