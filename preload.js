// Safe bridge between the sandboxed renderer and the main process.
// Only the explicitly listed channels are reachable from the UI.
const { contextBridge, ipcRenderer } = require('electron');

contextBridge.exposeInMainWorld('api', {
  // settings & system
  getSettings: () => ipcRenderer.invoke('settings:get'),
  setSettings: (patch) => ipcRenderer.invoke('settings:set', patch),
  systemInfo: () => ipcRenderer.invoke('system:info'),
  recommendModels: () => ipcRenderer.invoke('recommend:models'),

  // ollama
  ollamaPing: () => ipcRenderer.invoke('ollama:ping'),
  ollamaList: () => ipcRenderer.invoke('ollama:list'),
  ollamaShow: (name) => ipcRenderer.invoke('ollama:show', name),
  ollamaDelete: (name) => ipcRenderer.invoke('ollama:delete', name),
  ollamaPull: (name, requestId) => ipcRenderer.invoke('ollama:pull', { name, requestId }),
  onPullProgress: (cb) => {
    const fn = (_e, data) => cb(data);
    ipcRenderer.on('ollama:pull:progress', fn);
    return () => ipcRenderer.removeListener('ollama:pull:progress', fn);
  },

  // chat (streaming)
  ollamaChat: (payload) => ipcRenderer.invoke('ollama:chat', payload),
  ollamaChatStop: (requestId) => ipcRenderer.invoke('ollama:chat:stop', requestId),
  onChatChunk: (cb) => subscribe('ollama:chat:chunk', cb),
  onChatDone: (cb) => subscribe('ollama:chat:done', cb),
  onChatError: (cb) => subscribe('ollama:chat:error', cb),

  // workspaces
  wsList: () => ipcRenderer.invoke('ws:list'),
  wsGet: (id) => ipcRenderer.invoke('ws:get', id),
  wsSave: (w) => ipcRenderer.invoke('ws:save', w),
  wsDelete: (id) => ipcRenderer.invoke('ws:delete', id),

  // conversations
  convList: (workspaceId) => ipcRenderer.invoke('conv:list', workspaceId),
  convGet: (id) => ipcRenderer.invoke('conv:get', id),
  convSave: (c) => ipcRenderer.invoke('conv:save', c),
  convDelete: (id) => ipcRenderer.invoke('conv:delete', id),

  // notes / documents
  noteList: () => ipcRenderer.invoke('note:list'),
  noteGet: (id) => ipcRenderer.invoke('note:get', id),
  noteSave: (n) => ipcRenderer.invoke('note:save', n),
  noteDelete: (id) => ipcRenderer.invoke('note:delete', id),
  noteExport: (payload) => ipcRenderer.invoke('note:export', payload),

  // memory / RAG
  memList: () => ipcRenderer.invoke('mem:list'),
  memAdd: (text) => ipcRenderer.invoke('mem:add', text),
  memDelete: (id) => ipcRenderer.invoke('mem:delete', id),
  memClear: () => ipcRenderer.invoke('mem:clear'),
  memSearch: (q) => ipcRenderer.invoke('mem:search', q),
  memContext: (q) => ipcRenderer.invoke('mem:context', q),

  // document RAG
  docIndex: (payload) => ipcRenderer.invoke('doc:index', payload),
  docRemove: (docId) => ipcRenderer.invoke('doc:remove', docId),
  docList: () => ipcRenderer.invoke('doc:list'),
  docClear: () => ipcRenderer.invoke('doc:clear'),
  docSearch: (q) => ipcRenderer.invoke('doc:search', q),

  // web
  webSearch: (q) => ipcRenderer.invoke('web:search', q),
  webFetch: (url) => ipcRenderer.invoke('web:fetch', url),

  // agent mode (streaming progress via events)
  agentRun: (payload) => ipcRenderer.invoke('agent:run', payload),
  onAgentStep: (cb) => subscribe('agent:step', cb),
  onAgentFinal: (cb) => subscribe('agent:final', cb),
  onAgentError: (cb) => subscribe('agent:error', cb),

  // deep research (streaming progress via events)
  researchRun: (payload) => ipcRenderer.invoke('research:run', payload),
  onResearchStep: (cb) => subscribe('research:step', cb),
  onResearchFinal: (cb) => subscribe('research:final', cb),
  onResearchError: (cb) => subscribe('research:error', cb),

  // email
  mailTest: () => ipcRenderer.invoke('mail:test'),
  mailList: (n) => ipcRenderer.invoke('mail:list', n),
  mailGet: (uid) => ipcRenderer.invoke('mail:get', uid),
  mailSend: (msg) => ipcRenderer.invoke('mail:send', msg),

  // calendar
  calList: () => ipcRenderer.invoke('cal:list'),
  calSave: (ev) => ipcRenderer.invoke('cal:save', ev),
  calDelete: (id) => ipcRenderer.invoke('cal:delete', id),
  caldavTest: () => ipcRenderer.invoke('caldav:test'),
  caldavSync: () => ipcRenderer.invoke('caldav:sync'),

  // quick notes (plain)
  qnoteList: () => ipcRenderer.invoke('qnote:list'),
  qnoteGet: (id) => ipcRenderer.invoke('qnote:get', id),
  qnoteSave: (n) => ipcRenderer.invoke('qnote:save', n),
  qnoteDelete: (id) => ipcRenderer.invoke('qnote:delete', id),

  // todos
  todoList: () => ipcRenderer.invoke('todo:list'),
  todoSave: (t) => ipcRenderer.invoke('todo:save', t),
  todoDelete: (id) => ipcRenderer.invoke('todo:delete', id),

  // MCP
  mcpStatus: () => ipcRenderer.invoke('mcp:status'),
  mcpReconnect: () => ipcRenderer.invoke('mcp:reconnect'),
  mcpDisconnect: (name) => ipcRenderer.invoke('mcp:disconnect', name),

  // vision + one-shot llm
  visionDescribe: (payload) => ipcRenderer.invoke('vision:describe', payload),
  llmOnce: (payload) => ipcRenderer.invoke('llm:once', payload),

  // auto-update
  updateState: () => ipcRenderer.invoke('update:state'),
  updateCheck: () => ipcRenderer.invoke('update:check'),
  updateInstall: () => ipcRenderer.invoke('update:install'),
  onUpdateStatus: (cb) => subscribe('update:status', cb),
});

function subscribe(channel, cb) {
  const fn = (_e, data) => cb(data);
  ipcRenderer.on(channel, fn);
  return () => ipcRenderer.removeListener(channel, fn);
}
