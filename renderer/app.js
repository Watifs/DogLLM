// Odysseus renderer — view router + chat/cookbook/notes/settings logic.
// `api` is exposed as a global by preload.js via contextBridge.

const state = {
  view: 'chat',
  settings: null,
  models: [],
  ollamaOk: false,
  // workspaces (named groups of chats, each pinned to a model — AnythingLLM-style)
  workspaces: [],
  workspace: null,             // active workspace
  // auto-update
  update: null,                // { status, info, error, progress }
  // chat
  conversation: null,          // { id, title, workspaceId, model, messages: [] }
  streaming: false,
  streamReqId: null,
  // notes
  note: null,                  // { id, title, body }
  notePane: 'split',           // 'edit' | 'split' | 'preview'
  // agent
  agentMode: false,
  // deep research
  research: { active: false, reqId: null, steps: [], report: '', sources: [] },
  // calendar
  calRef: new Date(),
  // image editor
  img: null,
  // quick notes
  qnote: null,                 // { id, title, snippet, body }
};

const $ = (sel, root = document) => root.querySelector(sel);
const $$ = (sel, root = document) => [...root.querySelectorAll(sel)];
const main = $('#main');
const sidebarList = $('#sidebar-list');

const uid = () => `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
const escapeAttr = (s) => String(s).replace(/"/g, '&quot;');

function toast(msg, kind = '') {
  const el = $('#toast');
  el.textContent = msg;
  el.className = `toast ${kind}`;
  clearTimeout(toast._t);
  toast._t = setTimeout(() => el.classList.add('hidden'), 3200);
}

// A lightweight modal overlay. `onOk` may return true to keep the modal open
// (e.g. on validation failure); anything else closes it.
function showModal(title, bodyHtml, { okText = 'Save', onOk } = {}) {
  const overlay = document.createElement('div');
  overlay.className = 'modal-overlay';
  overlay.innerHTML = `
    <div class="modal">
      <div class="modal-title">${escapeHtml(title)}</div>
      <div class="modal-body">${bodyHtml}</div>
      <div class="modal-actions">
        <button class="btn ghost" data-act="cancel">Cancel</button>
        <button class="btn" data-act="ok">${escapeHtml(okText)}</button>
      </div>
    </div>`;
  document.body.appendChild(overlay);
  const close = () => overlay.remove();
  overlay.addEventListener('click', (e) => { if (e.target === overlay) close(); });
  $('[data-act="cancel"]', overlay).addEventListener('click', close);
  $('[data-act="ok"]', overlay).addEventListener('click', async () => {
    const keepOpen = onOk ? await onOk(overlay) : false;
    if (!keepOpen) close();
  });
  return overlay;
}

// ---------------------------------------------------------------------------
// Auto-update UI
// ---------------------------------------------------------------------------
function registerUpdateHandler() {
  api.updateState().then((st) => { state.update = st; renderUpdateBanner(); }).catch(() => {});
  api.onUpdateStatus((st) => {
    state.update = st;
    renderUpdateBanner();
    if (state.view === 'settings') {
      const el = $('#update-status');
      if (el) el.textContent = updateStatusLabel(st);
      const restart = $('#restart-update');
      if (restart) restart.style.display = st.status === 'downloaded' ? '' : 'none';
    }
  });
}

function updateStatusLabel(st) {
  if (!st) return '';
  switch (st.status) {
    case 'checking': return 'Checking for updates…';
    case 'available': return `Update ${st.info?.version || ''} found — downloading…`;
    case 'downloading': return `Downloading update… ${st.progress || 0}%`;
    case 'downloaded': return `Update ${st.info?.version || ''} downloaded — restart to apply.`;
    case 'current': return "You're on the latest version.";
    case 'dev': return 'Auto-update runs in the installed app only.';
    case 'error': return `Update check failed: ${st.error || 'unknown error'}`;
    default: return '';
  }
}

function renderUpdateBanner() {
  let el = $('#update-banner');
  const st = state.update;
  const show = st && (st.status === 'downloading' || st.status === 'downloaded');
  if (!show) { if (el) el.remove(); return; }
  if (!el) { el = document.createElement('div'); el.id = 'update-banner'; document.body.appendChild(el); }
  if (st.status === 'downloading') {
    el.className = 'update-banner';
    el.innerHTML = `<span class="spin"></span> Downloading update… ${st.progress || 0}%`;
  } else {
    el.className = 'update-banner ready';
    el.innerHTML = `<span>⬆️ Dog LLM ${escapeHtml(st.info?.version || '')} is ready to install.</span>
      <button class="btn" id="upd-restart">Restart &amp; update</button>`;
    $('#upd-restart', el).addEventListener('click', () => api.updateInstall());
  }
}

// ---------------------------------------------------------------------------
// Bootstrap
// ---------------------------------------------------------------------------
async function init() {
  state.settings = await api.getSettings();
  Themes.apply(state.settings);
  await loadWorkspaces();
  wireNav();
  registerChatStreamHandlers();
  registerAgentHandlers();
  registerResearchHandlers();
  registerUpdateHandler();
  await refreshOllama();
  setView('chat');
  // Re-check Ollama connectivity periodically.
  setInterval(refreshOllama, 15000);
}

// ---------------------------------------------------------------------------
// Workspaces
// ---------------------------------------------------------------------------
async function loadWorkspaces() {
  state.workspaces = await api.wsList();
  let active = state.workspaces.find((w) => w.id === state.settings.activeWorkspaceId);
  if (!active) active = state.workspaces[0];
  state.workspace = active || null;
  if (active && state.settings.activeWorkspaceId !== active.id) {
    state.settings = await api.setSettings({ activeWorkspaceId: active.id });
  }
}

async function setActiveWorkspace(id) {
  state.workspace = state.workspaces.find((w) => w.id === id) || state.workspaces[0] || null;
  state.conversation = null; // start fresh when entering a workspace
  if (state.workspace) state.settings = await api.setSettings({ activeWorkspaceId: state.workspace.id });
  if (state.view === 'chat') renderChat();
}

// The model a new chat in the active workspace should use.
function workspaceModel() {
  const wm = state.workspace?.model;
  if (wm && state.models.some((m) => m.name === wm)) return wm;
  return defaultModel();
}

function openWorkspaceEditor(ws) {
  const isNew = !ws;
  const w = ws || { name: '', model: workspaceModel(), systemPrompt: '' };
  const modelOpts = state.models.length
    ? state.models.map((m) => `<option value="${escapeAttr(m.name)}" ${m.name === w.model ? 'selected' : ''}>${escapeHtml(m.name)}</option>`).join('')
    : `<option value="">No models — pull one in Cookbook</option>`;
  const body = `
    <label class="modal-label">Workspace name</label>
    <input id="ws-name" class="modal-input" placeholder="e.g. Research, Coding, Personal" value="${escapeAttr(w.name || '')}" />
    <label class="modal-label">Model for this workspace</label>
    <select id="ws-model" class="modal-input">${modelOpts}</select>
    <div class="modal-help">New chats in this workspace use this model. You can still switch the model per chat.</div>
    <label class="modal-label">Workspace system prompt (optional)</label>
    <textarea id="ws-sys" class="modal-input" rows="3" placeholder="Sets how the model behaves for chats in this workspace…">${md.escapeHtml(w.systemPrompt || '')}</textarea>
    ${isNew ? '' : `<button class="btn danger" id="ws-delete" style="margin-top:16px">Delete this workspace</button>`}`;
  const overlay = showModal(isNew ? 'New workspace' : 'Workspace settings', body, {
    okText: isNew ? 'Create' : 'Save',
    onOk: async () => {
      const name = $('#ws-name', overlay).value.trim();
      if (!name) { toast('Give the workspace a name.', 'err'); return true; } // keep open
      const saved = await api.wsSave({ ...w, name, model: $('#ws-model', overlay).value, systemPrompt: $('#ws-sys', overlay).value });
      await loadWorkspaces();
      await setActiveWorkspace(saved.id);
      toast(isNew ? 'Workspace created' : 'Workspace saved', 'ok');
    },
  });
  $('#ws-name', overlay)?.focus();
  if (!isNew) {
    $('#ws-delete', overlay).addEventListener('click', async () => {
      if (!confirm(`Delete workspace “${w.name}” and all of its chats? This cannot be undone.`)) return;
      await api.wsDelete(w.id);
      overlay.remove();
      await loadWorkspaces();
      await setActiveWorkspace(state.workspaces[0]?.id);
      toast('Workspace deleted', 'ok');
    });
  }
}

function wireNav() {
  $$('.nav-btn').forEach((b) =>
    b.addEventListener('click', () => setView(b.dataset.view)));
}

async function refreshOllama() {
  const ping = await api.ollamaPing();
  state.ollamaOk = ping.ok;
  const el = $('#ollama-status');
  if (ping.ok) {
    el.className = 'status status-ok';
    $('.label', el).textContent = `Ollama ${ping.version || 'connected'}`;
    try { state.models = await api.ollamaList(); } catch { state.models = []; }
  } else {
    el.className = 'status status-bad';
    $('.label', el).textContent = 'Ollama offline';
    state.models = [];
  }
  // Refresh model dropdown if currently on chat.
  if (state.view === 'chat') populateModelSelect();
}

function setView(view) {
  state.view = view;
  $$('.nav-btn').forEach((b) => b.classList.toggle('active', b.dataset.view === view));
  if (view === 'chat') renderChat();
  else if (view === 'compare') renderCompare();
  else if (view === 'research') renderResearch();
  else if (view === 'cookbook') renderCookbook();
  else if (view === 'qnotes') renderQuickNotes();
  else if (view === 'notes') renderNotes();
  else if (view === 'images') renderImages();
  else if (view === 'email') renderEmail();
  else if (view === 'calendar') renderCalendar();
  else if (view === 'memory') renderMemory();
  else if (view === 'settings') renderSettings();
}

// ===========================================================================
// CHAT
// ===========================================================================
function defaultModel() {
  if (state.settings.defaultModel && state.models.some((m) => m.name === state.settings.defaultModel))
    return state.settings.defaultModel;
  return state.models[0]?.name || '';
}

async function renderChat() {
  main.innerHTML = `
    <div class="topbar">
      <h2>${escapeHtml(state.workspace?.name || 'Chat')}</h2>
      <label class="agent-toggle" title="Agent mode: lets the model use tools (web search, fetch, memory, calculator)">
        <input type="checkbox" id="agent-toggle" ${state.agentMode ? 'checked' : ''} />
        <span class="track"><span class="thumb"></span></span>
        <span class="agent-label">🛠 Agent</span>
      </label>
      <div class="spacer"></div>
      <select class="model-select" id="model-select"></select>
    </div>
    <div class="view-body" id="chat-body"></div>
    <div class="composer-wrap">
      <div class="composer">
        <textarea id="composer" rows="1" placeholder="Message your local model…"></textarea>
        <button class="send-btn" id="send-btn" title="Send">➤</button>
      </div>
      <div class="composer-hint" id="composer-hint">Enter to send · Shift+Enter for newline · all conversations stay on this machine</div>
    </div>`;

  $('#agent-toggle').addEventListener('change', (e) => {
    state.agentMode = e.target.checked;
    $('#composer-hint').textContent = state.agentMode
      ? '🛠 Agent mode — the model can search the web, read pages, and use your memory'
      : 'Enter to send · Shift+Enter for newline · all conversations stay on this machine';
    $('#composer').placeholder = state.agentMode ? 'Give the agent a task…' : 'Message your local model…';
  });

  populateModelSelect();
  $('#model-select').addEventListener('change', (e) => {
    if (state.conversation) state.conversation.model = e.target.value;
  });

  const ta = $('#composer');
  ta.addEventListener('input', () => { ta.style.height = 'auto'; ta.style.height = Math.min(ta.scrollHeight, 200) + 'px'; });
  ta.addEventListener('keydown', (e) => {
    if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); onSend(); }
  });
  $('#send-btn').addEventListener('click', () => (state.streaming ? stopStream() : onSend()));

  await renderConversationList();
  renderMessages();
  ta.focus();
}

function populateModelSelect() {
  const sel = $('#model-select');
  if (!sel) return;
  if (!state.models.length) {
    sel.innerHTML = `<option value="">No models — check Ollama</option>`;
    return;
  }
  const current = state.conversation?.model || workspaceModel();
  sel.innerHTML = state.models
    .map((m) => `<option value="${escapeAttr(m.name)}" ${m.name === current ? 'selected' : ''}>${m.name}</option>`)
    .join('');
}

async function renderConversationList() {
  const ws = state.workspace;
  const convs = await api.convList(ws?.id);
  const wsOptions = state.workspaces
    .map((w) => `<option value="${escapeAttr(w.id)}" ${w.id === ws?.id ? 'selected' : ''}>${escapeHtml(w.name || 'Workspace')}</option>`)
    .join('');
  sidebarList.innerHTML = `
    <div class="ws-bar">
      <select id="ws-select" title="Switch workspace">${wsOptions}</select>
      <button id="ws-new" title="New workspace">＋</button>
      <button id="ws-edit" title="Workspace settings">⚙</button>
    </div>
    <div class="ws-meta">🤖 ${escapeHtml(ws?.model || 'no model set')}</div>
    <div class="list-head"><span>Chats</span><button id="new-conv" title="New chat">＋</button></div>
    ${convs.length ? '' : '<div class="empty-hint">No chats in this workspace yet.<br>Start one →</div>'}
    ${convs.map((c) => `
      <div class="list-item ${state.conversation?.id === c.id ? 'active' : ''}" data-id="${c.id}">
        <span class="title">${escapeHtml(c.title || 'Untitled')}</span>
        <span class="sub">${c.model || ''}</span>
        <button class="del" data-id="${c.id}" title="Delete">🗑</button>
      </div>`).join('')}`;

  $('#ws-select').addEventListener('change', (e) => setActiveWorkspace(e.target.value));
  $('#ws-new').addEventListener('click', () => openWorkspaceEditor(null));
  $('#ws-edit').addEventListener('click', () => state.workspace && openWorkspaceEditor(state.workspace));
  $('#new-conv').addEventListener('click', newConversation);
  $$('.list-item', sidebarList).forEach((el) =>
    el.addEventListener('click', (e) => { if (!e.target.classList.contains('del')) openConversation(el.dataset.id); }));
  $$('.del', sidebarList).forEach((el) =>
    el.addEventListener('click', async (e) => {
      e.stopPropagation();
      await api.convDelete(el.dataset.id);
      if (state.conversation?.id === el.dataset.id) state.conversation = null;
      await renderConversationList();
      renderMessages();
    }));
}

function newConversation() {
  state.conversation = { id: uid(), title: '', workspaceId: state.workspace?.id, model: workspaceModel(), messages: [] };
  populateModelSelect();
  renderConversationList();
  renderMessages();
  $('#composer')?.focus();
}

async function openConversation(id) {
  const c = await api.convGet(id);
  if (!c) return;
  state.conversation = c;
  populateModelSelect();
  await renderConversationList();
  renderMessages();
}

function renderMessages() {
  const body = $('#chat-body');
  if (!body) return;
  const conv = state.conversation;
  if (!conv || !conv.messages.length) {
    body.innerHTML = `
      <div class="chat-empty">
        <div class="big">🐕</div>
        <h3>${state.ollamaOk ? 'Start a conversation' : 'Ollama is offline'}</h3>
        <p>${state.ollamaOk ? 'Pick a model above and ask anything — it runs entirely on your machine.' : 'Start Ollama, then pull a model in the Cookbook tab.'}</p>
        <div class="suggestions">
          ${['Explain quantum entanglement simply', 'Write a Python script to rename files', 'Draft a polite follow-up email', 'Give me 5 dinner ideas with chicken']
            .map((s) => `<button class="suggestion">${s}</button>`).join('')}
        </div>
      </div>`;
    $$('.suggestion', body).forEach((b) =>
      b.addEventListener('click', () => { $('#composer').value = b.textContent; onSend(); }));
    return;
  }

  body.innerHTML = `<div class="chat-scroll">${conv.messages.map(renderMsgRow).join('')}</div>`;
  wireCopyButtons(body);
  body.scrollTop = body.scrollHeight;
}

function renderMsgRow(m, idx) {
  const isUser = m.role === 'user';
  const content = isUser ? `<p>${md.escapeHtml(m.content).replace(/\n/g, '<br>')}</p>` : md.render(m.content);
  const steps = (!isUser && m.steps && m.steps.length) ? renderAgentSteps(m.steps) : '';
  const working = (!isUser && state.streaming && state._streamTarget === m && !m.content)
    ? `<div class="agent-working"><span class="spin"></span> ${m.agent ? 'Agent is working…' : 'Thinking…'}</div>` : '';
  return `
    <div class="msg-row">
      <div class="msg ${m.role}" data-idx="${idx}">
        <div class="avatar">${isUser ? '🧑' : '🐕'}</div>
        <div class="bubble">
          <div class="who">${isUser ? 'You' : (m.agent ? '🛠 Agent · ' : '') + (m.model || 'Assistant')}</div>
          ${steps}
          ${working}
          <div class="content">${content}</div>
        </div>
      </div>
    </div>`;
}

const TOOL_ICONS = { web_search: '🔎', web_fetch: '🌐', memory_search: '🧠', memory_save: '💾', current_datetime: '🕒', calculate: '🧮' };

function renderAgentSteps(steps) {
  // Fold the flat [tool_call, observation, …] stream into call objects.
  const calls = [];
  for (const s of steps) {
    if (s.kind === 'tool_call') {
      calls.push({ name: s.name, args: s.args, result: undefined });
    } else if (s.kind === 'observation') {
      const open = [...calls].reverse().find((c) => c.name === s.name && c.result === undefined);
      if (open) open.result = s.result;
    }
  }
  const rows = calls.map((c) => {
    const argStr = c.args ? Object.values(c.args).map(String).join(', ') : '';
    const pending = c.result === undefined;
    const body = pending ? 'running…' : summarizeResult(c.name, c.result);
    return `<details class="agent-step">
      <summary>${TOOL_ICONS[c.name] || '🔧'} <b>${escapeHtml(c.name)}</b>
        <span class="arg">${escapeHtml(argStr).slice(0, 90)}</span>
        ${pending ? '<span class="spin"></span>' : ''}</summary>
      <pre class="step-body">${escapeHtml(body)}</pre>
    </details>`;
  });
  return `<div class="agent-steps">${rows.join('')}</div>`;
}

function summarizeResult(name, result) {
  if (!result) return '';
  if (result.error) return `error: ${result.error}`;
  if (name === 'web_search' && result.results)
    return result.results.map((r) => `• ${r.title}\n  ${r.url}`).join('\n');
  if (name === 'web_fetch') return `(${(result.content || '').length} chars) ${(result.content || '').slice(0, 400)}…`;
  if (name === 'memory_search') return (result.memories || []).map((m) => `• ${m.text}`).join('\n') || '(no matches)';
  return JSON.stringify(result).slice(0, 600);
}

function wireCopyButtons(root) {
  $$('.copy-btn', root).forEach((btn) =>
    btn.addEventListener('click', () => {
      const code = btn.parentElement.querySelector('code')?.innerText || '';
      navigator.clipboard.writeText(code);
      btn.textContent = 'copied!';
      setTimeout(() => (btn.textContent = 'copy'), 1200);
    }));
}

async function onSend() {
  const ta = $('#composer');
  const text = ta.value.trim();
  if (!text || state.streaming) return;
  if (!state.ollamaOk) return toast('Ollama is offline — start it first.', 'err');
  if (!state.models.length) return toast('No models available. Pull one in Cookbook.', 'err');

  if (!state.conversation) newConversation();
  const conv = state.conversation;
  conv.model = $('#model-select').value || conv.model;

  conv.messages.push({ role: 'user', content: text });
  if (!conv.title) conv.title = text.slice(0, 48);
  ta.value = '';
  ta.style.height = 'auto';

  // Assistant placeholder
  const assistant = { role: 'assistant', content: '', model: conv.model, agent: state.agentMode, steps: [] };
  conv.messages.push(assistant);
  renderMessages();
  markStreamingUI(true);
  state.streamReqId = uid();
  state.streaming = true;
  state._streamTarget = assistant;

  // Plain conversation history (role/content only) for the model.
  const history = conv.messages.slice(0, -1).map((m) => ({ role: m.role, content: m.content }));

  if (state.agentMode) {
    await api.agentRun({ requestId: state.streamReqId, model: conv.model, messages: history });
    return;
  }

  // ---- normal chat (streaming) with optional RAG memory context ----
  const msgs = [];
  // A workspace's own system prompt wins; otherwise fall back to the global one.
  const sysPrompt = state.workspace?.systemPrompt || state.settings.systemPrompt;
  if (sysPrompt) msgs.push({ role: 'system', content: sysPrompt });
  const memCtx = await api.memContext(text);
  if (memCtx) msgs.push({ role: 'system', content: memCtx });
  msgs.push(...history);

  await api.ollamaChat({ requestId: state.streamReqId, model: conv.model, messages: msgs });
}

function registerChatStreamHandlers() {
  api.onChatChunk(({ requestId, content }) => {
    if (requestId !== state.streamReqId || !state._streamTarget) return;
    state._streamTarget.content += content;
    updateStreamingBubble();
  });
  api.onChatDone(async ({ requestId }) => {
    if (requestId !== state.streamReqId) return;
    finishStream();
    await persistConversation();
  });
  api.onChatError(({ requestId, error }) => {
    if (requestId !== state.streamReqId) return;
    if (state._streamTarget && !state._streamTarget.content)
      state._streamTarget.content = `⚠️ Error: ${error}`;
    toast(error, 'err');
    finishStream();
    persistConversation();
  });
}

function registerAgentHandlers() {
  api.onAgentStep(({ requestId, kind, name, args, result }) => {
    if (requestId !== state.streamReqId || !state._streamTarget) return;
    state._streamTarget.steps.push({ kind, name, args, result });
    renderMessages();
  });
  api.onAgentFinal(async ({ requestId, content }) => {
    if (requestId !== state.streamReqId || !state._streamTarget) return;
    state._streamTarget.content = content || '';
    finishStream();
    await persistConversation();
  });
  api.onAgentError(({ requestId, error }) => {
    if (requestId !== state.streamReqId || !state._streamTarget) return;
    if (!state._streamTarget.content) state._streamTarget.content = `⚠️ Agent error: ${error}`;
    toast(error, 'err');
    finishStream();
    persistConversation();
  });
}

function updateStreamingBubble() {
  const rows = $$('#chat-body .msg.assistant');
  const last = rows[rows.length - 1];
  if (!last) return;
  const contentEl = $('.content', last);
  contentEl.innerHTML = md.render(state._streamTarget.content);
  contentEl.classList.add('cursor-blink');
  wireCopyButtons(last);
  const body = $('#chat-body');
  body.scrollTop = body.scrollHeight;
}

function finishStream() {
  state.streaming = false;
  markStreamingUI(false);
  $$('#chat-body .content').forEach((el) => el.classList.remove('cursor-blink'));
  renderMessages();
}

function markStreamingUI(on) {
  const btn = $('#send-btn');
  if (!btn) return;
  btn.classList.toggle('stop', on);
  btn.textContent = on ? '■' : '➤';
  btn.title = on ? 'Stop' : 'Send';
}

async function stopStream() {
  if (state.streamReqId) await api.ollamaChatStop(state.streamReqId);
  finishStream();
  await persistConversation();
}

async function persistConversation() {
  if (!state.conversation) return;
  // Drop empty trailing assistant messages before saving (keep agent steps).
  const conv = state.conversation;
  conv.messages = conv.messages.filter((m) => (m.content && m.content.length) || (m.steps && m.steps.length));
  const saved = await api.convSave(conv);
  state.conversation.id = saved.id;
  renderConversationList();
}

// ===========================================================================
// COOKBOOK (model management)
// ===========================================================================
const SUGGESTED_MODELS = ['llama3.2', 'llama3.1', 'qwen2.5', 'phi3.5', 'gemma2', 'mistral', 'deepseek-r1', 'nomic-embed-text'];

async function renderCookbook() {
  sidebarList.innerHTML = `<div class="empty-hint">Manage and download local models here. Models are served by Ollama.</div>`;
  const rec = await api.recommendModels();
  const sys = rec.hardware;
  const gpuLine = sys.gpu
    ? `${escapeHtml(sys.gpu)}${sys.vramGB ? ` · ${sys.vramGB} GB${sys.unifiedMemory ? ' shared' : ' VRAM'}` : ''}`
    : 'None detected (CPU only)';
  main.innerHTML = `
    <div class="topbar"><h2>Cookbook</h2><div class="spacer"></div>
      <button class="btn ghost" id="refresh-models">↻ Refresh</button></div>
    <div class="view-body"><div class="cookbook">

      <div class="panel">
        <h3>Your hardware</h3>
        <div class="desc">Models are picked to fit your machine. Larger models need more RAM/VRAM.</div>
        <div class="hw-grid">
          <div class="hw-card"><div class="k">CPU</div><div class="v" style="font-size:13px">${escapeHtml(sys.cpu)}</div></div>
          <div class="hw-card"><div class="k">Cores</div><div class="v">${sys.cores}</div></div>
          <div class="hw-card"><div class="k">System RAM</div><div class="v">${sys.totalRamGB} GB</div></div>
          <div class="hw-card"><div class="k">GPU</div><div class="v" style="font-size:13px">${gpuLine}</div></div>
        </div>
      </div>

      <div class="panel">
        <h3>Recommended for your machine</h3>
        <div class="desc">Ranked from most to least compatible. <span class="rec-best-key">★</span> = best pick for your hardware. Click Pull to download.</div>
        <div class="rec-list" id="rec-list">${renderRecommendations(rec)}</div>
      </div>

      <div class="panel">
        <h3>Download a model</h3>
        <div class="desc">Enter any Ollama model tag (e.g. <code>llama3.2:3b</code>) and pull it. One click, served locally.</div>
        <div class="pull-row">
          <input id="pull-input" placeholder="model name, e.g. llama3.2" />
          <button class="btn" id="pull-btn">Pull</button>
        </div>
        <div class="suggest-chips">${SUGGESTED_MODELS.map((m) => `<button class="chip">${m}</button>`).join('')}</div>
        <div class="pull-progress" id="pull-progress">
          <div class="progress-bar"><div id="pull-bar"></div></div>
          <div class="progress-label" id="pull-label"></div>
        </div>
      </div>

      <div class="panel">
        <h3>Installed models</h3>
        <div class="desc" id="model-count"></div>
        <div class="model-list" id="installed"></div>
      </div>

    </div></div>`;

  $('#refresh-models').addEventListener('click', async () => { await refreshOllama(); renderInstalled(); });
  $('#pull-btn').addEventListener('click', doPull);
  $('#pull-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') doPull(); });
  $$('.chip').forEach((c) => c.addEventListener('click', () => { $('#pull-input').value = c.textContent; doPull(); }));
  $$('[data-rec-pull]').forEach((b) => b.addEventListener('click', () => {
    $('#pull-input').value = b.dataset.recPull;
    doPull();
    $('#pull-input').scrollIntoView({ behavior: 'smooth', block: 'center' });
  }));

  await refreshOllama();
  renderInstalled();
}

// Build the ranked recommendation cards (most → least compatible).
function renderRecommendations(rec) {
  const list = (rec && rec.recommendations) || [];
  if (!list.length) return `<div class="empty-hint">Could not detect hardware.</div>`;
  return list.map((m) => {
    const best = m.name === rec.bestPick;
    return `
      <div class="rec-card v-${m.verdict}${best ? ' best' : ''}">
        <div class="rec-info">
          <div class="rec-name">${best ? '<span class="rec-star" title="Best pick for your machine">★</span>' : ''}${escapeHtml(m.name)}
            <span class="rec-cat">${escapeHtml(m.category)}</span></div>
          <div class="rec-blurb">${escapeHtml(m.blurb)}</div>
        </div>
        <div class="rec-right">
          <span class="rec-verdict v-${m.verdict}">${escapeHtml(m.label)}</span>
          <span class="rec-size">${m.sizeGB} GB download</span>
          <button class="btn sm" data-rec-pull="${escapeAttr(m.name)}">Pull</button>
        </div>
      </div>`;
  }).join('');
}

function fmtSize(bytes) {
  if (!bytes) return '';
  const gb = bytes / 1024 ** 3;
  return gb >= 1 ? `${gb.toFixed(1)} GB` : `${(bytes / 1024 ** 2).toFixed(0)} MB`;
}

function renderInstalled() {
  const wrap = $('#installed');
  if (!wrap) return;
  if (!state.ollamaOk) {
    wrap.innerHTML = `<div class="empty-hint">Ollama is offline. Start it and click Refresh.</div>`;
    $('#model-count').textContent = '';
    return;
  }
  $('#model-count').textContent = `${state.models.length} model${state.models.length === 1 ? '' : 's'} installed`;
  if (!state.models.length) { wrap.innerHTML = `<div class="empty-hint">No models yet — pull one above.</div>`; return; }
  wrap.innerHTML = state.models.map((m) => `
    <div class="model-card">
      <div class="mi">
        <div class="mname">${escapeHtml(m.name)}</div>
        <div class="mmeta">${[m.parameterSize, m.quantization, fmtSize(m.size)].filter(Boolean).join(' · ')}</div>
      </div>
      ${m.family ? `<span class="badge">${escapeHtml(m.family)}</span>` : ''}
      <button class="btn danger" data-del="${escapeAttr(m.name)}">Delete</button>
    </div>`).join('');
  $$('[data-del]', wrap).forEach((b) =>
    b.addEventListener('click', async () => {
      if (!confirm(`Delete ${b.dataset.del}? This removes the model from disk.`)) return;
      try { await api.ollamaDelete(b.dataset.del); toast('Model deleted', 'ok'); await refreshOllama(); renderInstalled(); }
      catch (e) { toast(String(e.message || e), 'err'); }
    }));
}

let pullUnsub = null;
async function doPull() {
  const name = $('#pull-input').value.trim();
  if (!name) return;
  if (!state.ollamaOk) return toast('Ollama is offline.', 'err');
  const reqId = uid();
  const prog = $('#pull-progress');
  const bar = $('#pull-bar');
  const label = $('#pull-label');
  prog.classList.add('active');
  label.textContent = 'Starting…';
  $('#pull-btn').disabled = true;

  if (pullUnsub) pullUnsub();
  pullUnsub = api.onPullProgress((p) => {
    if (p.requestId !== reqId) return;
    if (p.error) { label.textContent = `Error: ${p.error}`; toast(p.error, 'err'); }
    else if (p.total && p.completed) {
      const pct = Math.round((p.completed / p.total) * 100);
      bar.style.width = pct + '%';
      label.textContent = `${p.status || 'downloading'} — ${pct}% (${fmtSize(p.completed)} / ${fmtSize(p.total)})`;
    } else if (p.status) {
      label.textContent = p.status;
    }
    if (p.done && !p.error) {
      bar.style.width = '100%';
      label.textContent = '✓ Done';
    }
  });

  try {
    const res = await api.ollamaPull(name, reqId);
    if (res.ok) { toast(`Pulled ${name}`, 'ok'); $('#pull-input').value = ''; await refreshOllama(); renderInstalled(); }
  } catch (e) {
    toast(String(e.message || e), 'err');
  } finally {
    $('#pull-btn').disabled = false;
    setTimeout(() => prog.classList.remove('active'), 1500);
  }
}

// ===========================================================================
// NOTES / DOCUMENTS
// ===========================================================================
async function renderNotes() {
  await renderNoteList();
  if (!state.note) {
    main.innerHTML = `
      <div class="topbar"><h2>Documents</h2></div>
      <div class="view-body"><div class="center-pad">
        <p>Select a document on the left, or create a new one.</p>
        <button class="btn" id="new-note-empty">＋ New document</button>
      </div></div>`;
    $('#new-note-empty').addEventListener('click', newNote);
    return;
  }
  renderNoteEditor();
}

async function renderNoteList() {
  const notes = await api.noteList();
  sidebarList.innerHTML = `
    <div class="list-head"><span>Documents</span><button id="new-note" title="New document">＋</button></div>
    ${notes.length ? '' : '<div class="empty-hint">No documents yet.</div>'}
    ${notes.map((n) => `
      <div class="list-item ${state.note?.id === n.id ? 'active' : ''}" data-id="${n.id}">
        <span class="title">${escapeHtml(n.title || 'Untitled')}</span>
        <span class="sub">${new Date(n.updatedAt).toLocaleDateString()}</span>
        <button class="del" data-id="${n.id}" title="Delete">🗑</button>
      </div>`).join('')}`;
  $('#new-note').addEventListener('click', newNote);
  $$('.list-item', sidebarList).forEach((el) =>
    el.addEventListener('click', (e) => { if (!e.target.classList.contains('del')) openNote(el.dataset.id); }));
  $$('.del', sidebarList).forEach((el) =>
    el.addEventListener('click', async (e) => {
      e.stopPropagation();
      await api.noteDelete(el.dataset.id);
      if (state.note?.id === el.dataset.id) state.note = null;
      renderNotes();
    }));
}

function newNote() {
  state.note = { id: uid(), title: '', body: '' };
  renderNotes();
}

async function openNote(id) {
  state.note = await api.noteGet(id);
  renderNotes();
}

function renderNoteEditor() {
  const n = state.note;
  main.innerHTML = `
    <div class="note-editor">
      <div class="note-toolbar">
        <input class="note-title" id="note-title" placeholder="Untitled document" value="${escapeAttr(n.title)}" />
        <div class="seg" id="note-pane">
          <button data-pane="edit" class="${state.notePane === 'edit' ? 'active' : ''}">Edit</button>
          <button data-pane="split" class="${state.notePane === 'split' ? 'active' : ''}">Split</button>
          <button data-pane="preview" class="${state.notePane === 'preview' ? 'active' : ''}">Preview</button>
        </div>
        <button class="btn ghost" id="index-note" title="Index this document so the AI can search it (RAG)">🔎 Index for AI</button>
        <button class="btn ghost" id="ai-note" title="Ask the model to continue/improve">✨ AI assist</button>
        <button class="btn ghost" id="export-note">Export</button>
      </div>
      <div class="note-split" id="note-split"></div>
    </div>`;

  $('#note-title').addEventListener('input', (e) => { state.note.title = e.target.value; scheduleNoteSave(); });
  $$('#note-pane button').forEach((b) =>
    b.addEventListener('click', () => { state.notePane = b.dataset.pane; renderNoteSplit(); $$('#note-pane button').forEach((x) => x.classList.toggle('active', x === b)); }));
  $('#export-note').addEventListener('click', exportNote);
  $('#ai-note').addEventListener('click', aiAssistNote);
  $('#index-note').addEventListener('click', () => indexForAI($('#index-note'), 'doc:' + state.note.id, state.note.title || 'Untitled', state.note.body));
  renderNoteSplit();
}

// Shared: embed a document's text into the doc RAG store.
async function indexForAI(btn, docId, title, body) {
  if (!body || !body.trim()) return toast('Nothing to index yet.', 'err');
  if (!state.ollamaOk) return toast('Ollama offline — embeddings need it.', 'err');
  const old = btn.textContent;
  btn.disabled = true; btn.textContent = '⏳ indexing…';
  try {
    const r = await api.docIndex({ docId, title, text: body });
    toast(`Indexed “${title}” (${r.chunks} chunk${r.chunks === 1 ? '' : 's'})`, 'ok');
  } catch (e) { toast(String(e.message || e), 'err'); }
  finally { btn.disabled = false; btn.textContent = old; }
}

function renderNoteSplit() {
  const split = $('#note-split');
  const n = state.note;
  const showEdit = state.notePane !== 'preview';
  const showPrev = state.notePane !== 'edit';
  split.innerHTML = `
    ${showEdit ? `<textarea class="note-input" id="note-body" placeholder="# Start writing in Markdown…">${md.escapeHtml(n.body)}</textarea>` : ''}
    ${showPrev ? `<div class="note-preview" id="note-prev">${md.render(n.body) || '<p style="color:var(--text-faint)">Preview appears here…</p>'}</div>` : ''}`;
  const ta = $('#note-body');
  if (ta) {
    ta.addEventListener('input', (e) => {
      state.note.body = e.target.value;
      const prev = $('#note-prev');
      if (prev) prev.innerHTML = md.render(e.target.value);
      scheduleNoteSave();
    });
  }
}

let noteSaveTimer = null;
function scheduleNoteSave() {
  clearTimeout(noteSaveTimer);
  noteSaveTimer = setTimeout(async () => {
    const saved = await api.noteSave(state.note);
    state.note.id = saved.id;
    renderNoteList();
  }, 600);
}

async function exportNote() {
  const res = await api.noteExport({ title: state.note.title, body: state.note.body, ext: 'md' });
  if (res.ok) toast(`Saved to ${res.filePath}`, 'ok');
}

async function aiAssistNote() {
  if (!state.ollamaOk || !state.models.length) return toast('Need a running model. Check Cookbook.', 'err');
  const instruction = prompt('What should the AI do with this document?', 'Improve and continue this document.');
  if (!instruction) return;
  const model = defaultModel();
  const reqId = uid();
  const btn = $('#ai-note');
  btn.disabled = true; btn.textContent = '✨ thinking…';

  const target = { content: '' };
  state.streamReqId = reqId;
  state._streamTarget = target;

  const unsubChunk = api.onChatChunk(({ requestId, content }) => {
    if (requestId !== reqId) return;
    target.content += content;
    state.note.body += content;
    const prev = $('#note-prev'); const ta = $('#note-body');
    if (prev) prev.innerHTML = md.render(state.note.body);
    if (ta) ta.value = state.note.body;
  });
  const done = () => { btn.disabled = false; btn.textContent = '✨ AI assist'; unsubChunk(); unsubDone(); unsubErr(); scheduleNoteSave(); };
  const unsubDone = api.onChatDone(({ requestId }) => { if (requestId === reqId) done(); });
  const unsubErr = api.onChatError(({ requestId, error }) => { if (requestId === reqId) { toast(error, 'err'); done(); } });

  state.note.body += '\n\n';
  await api.ollamaChat({
    requestId: reqId, model,
    messages: [
      { role: 'system', content: 'You are a writing assistant. Output only the document content in Markdown, no preamble.' },
      { role: 'user', content: `${instruction}\n\n---\nCurrent document:\n${state.note.body}` },
    ],
  });
}

// ===========================================================================
// MEMORY (RAG)
// ===========================================================================
async function renderMemory() {
  sidebarList.innerHTML = `<div class="empty-hint">Long-term memory. Saved facts are embedded locally (${escapeHtml(state.settings.embedModel || 'nomic-embed-text')}) and recalled by meaning during chat & agent runs.</div>`;
  main.innerHTML = `
    <div class="topbar"><h2>Memory</h2><div class="spacer"></div>
      <button class="btn danger" id="mem-clear">Clear all</button></div>
    <div class="view-body"><div class="cookbook">
      <div class="panel">
        <h3>Add a memory</h3>
        <div class="desc">Teach Dog LLM something durable — a preference, a fact about you, a project detail.</div>
        <div class="pull-row">
          <input id="mem-input" placeholder="e.g. I prefer concise answers and I use Windows." />
          <button class="btn" id="mem-add">Save</button>
        </div>
      </div>
      <div class="panel">
        <h3>Semantic search</h3>
        <div class="desc">Find memories by meaning, not keywords.</div>
        <div class="pull-row">
          <input id="mem-q" placeholder="search your memory…" />
          <button class="btn ghost" id="mem-search-btn">Search</button>
        </div>
        <div id="mem-results"></div>
      </div>
      <div class="panel">
        <h3>All memories</h3>
        <div class="desc" id="mem-count"></div>
        <div class="model-list" id="mem-list"></div>
      </div>
      <div class="panel">
        <h3>📄 Indexed documents (RAG)</h3>
        <div class="desc">Documents & notes you indexed with “Index for AI”. The model can search these (and they're auto-added to relevant chats). <button class="btn danger" id="doc-clear" style="margin-left:6px">Clear all</button></div>
        <div class="model-list" id="doc-list"></div>
      </div>
    </div></div>`;

  const addMem = async () => {
    const v = $('#mem-input').value.trim();
    if (!v) return;
    if (!state.ollamaOk) return toast('Ollama offline — embeddings need it.', 'err');
    try { await api.memAdd(v); $('#mem-input').value = ''; toast('Saved to memory', 'ok'); loadMemList(); }
    catch (e) { toast(String(e.message || e), 'err'); }
  };
  $('#mem-add').addEventListener('click', addMem);
  $('#mem-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') addMem(); });
  $('#mem-search-btn').addEventListener('click', doMemSearch);
  $('#mem-q').addEventListener('keydown', (e) => { if (e.key === 'Enter') doMemSearch(); });
  $('#mem-clear').addEventListener('click', async () => {
    if (!confirm('Delete ALL memories? This cannot be undone.')) return;
    await api.memClear(); loadMemList(); toast('Memory cleared', 'ok');
  });
  $('#doc-clear').addEventListener('click', async () => {
    if (!confirm('Remove ALL indexed documents from the RAG store?')) return;
    await api.docClear(); loadDocList(); toast('Document index cleared', 'ok');
  });

  loadMemList();
  loadDocList();
}

async function loadDocList() {
  const wrap = $('#doc-list'); if (!wrap) return;
  const docs = await api.docList();
  if (!docs.length) { wrap.innerHTML = `<div class="empty-hint">No documents indexed yet. Open a note or document and click “Index for AI”.</div>`; return; }
  wrap.innerHTML = docs.map((d) => `
    <div class="model-card">
      <div class="mi">
        <div class="mname">${escapeHtml(d.title || 'Untitled')}</div>
        <div class="mmeta">${d.chunks} chunk${d.chunks === 1 ? '' : 's'} · ${new Date(d.updatedAt).toLocaleString()}</div>
      </div>
      <button class="btn danger" data-doc="${escapeAttr(d.docId)}">Remove</button>
    </div>`).join('');
  $$('[data-doc]', wrap).forEach((b) =>
    b.addEventListener('click', async () => { await api.docRemove(b.dataset.doc); loadDocList(); }));
}

async function loadMemList() {
  const wrap = $('#mem-list'); if (!wrap) return;
  const items = await api.memList();
  $('#mem-count').textContent = `${items.length} memor${items.length === 1 ? 'y' : 'ies'} stored`;
  if (!items.length) { wrap.innerHTML = `<div class="empty-hint">No memories yet.</div>`; return; }
  wrap.innerHTML = items.map((m) => `
    <div class="model-card">
      <div class="mi">
        <div class="mname" style="font-weight:400">${escapeHtml(m.text)}</div>
        <div class="mmeta">${m.source || 'manual'} · ${new Date(m.createdAt).toLocaleString()}</div>
      </div>
      <button class="btn danger" data-mem="${m.id}">Delete</button>
    </div>`).join('');
  $$('[data-mem]', wrap).forEach((b) =>
    b.addEventListener('click', async () => { await api.memDelete(b.dataset.mem); loadMemList(); }));
}

async function doMemSearch() {
  const q = $('#mem-q').value.trim();
  const out = $('#mem-results');
  if (!q) { out.innerHTML = ''; return; }
  out.innerHTML = `<div class="center-pad"><span class="spin"></span></div>`;
  const res = await api.memSearch(q);
  if (res.error) { out.innerHTML = `<div class="empty-hint">${escapeHtml(res.error)}</div>`; return; }
  if (!res.length) { out.innerHTML = `<div class="empty-hint">No matches.</div>`; return; }
  out.innerHTML = `<div class="model-list" style="margin-top:12px">${res.map((r) => `
    <div class="model-card">
      <div class="mi"><div class="mname" style="font-weight:400">${escapeHtml(r.text)}</div>
        <div class="mmeta">similarity ${(r.score * 100).toFixed(0)}%</div></div>
    </div>`).join('')}</div>`;
}

// ===========================================================================
// SETTINGS
// ===========================================================================
// ===========================================================================
// APPEARANCE / THEME EDITOR
// ===========================================================================
function activeThemeId() {
  const id = state.settings.theme || 'midnight';
  return id === 'dark' ? 'midnight' : id;
}

function themeCardHTML(t, isCustom) {
  const v = t.vars;
  const active = t.id === activeThemeId();
  return `
    <div class="theme-card${active ? ' active' : ''}" data-theme="${escapeAttr(t.id)}" role="button" tabindex="0">
      ${isCustom ? `<span class="theme-del" data-del-theme="${escapeAttr(t.id)}" title="Delete theme">✕</span>` : ''}
      <div class="theme-preview" style="background:${v['--bg']};border-color:${v['--border']}">
        <span class="tp-bar" style="background:${v['--bg-elev2']}"></span>
        <span class="tp-dot" style="background:${v['--accent']}"></span>
        <span class="tp-line" style="background:${v['--text']}"></span>
        <span class="tp-line short" style="background:${v['--text-dim']}"></span>
      </div>
      <div class="theme-name">${escapeHtml(t.name)}${isCustom ? ' <span class="theme-tag">custom</span>' : ''}</div>
    </div>`;
}

function appearancePanelHTML() {
  const customs = state.settings.customThemes || [];
  return `
    <div class="panel" id="appearance-panel" style="margin-bottom:20px">
      <h3>🎨 Appearance & themes</h3>
      <div class="desc">Pick a theme or build your own. Changes apply instantly and save automatically.</div>
      <div class="theme-grid">
        ${Themes.PRESETS.map((t) => themeCardHTML(t, false)).join('')}
        ${customs.map((t) => themeCardHTML(t, true)).join('')}
      </div>
      <button class="btn ghost" id="open-theme-editor" style="margin-top:14px">🛠 ${customs.some((t) => t.id === activeThemeId()) ? 'Edit this custom theme' : 'Create a custom theme'}</button>
      <div id="theme-editor" class="theme-editor"></div>
    </div>`;
}

function themeEditorHTML(seedVars, seedName) {
  const radius = parseInt(seedVars['--radius']) || 10;
  return `
    <div class="theme-editor-grid">
      ${Themes.EDITABLE.map(({ key, label }) => `
        <label class="ce">
          <input type="color" data-var="${key}" value="${escapeAttr(seedVars[key] || '#000000')}">
          <span>${label}</span>
        </label>`).join('')}
      <label class="ce range">
        <span>Corner radius — <b id="radius-val">${radius}px</b></span>
        <input type="range" min="0" max="20" data-var="--radius" value="${radius}">
      </label>
    </div>
    <div class="theme-editor-actions">
      <input id="theme-name" class="modal-input" placeholder="My theme" value="${escapeAttr(seedName || '')}">
      <button class="btn" id="save-theme">Save theme</button>
      <button class="btn ghost" id="reset-theme">Reset preview</button>
    </div>`;
}

function wireAppearance() {
  const selectTheme = async (id) => {
    state.settings = await api.setSettings({ theme: id });
    Themes.apply(state.settings);
    $$('#appearance-panel .theme-card').forEach((x) => x.classList.toggle('active', x.dataset.theme === id));
    const btn = $('#open-theme-editor');
    if (btn) btn.textContent = '🛠 ' + ((state.settings.customThemes || []).some((t) => t.id === id) ? 'Edit this custom theme' : 'Create a custom theme');
  };

  $$('#appearance-panel .theme-card').forEach((c) => {
    c.addEventListener('click', (e) => {
      if (e.target.closest('[data-del-theme]')) return;
      selectTheme(c.dataset.theme);
    });
    c.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); selectTheme(c.dataset.theme); } });
  });

  $$('#appearance-panel [data-del-theme]').forEach((b) =>
    b.addEventListener('click', async (e) => {
      e.stopPropagation();
      const id = b.dataset.delTheme;
      if (!confirm('Delete this custom theme?')) return;
      const customs = (state.settings.customThemes || []).filter((t) => t.id !== id);
      const patch = { customThemes: customs };
      if (state.settings.theme === id) patch.theme = 'midnight';
      state.settings = await api.setSettings(patch);
      Themes.apply(state.settings);
      renderSettings();
    }));

  $('#open-theme-editor').addEventListener('click', () => openThemeEditor());
}

function openThemeEditor() {
  const ed = $('#theme-editor');
  if (ed.classList.contains('open')) { ed.classList.remove('open'); ed.innerHTML = ''; return; }

  const active = Themes.resolve(state.settings);
  const editingCustom = active.custom ? active : null;
  const seed = { ...active.vars };
  const seedName = editingCustom ? editingCustom.name : '';

  ed.classList.add('open');
  ed.innerHTML = themeEditorHTML(seed, seedName);

  const editVars = { ...seed };
  const preview = () => Themes.applyVars(editVars, Themes.isDark(editVars));

  $$('#theme-editor [data-var]').forEach((inp) =>
    inp.addEventListener('input', () => {
      if (inp.type === 'range') {
        editVars['--radius'] = parseInt(inp.value);
        $('#radius-val').textContent = inp.value + 'px';
      } else {
        editVars[inp.dataset.var] = inp.value;
      }
      preview();
    }));

  $('#reset-theme').addEventListener('click', () => {
    Themes.apply(state.settings);
    $$('#theme-editor [data-var]').forEach((inp) => {
      inp.value = inp.type === 'range' ? (parseInt(seed['--radius']) || 10) : (seed[inp.dataset.var] || '#000000');
    });
    Object.assign(editVars, seed);
    const rv = $('#radius-val'); if (rv) rv.textContent = (parseInt(seed['--radius']) || 10) + 'px';
  });

  $('#save-theme').addEventListener('click', async () => {
    const name = ($('#theme-name').value || '').trim() || 'Custom theme';
    const id = editingCustom ? editingCustom.id : 'custom-' + Date.now().toString(36);
    const vars = {};
    Themes.EDITABLE.forEach(({ key }) => { vars[key] = editVars[key]; });
    vars['--radius'] = editVars['--radius'] != null ? editVars['--radius'] : 10;
    const theme = { id, name, dark: Themes.isDark(vars), vars };
    const customs = (state.settings.customThemes || []).filter((t) => t.id !== id);
    customs.push(theme);
    state.settings = await api.setSettings({ customThemes: customs, theme: id });
    Themes.apply(state.settings);
    toast('Theme saved', 'ok');
    renderSettings();
  });

  ed.scrollIntoView({ behavior: 'smooth', block: 'nearest' });
}

async function renderSettings() {
  sidebarList.innerHTML = `<div class="empty-hint">App preferences, Ollama connection, and the default model & system prompt.</div>`;
  const s = state.settings;
  const sys = await api.systemInfo();
  main.innerHTML = `
    <div class="topbar"><h2>Settings</h2></div>
    <div class="view-body"><div class="settings">

      ${appearancePanelHTML()}

      <div class="field">
        <label>Ollama server URL</label>
        <input id="set-url" value="${escapeAttr(s.ollamaUrl)}" />
        <div class="help">Where your local Ollama is listening. Default: http://localhost:11434</div>
      </div>

      <div class="field">
        <label>Default model</label>
        <select id="set-model">
          <option value="">— first available —</option>
          ${state.models.map((m) => `<option value="${escapeAttr(m.name)}" ${m.name === s.defaultModel ? 'selected' : ''}>${m.name}</option>`).join('')}
        </select>
        <div class="help">Used for new conversations and AI assist.</div>
      </div>

      <div class="field">
        <label>System prompt</label>
        <textarea id="set-system" placeholder="You are a helpful assistant…">${md.escapeHtml(s.systemPrompt || '')}</textarea>
        <div class="help">Prepended to every conversation. Leave empty for none.</div>
      </div>

      <div class="field">
        <label>Embedding model (for memory / RAG)</label>
        <select id="set-embed">
          ${(state.models.length ? state.models : [{ name: s.embedModel }]).map((m) => `<option value="${escapeAttr(m.name)}" ${m.name === s.embedModel ? 'selected' : ''}>${m.name}</option>`).join('')}
        </select>
        <div class="help">Used to embed memories. <code>nomic-embed-text</code> recommended. Pull it in Cookbook if missing.</div>
      </div>

      <div class="field">
        <label><input type="checkbox" id="set-usemem" ${s.useMemory ? 'checked' : ''} style="width:auto;margin-right:8px;vertical-align:middle"> Use memory in chat (RAG)</label>
        <div class="help">When on, relevant saved memories are automatically added as context to your messages.</div>
      </div>

      <div class="field">
        <label>Agent max steps</label>
        <input id="set-steps" type="number" min="1" max="20" value="${s.agentMaxSteps || 8}" />
        <div class="help">How many tool-use rounds the agent may take before giving a final answer.</div>
      </div>

      <button class="btn" id="save-settings">Save settings</button>

      <div class="panel" style="margin-top:24px">
        <h3>Email (IMAP / SMTP)</h3>
        <div class="desc">For the Email tab. Credentials are stored locally only. Gmail/Outlook need an <b>app password</b>.</div>
        <div class="hw-grid" style="margin-bottom:12px">
          <div><label class="mini">IMAP host</label><input id="set-imaphost" value="${escapeAttr(s.imapHost || '')}" placeholder="imap.gmail.com" /></div>
          <div><label class="mini">IMAP port</label><input id="set-imapport" value="${s.imapPort || 993}" /></div>
          <div><label class="mini">SMTP host</label><input id="set-smtphost" value="${escapeAttr(s.smtpHost || '')}" placeholder="smtp.gmail.com" /></div>
          <div><label class="mini">SMTP port</label><input id="set-smtpport" value="${s.smtpPort || 587}" /></div>
          <div><label class="mini">Email / username</label><input id="set-emailuser" value="${escapeAttr(s.emailUser || '')}" placeholder="you@gmail.com" /></div>
          <div><label class="mini">Password / app password</label><input id="set-emailpass" type="password" value="${escapeAttr(s.emailPass || '')}" /></div>
        </div>
        <button class="btn ghost" id="test-mail">Test connection</button>
        <span id="mail-test-result" class="help" style="margin-left:10px"></span>
      </div>

      <div class="panel" style="margin-top:18px">
        <h3>🔌 MCP servers</h3>
        <div class="desc">Connect <a href="https://modelcontextprotocol.io" target="_blank">Model Context Protocol</a> servers to give Agent mode extra tools. Each runs as a local command (stdio).</div>
        <div class="hw-grid" style="margin-bottom:10px">
          <div><label class="mini">Name</label><input id="mcp-name" placeholder="filesystem" /></div>
          <div style="grid-column:span 2"><label class="mini">Command</label><input id="mcp-cmd" placeholder="npx" /></div>
          <div style="grid-column:span 3"><label class="mini">Arguments (space-separated)</label><input id="mcp-args" placeholder="-y @modelcontextprotocol/server-filesystem C:\\Users\\Prakash\\Documents" /></div>
        </div>
        <button class="btn" id="mcp-add">Add & connect</button>
        <button class="btn ghost" id="mcp-reconnect">Reconnect all</button>
        <div class="model-list" id="mcp-list" style="margin-top:12px"></div>
      </div>

      <div class="panel" style="margin-top:18px">
        <h3>📆 CalDAV sync</h3>
        <div class="desc">Sync the Calendar with a CalDAV server (Radicale, Nextcloud, Apple iCloud, Fastmail). iCloud needs an <b>app-specific password</b>.</div>
        <div class="hw-grid" style="margin-bottom:12px">
          <div style="grid-column:span 3"><label class="mini">Server URL</label><input id="set-caldavurl" value="${escapeAttr(s.caldavUrl || '')}" placeholder="https://caldav.icloud.com or http://localhost:5232" /></div>
          <div><label class="mini">Username</label><input id="set-caldavuser" value="${escapeAttr(s.caldavUser || '')}" /></div>
          <div><label class="mini">Password</label><input id="set-caldavpass" type="password" value="${escapeAttr(s.caldavPass || '')}" /></div>
        </div>
        <button class="btn ghost" id="test-caldav">Test connection</button>
        <span id="caldav-test-result" class="help" style="margin-left:10px"></span>
      </div>

      <div class="panel" style="margin-top:18px">
        <h3>About & updates</h3>
        <div class="desc">
          🐕 Dog LLM ${sys.appVersion} · Electron ${sys.electron}<br>
          A local-first AI workspace. Everything — chats, notes, memory, calendar, settings — is stored on this machine under your user-data folder. Nothing is sent anywhere except to your own Ollama server and (for web/email features) the services you point it at.
        </div>
        <div style="margin-top:12px">
          <button class="btn ghost" id="check-update">Check for updates</button>
          <button class="btn" id="restart-update" style="margin-left:8px;display:${state.update?.status === 'downloaded' ? '' : 'none'}">Restart &amp; update</button>
          <span id="update-status" class="help" style="margin-left:10px">${escapeHtml(updateStatusLabel(state.update))}</span>
        </div>
        <div class="help" style="margin-top:6px">Dog LLM checks GitHub for a newer release on launch and installs it on restart. The installed app updates automatically; the portable build does not.</div>
      </div>
    </div></div>`;

  wireAppearance();

  $('#save-settings').addEventListener('click', async () => {
    state.settings = await api.setSettings({
      ollamaUrl: $('#set-url').value.trim() || 'http://localhost:11434',
      defaultModel: $('#set-model').value,
      systemPrompt: $('#set-system').value,
      embedModel: $('#set-embed').value || 'nomic-embed-text',
      useMemory: $('#set-usemem').checked,
      agentMaxSteps: Math.max(1, Math.min(20, parseInt($('#set-steps').value) || 8)),
      imapHost: $('#set-imaphost').value.trim(),
      imapPort: parseInt($('#set-imapport').value) || 993,
      smtpHost: $('#set-smtphost').value.trim(),
      smtpPort: parseInt($('#set-smtpport').value) || 587,
      emailUser: $('#set-emailuser').value.trim(),
      emailPass: $('#set-emailpass').value,
      emailFrom: $('#set-emailuser').value.trim(),
      caldavUrl: $('#set-caldavurl').value.trim(),
      caldavUser: $('#set-caldavuser').value.trim(),
      caldavPass: $('#set-caldavpass').value,
    });
    toast('Settings saved', 'ok');
    await refreshOllama();
  });

  $('#check-update').addEventListener('click', async () => {
    const el = $('#update-status');
    el.textContent = 'Checking for updates…';
    const r = await api.updateCheck();
    if (!r.ok && r.error) el.textContent = r.error;
  });
  $('#restart-update').addEventListener('click', () => api.updateInstall());

  $('#test-caldav').addEventListener('click', async () => {
    const el = $('#caldav-test-result');
    el.textContent = 'Saving & testing…';
    await api.setSettings({
      caldavUrl: $('#set-caldavurl').value.trim(),
      caldavUser: $('#set-caldavuser').value.trim(),
      caldavPass: $('#set-caldavpass').value,
    });
    const r = await api.caldavTest();
    el.textContent = r.ok ? `✓ Connected — ${r.calendars} calendar(s)` : `✗ ${r.error}`;
    el.style.color = r.ok ? 'var(--green)' : 'var(--red)';
  });

  $('#test-mail').addEventListener('click', async () => {
    const el = $('#mail-test-result');
    el.textContent = 'Saving & testing…';
    await api.setSettings({
      imapHost: $('#set-imaphost').value.trim(), imapPort: parseInt($('#set-imapport').value) || 993,
      emailUser: $('#set-emailuser').value.trim(), emailPass: $('#set-emailpass').value,
    });
    const r = await api.mailTest();
    el.textContent = r.ok ? `✓ Connected — ${r.inbox} messages in INBOX` : `✗ ${r.error}`;
    el.style.color = r.ok ? 'var(--green)' : 'var(--red)';
  });

  // ---- MCP servers ----
  $('#mcp-add').addEventListener('click', async () => {
    const name = $('#mcp-name').value.trim();
    const command = $('#mcp-cmd').value.trim();
    const args = $('#mcp-args').value.trim() ? $('#mcp-args').value.trim().split(/\s+/) : [];
    if (!name || !command) return toast('Name and command are required.', 'err');
    const servers = (state.settings.mcpServers || []).filter((x) => x.name !== name);
    servers.push({ name, command, args });
    state.settings = await api.setSettings({ mcpServers: servers });
    $('#mcp-name').value = ''; $('#mcp-cmd').value = ''; $('#mcp-args').value = '';
    toast('Connecting…');
    await api.mcpReconnect();
    loadMcpList();
  });
  $('#mcp-reconnect').addEventListener('click', async () => { toast('Reconnecting…'); await api.mcpReconnect(); loadMcpList(); });
  loadMcpList();
}

async function loadMcpList() {
  const wrap = $('#mcp-list'); if (!wrap) return;
  const configs = state.settings.mcpServers || [];
  const status = await api.mcpStatus();
  const byName = Object.fromEntries(status.map((s) => [s.name, s]));
  if (!configs.length) { wrap.innerHTML = `<div class="empty-hint">No MCP servers configured.</div>`; return; }
  wrap.innerHTML = configs.map((c) => {
    const st = byName[c.name];
    const dot = !st ? '⚪' : st.status === 'connected' ? '🟢' : st.status === 'connecting' ? '🟡' : '🔴';
    const info = st && st.status === 'connected' ? `${st.toolCount} tools: ${st.tools.join(', ')}` : (st?.error || 'not connected');
    return `<div class="model-card">
      <div class="mi">
        <div class="mname">${dot} ${escapeHtml(c.name)}</div>
        <div class="mmeta">${escapeHtml(c.command)} ${escapeHtml((c.args || []).join(' '))}<br>${escapeHtml(info)}</div>
      </div>
      <button class="btn danger" data-mcp="${escapeAttr(c.name)}">Remove</button>
    </div>`;
  }).join('');
  $$('[data-mcp]', wrap).forEach((b) =>
    b.addEventListener('click', async () => {
      const servers = (state.settings.mcpServers || []).filter((x) => x.name !== b.dataset.mcp);
      state.settings = await api.setSettings({ mcpServers: servers });
      await api.mcpDisconnect(b.dataset.mcp);
      loadMcpList();
    }));
}

// ===========================================================================
// QUICK NOTES (plain, Apple-Notes / Notepad style)
// ===========================================================================
async function renderQuickNotes() {
  await renderQuickNoteList();
  if (!state.qnote) {
    main.innerHTML = `
      <div class="topbar"><h2>Notes</h2></div>
      <div class="view-body"><div class="center-pad">
        <p>A simple place to jot things down. No markdown, no fuss.</p>
        <button class="btn" id="qn-new-empty">＋ New note</button>
      </div></div>`;
    $('#qn-new-empty').addEventListener('click', newQuickNote);
    return;
  }
  renderQuickNoteEditor();
}

async function renderQuickNoteList() {
  const notes = await api.qnoteList();
  sidebarList.innerHTML = `
    <div class="list-head"><span>Notes</span><button id="qn-new" title="New note">＋</button></div>
    ${notes.length ? '' : '<div class="empty-hint">No notes yet.</div>'}
    ${notes.map((n) => `
      <div class="list-item ${state.qnote?.id === n.id ? 'active' : ''}" data-id="${n.id}">
        <span class="title">${escapeHtml(n.title || 'New Note')}</span>
        <span class="sub">${escapeHtml(n.snippet || '')}</span>
        <button class="del" data-id="${n.id}" title="Delete">🗑</button>
      </div>`).join('')}`;
  $('#qn-new').addEventListener('click', newQuickNote);
  $$('.list-item', sidebarList).forEach((el) =>
    el.addEventListener('click', (e) => { if (!e.target.classList.contains('del')) openQuickNote(el.dataset.id); }));
  $$('.del', sidebarList).forEach((el) =>
    el.addEventListener('click', async (e) => {
      e.stopPropagation();
      await api.qnoteDelete(el.dataset.id);
      if (state.qnote?.id === el.dataset.id) state.qnote = null;
      renderQuickNotes();
    }));
}

function newQuickNote() {
  state.qnote = { id: uid(), title: '', snippet: '', body: '' };
  renderQuickNotes();
}

async function openQuickNote(id) {
  state.qnote = await api.qnoteGet(id);
  renderQuickNotes();
}

function renderQuickNoteEditor() {
  const n = state.qnote;
  main.innerHTML = `
    <div class="note-editor">
      <div class="note-toolbar">
        <span class="qn-date">${n.updatedAt ? new Date(n.updatedAt).toLocaleString() : 'New note'}</span>
        <div class="spacer" style="flex:1"></div>
        <button class="btn ghost" id="qn-index" title="Index this note so the AI can search it (RAG)">🔎 Index for AI</button>
        <button class="btn ghost" id="qn-delete">Delete</button>
      </div>
      <textarea class="qn-area" id="qn-body" placeholder="Start typing…">${md.escapeHtml(n.body)}</textarea>
    </div>`;
  const ta = $('#qn-body');
  ta.focus();
  // place cursor at end
  ta.setSelectionRange(ta.value.length, ta.value.length);
  ta.addEventListener('input', () => {
    state.qnote.body = ta.value;
    scheduleQuickNoteSave();
  });
  $('#qn-index').addEventListener('click', () => indexForAI($('#qn-index'), 'qnote:' + state.qnote.id, state.qnote.title || 'Note', state.qnote.body));
  $('#qn-delete').addEventListener('click', async () => {
    if (state.qnote.id) await api.qnoteDelete(state.qnote.id);
    state.qnote = null;
    renderQuickNotes();
  });
}

let qnoteSaveTimer = null;
function scheduleQuickNoteSave() {
  clearTimeout(qnoteSaveTimer);
  qnoteSaveTimer = setTimeout(async () => {
    const body = state.qnote.body || '';
    const lines = body.split('\n');
    state.qnote.title = (lines[0] || '').trim().slice(0, 60) || 'New Note';
    state.qnote.snippet = (lines.slice(1).join(' ').trim() || lines[0] || '').slice(0, 60);
    const saved = await api.qnoteSave(state.qnote);
    state.qnote.id = saved.id;
    renderQuickNoteList();
  }, 500);
}

// ===========================================================================
// MODEL COMPARISON
// ===========================================================================
function renderCompare() {
  const blind = !!state.settings.blindMode;
  sidebarList.innerHTML = renderBlindLeaderboard();
  const opts = (sel) => state.models.map((m) => `<option value="${escapeAttr(m.name)}" ${m.name === sel ? 'selected' : ''}>${m.name}</option>`).join('');
  const a = state.models[0]?.name || '';
  const b = state.models[1]?.name || state.models[0]?.name || '';
  main.innerHTML = `
    <div class="topbar"><h2>Compare</h2>
      <label class="agent-toggle" title="Blind test: hide which model is which until you vote">
        <input type="checkbox" id="blind-toggle" ${blind ? 'checked' : ''} />
        <span class="track"><span class="thumb"></span></span>
        <span class="agent-label">🙈 Blind test</span>
      </label>
      <div class="spacer"></div>
    </div>
    <div class="view-body" style="display:flex;flex-direction:column">
      <div class="cmp-pickers">
        <select class="model-select" id="cmp-a">${opts(a)}</select>
        <span style="color:var(--text-faint)">vs</span>
        <select class="model-select" id="cmp-b">${opts(b)}</select>
      </div>
      <div class="cmp-cols">
        <div class="cmp-col"><div class="cmp-head" id="cmp-head-a">Response A</div><div class="cmp-out" id="cmp-out-a"><div class="empty-hint">Response A</div></div></div>
        <div class="cmp-col"><div class="cmp-head" id="cmp-head-b">Response B</div><div class="cmp-out" id="cmp-out-b"><div class="empty-hint">Response B</div></div></div>
      </div>
      <div class="cmp-vote" id="cmp-vote"></div>
    </div>
    <div class="composer-wrap">
      <div class="composer">
        <textarea id="cmp-input" rows="1" placeholder="Prompt to send to both models…"></textarea>
        <button class="send-btn" id="cmp-run" title="Run">➤</button>
      </div>
    </div>`;
  $('#blind-toggle').addEventListener('change', async (e) => {
    state.settings = await api.setSettings({ blindMode: e.target.checked });
    renderCompare();
  });
  // In blind mode, hide the picker identities visually but keep them functional.
  if (blind) $('.cmp-pickers').classList.add('blind');
  const ta = $('#cmp-input');
  ta.addEventListener('keydown', (e) => { if (e.key === 'Enter' && !e.shiftKey) { e.preventDefault(); runCompare(); } });
  $('#cmp-run').addEventListener('click', runCompare);
}

function renderBlindLeaderboard() {
  const stats = state.settings.blindStats || {};
  const rows = Object.entries(stats)
    .map(([model, s]) => ({ model, ...s }))
    .sort((a, b) => (b.wins || 0) - (a.wins || 0));
  if (!rows.length) return `<div class="empty-hint">Blind-test wins will show up here as a leaderboard once you start voting.</div>`;
  return `<div class="list-head"><span>🏆 Blind leaderboard</span></div>` +
    rows.map((r) => `<div class="list-item" style="cursor:default">
      <span class="title">${escapeHtml(r.model)}</span>
      <span class="sub">${r.wins || 0}W · ${r.ties || 0}T · ${r.games || 0} games</span>
    </div>`).join('');
}

async function runCompare() {
  const prompt = $('#cmp-input').value.trim();
  if (!prompt) return;
  if (!state.ollamaOk || !state.models.length) return toast('Ollama offline or no models.', 'err');
  const blind = !!state.settings.blindMode;
  $('#cmp-vote').innerHTML = '';

  // Map the two chosen models to columns A/B. In blind mode the assignment is randomized.
  let modelA = $('#cmp-a').value, modelB = $('#cmp-b').value;
  if (blind && Math.random() < 0.5) { [modelA, modelB] = [modelB, modelA]; }
  $('#cmp-head-a').textContent = blind ? 'Model A' : modelA;
  $('#cmp-head-b').textContent = blind ? 'Model B' : modelB;

  const pairs = [
    { id: uid(), model: modelA, out: $('#cmp-out-a'), text: '' },
    { id: uid(), model: modelB, out: $('#cmp-out-b'), text: '' },
  ];
  let remaining = pairs.length;
  const unsubs = [];
  const cleanup = () => unsubs.forEach((u) => u());
  const onBothDone = () => { cleanup(); showVoteBar(modelA, modelB, blind); };

  for (const p of pairs) {
    p.out.innerHTML = '<div class="agent-working"><span class="spin"></span> generating…</div>';
    unsubs.push(api.onChatChunk(({ requestId, content }) => {
      if (requestId !== p.id) return;
      p.text += content;
      p.out.innerHTML = md.render(p.text);
      p.out.scrollTop = p.out.scrollHeight;
    }));
    unsubs.push(api.onChatDone(({ requestId }) => {
      if (requestId !== p.id) return;
      if (--remaining === 0) onBothDone();
    }));
    unsubs.push(api.onChatError(({ requestId, error }) => {
      if (requestId !== p.id) return;
      p.out.innerHTML = `<div class="empty-hint" style="color:var(--red)">${escapeHtml(error)}</div>`;
      if (--remaining === 0) onBothDone();
    }));
    api.ollamaChat({ requestId: p.id, model: p.model, messages: [{ role: 'user', content: prompt }] });
  }
}

function showVoteBar(modelA, modelB, blind) {
  const bar = $('#cmp-vote');
  if (!bar) return;
  bar.innerHTML = `
    <span class="cmp-vote-label">Which answer is better?</span>
    <button class="btn ghost" data-vote="a">◀ A wins</button>
    <button class="btn ghost" data-vote="tie">Tie</button>
    <button class="btn ghost" data-vote="b">B wins ▶</button>`;
  $$('[data-vote]', bar).forEach((btn) =>
    btn.addEventListener('click', () => recordVote(btn.dataset.vote, modelA, modelB, blind, bar)));
}

async function recordVote(vote, modelA, modelB, blind, bar) {
  const stats = { ...(state.settings.blindStats || {}) };
  const ensure = (m) => { if (!stats[m]) stats[m] = { wins: 0, ties: 0, games: 0 }; };
  ensure(modelA); ensure(modelB);
  stats[modelA].games++; stats[modelB].games++;
  if (vote === 'a') stats[modelA].wins++;
  else if (vote === 'b') stats[modelB].wins++;
  else { stats[modelA].ties++; stats[modelB].ties++; }
  state.settings = await api.setSettings({ blindStats: stats });

  const winner = vote === 'tie' ? 'It was a tie' : `Winner: ${vote === 'a' ? modelA : modelB}`;
  bar.innerHTML = `<span class="cmp-vote-label">${blind ? '🎭 Revealed — A = <b>' + escapeHtml(modelA) + '</b>, B = <b>' + escapeHtml(modelB) + '</b>. ' : ''}${escapeHtml(winner)}</span>`;
  // Reveal the headers and refresh the leaderboard.
  $('#cmp-head-a').textContent = modelA;
  $('#cmp-head-b').textContent = modelB;
  sidebarList.innerHTML = renderBlindLeaderboard();
}

// ===========================================================================
// DEEP RESEARCH
// ===========================================================================
function registerResearchHandlers() {
  api.onResearchStep(({ requestId, ...step }) => {
    if (requestId !== state.research.reqId) return;
    state.research.steps.push(step);
    renderResearchProgress();
  });
  api.onResearchFinal(({ requestId, report, sources }) => {
    if (requestId !== state.research.reqId) return;
    state.research.active = false;
    state.research.report = report;
    state.research.sources = sources || [];
    if (state.view === 'research') renderResearch();
  });
  api.onResearchError(({ requestId, error }) => {
    if (requestId !== state.research.reqId) return;
    state.research.active = false;
    toast(error, 'err');
    if (state.view === 'research') renderResearch();
  });
}

function renderResearch() {
  sidebarList.innerHTML = `<div class="empty-hint">Deep Research plans sub-questions, searches the web, reads sources, and writes a cited report.</div>`;
  const r = state.research;
  main.innerHTML = `
    <div class="topbar"><h2>Deep Research</h2><div class="spacer"></div>
      <select class="model-select" id="rs-model">${state.models.map((m) => `<option ${m.name === defaultModel() ? 'selected' : ''}>${m.name}</option>`).join('')}</select></div>
    <div class="view-body"><div class="cookbook">
      <div class="panel">
        <div class="pull-row">
          <input id="rs-input" placeholder="Research a topic, e.g. 'state of solid-state batteries in 2026'" />
          <button class="btn" id="rs-run" ${r.active ? 'disabled' : ''}>${r.active ? 'Researching…' : 'Research'}</button>
        </div>
      </div>
      <div id="rs-progress"></div>
      ${r.report ? `<div class="panel"><div class="note-preview">${md.render(r.report)}</div></div>` : ''}
    </div></div>`;
  $('#rs-run').addEventListener('click', startResearch);
  $('#rs-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') startResearch(); });
  renderResearchProgress();
}

function startResearch() {
  const query = $('#rs-input').value.trim();
  if (!query) return;
  if (!state.ollamaOk || !state.models.length) return toast('Ollama offline or no models.', 'err');
  state.research = { active: true, reqId: uid(), steps: [], report: '', sources: [] };
  renderResearch();
  api.researchRun({ requestId: state.research.reqId, model: $('#rs-model').value, query });
}

function renderResearchProgress() {
  const wrap = $('#rs-progress');
  if (!wrap) return;
  const steps = state.research.steps;
  if (!steps.length) { wrap.innerHTML = ''; return; }
  const line = (s) => {
    switch (s.kind) {
      case 'plan': return `🧭 ${escapeHtml(s.text)}`;
      case 'queries': return `📝 Planned ${s.queries.length} queries:<br>` + s.queries.map((q) => `&nbsp;&nbsp;• ${escapeHtml(q)}`).join('<br>');
      case 'search': return `🔎 Searching: <b>${escapeHtml(s.query)}</b>`;
      case 'search_results': return `&nbsp;&nbsp;↳ ${s.count} results`;
      case 'search_error': return `&nbsp;&nbsp;⚠️ search failed: ${escapeHtml(s.error)}`;
      case 'read': return `🌐 Reading: ${escapeHtml(s.title || s.url)}`;
      case 'read_error': return `&nbsp;&nbsp;⚠️ ${escapeHtml(s.error)}`;
      case 'synthesize': return `✍️ Synthesizing report from ${s.count} sources…`;
      default: return '';
    }
  };
  wrap.innerHTML = `<div class="panel"><div class="rs-steps">${steps.map(line).filter(Boolean).map((h) => `<div class="rs-step">${h}</div>`).join('')}${state.research.active ? '<div class="rs-step"><span class="spin"></span></div>' : ''}</div></div>`;
}

// ===========================================================================
// IMAGE EDITOR
// ===========================================================================
function renderImages() {
  sidebarList.innerHTML = `<div class="empty-hint">Load an image to adjust it, then export — or ask a local vision model to describe it.</div>`;
  main.innerHTML = `
    <div class="topbar"><h2>Images</h2><div class="spacer"></div>
      <button class="btn ghost" id="img-open">Open image…</button>
      <button class="btn ghost" id="img-export" disabled>Export PNG</button></div>
    <div class="view-body"><div class="img-wrap">
      <div class="img-canvas-area" id="img-drop">
        <canvas id="img-canvas"></canvas>
        <div class="img-placeholder" id="img-ph">Drop an image here, or click “Open image…”.</div>
      </div>
      <div class="img-controls">
        ${imgSlider('Brightness', 'br', 0, 200, 100)}
        ${imgSlider('Contrast', 'ct', 0, 200, 100)}
        ${imgSlider('Saturation', 'sa', 0, 200, 100)}
        ${imgSlider('Blur (px)', 'bl', 0, 10, 0)}
        <label class="img-check"><input type="checkbox" id="img-gray"> Grayscale</label>
        <div class="img-btn-row">
          <button class="btn ghost" id="img-rotate">⟳ Rotate 90°</button>
          <button class="btn ghost" id="img-flip">⇄ Flip</button>
          <button class="btn ghost" id="img-reset">Reset</button>
        </div>
        <hr style="border-color:var(--border);width:100%">
        <select class="model-select" id="img-vmodel" style="width:100%">${visionModelOptions()}</select>
        <button class="btn" id="img-describe" disabled style="width:100%">✨ Describe with AI</button>
        <div id="img-desc" class="img-desc"></div>
      </div>
    </div></div>`;

  const fileInput = document.createElement('input');
  fileInput.type = 'file'; fileInput.accept = 'image/*'; fileInput.style.display = 'none';
  document.body.appendChild(fileInput);
  fileInput.addEventListener('change', (e) => { if (e.target.files[0]) loadImageFile(e.target.files[0]); });
  $('#img-open').addEventListener('click', () => fileInput.click());

  const drop = $('#img-drop');
  drop.addEventListener('dragover', (e) => { e.preventDefault(); drop.classList.add('drag'); });
  drop.addEventListener('dragleave', () => drop.classList.remove('drag'));
  drop.addEventListener('drop', (e) => { e.preventDefault(); drop.classList.remove('drag'); if (e.dataTransfer.files[0]) loadImageFile(e.dataTransfer.files[0]); });

  ['br', 'ct', 'sa', 'bl'].forEach((k) => $('#img-' + k).addEventListener('input', drawImage));
  $('#img-gray').addEventListener('change', drawImage);
  $('#img-rotate').addEventListener('click', () => { state.img.rot = (state.img.rot + 90) % 360; drawImage(); });
  $('#img-flip').addEventListener('click', () => { state.img.flip = !state.img.flip; drawImage(); });
  $('#img-reset').addEventListener('click', resetImageControls);
  $('#img-export').addEventListener('click', exportImage);
  $('#img-describe').addEventListener('click', describeImage);
}

function imgSlider(label, id, min, max, val) {
  return `<label class="img-slider">${label}<input type="range" id="img-${id}" min="${min}" max="${max}" value="${val}"></label>`;
}
function visionModelOptions() {
  const vis = state.models.filter((m) => /llava|minicpm|vision|llama3.2-vision|gemma3|moondream|bakllava/i.test(m.name));
  const list = vis.length ? vis : state.models;
  return list.map((m) => `<option>${m.name}</option>`).join('') || '<option>no models</option>';
}

function loadImageFile(file) {
  const reader = new FileReader();
  reader.onload = () => {
    const image = new Image();
    image.onload = () => {
      state.img = { image, rot: 0, flip: false, dataUrl: reader.result };
      $('#img-ph').style.display = 'none';
      $('#img-export').disabled = false;
      $('#img-describe').disabled = false;
      drawImage();
    };
    image.src = reader.result;
  };
  reader.readAsDataURL(file);
}

function drawImage() {
  if (!state.img) return;
  const { image, rot, flip } = state.img;
  const canvas = $('#img-canvas');
  const ctx = canvas.getContext('2d');
  const swap = rot === 90 || rot === 270;
  canvas.width = swap ? image.height : image.width;
  canvas.height = swap ? image.width : image.height;
  const br = $('#img-br').value, ct = $('#img-ct').value, sa = $('#img-sa').value, bl = $('#img-bl').value;
  const gray = $('#img-gray').checked ? 'grayscale(1)' : '';
  ctx.filter = `brightness(${br}%) contrast(${ct}%) saturate(${sa}%) blur(${bl}px) ${gray}`.trim();
  ctx.save();
  ctx.translate(canvas.width / 2, canvas.height / 2);
  ctx.rotate((rot * Math.PI) / 180);
  if (flip) ctx.scale(-1, 1);
  ctx.drawImage(image, -image.width / 2, -image.height / 2);
  ctx.restore();
}

function resetImageControls() {
  if (!state.img) return;
  $('#img-br').value = 100; $('#img-ct').value = 100; $('#img-sa').value = 100; $('#img-bl').value = 0;
  $('#img-gray').checked = false; state.img.rot = 0; state.img.flip = false;
  drawImage();
}

function exportImage() {
  const canvas = $('#img-canvas');
  const a = document.createElement('a');
  a.download = 'dog-llm-image.png';
  a.href = canvas.toDataURL('image/png');
  a.click();
}

async function describeImage() {
  if (!state.img) return;
  const out = $('#img-desc');
  out.innerHTML = '<span class="spin"></span> looking…';
  const b64 = $('#img-canvas').toDataURL('image/png').split(',')[1];
  const res = await api.visionDescribe({ model: $('#img-vmodel').value, prompt: 'Describe this image in detail.', imageB64: b64 });
  out.innerHTML = res.ok ? md.render(res.content) : `<span style="color:var(--red)">${escapeHtml(res.error)}</span>`;
}

// ===========================================================================
// EMAIL
// ===========================================================================
async function renderEmail() {
  sidebarList.innerHTML = `<div class="empty-hint">Read your inbox over IMAP, summarize with AI, and send mail over SMTP. Configure credentials in Settings.</div>`;
  if (!state.settings.imapHost) {
    main.innerHTML = `<div class="topbar"><h2>Email</h2></div>
      <div class="view-body"><div class="center-pad">
        <p>Email isn't configured yet.</p>
        <button class="btn" id="go-settings">Open Settings</button>
      </div></div>`;
    $('#go-settings').addEventListener('click', () => setView('settings'));
    return;
  }
  main.innerHTML = `
    <div class="topbar"><h2>Email</h2><div class="spacer"></div>
      <button class="btn ghost" id="mail-compose">✏️ Compose</button>
      <button class="btn ghost" id="mail-refresh">↻ Refresh</button></div>
    <div class="view-body"><div class="mail-layout">
      <div class="mail-list" id="mail-list"><div class="center-pad"><span class="spin"></span></div></div>
      <div class="mail-read" id="mail-read"><div class="empty-hint">Select a message to read.</div></div>
    </div></div>`;
  $('#mail-refresh').addEventListener('click', loadMail);
  $('#mail-compose').addEventListener('click', () => composeMail());
  loadMail();
}

async function loadMail() {
  const list = $('#mail-list');
  list.innerHTML = `<div class="center-pad"><span class="spin"></span> loading inbox…</div>`;
  try {
    const msgs = await api.mailList(25);
    if (!msgs.length) { list.innerHTML = `<div class="empty-hint">Inbox is empty.</div>`; return; }
    list.innerHTML = msgs.map((m) => `
      <div class="mail-item ${m.seen ? '' : 'unread'}" data-uid="${m.uid}">
        <div class="mail-from">${escapeHtml(m.from)}</div>
        <div class="mail-subj">${escapeHtml(m.subject)}</div>
        <div class="mail-date">${m.date ? new Date(m.date).toLocaleString() : ''}</div>
      </div>`).join('');
    $$('.mail-item', list).forEach((el) => el.addEventListener('click', () => openMail(el.dataset.uid, el)));
  } catch (e) {
    list.innerHTML = `<div class="empty-hint" style="color:var(--red)">${escapeHtml(String(e.message || e))}</div>`;
  }
}

async function openMail(uid, el) {
  $$('.mail-item').forEach((x) => x.classList.remove('active'));
  el?.classList.add('active');
  const read = $('#mail-read');
  read.innerHTML = `<div class="center-pad"><span class="spin"></span></div>`;
  try {
    const m = await api.mailGet(Number(uid));
    read.innerHTML = `
      <div class="mail-head">
        <h3>${escapeHtml(m.subject)}</h3>
        <div class="mail-meta">From: ${escapeHtml(m.from)}<br>${m.date ? new Date(m.date).toLocaleString() : ''}</div>
        <div class="mail-actions">
          <button class="btn ghost" id="mail-summarize">✨ Summarize</button>
          <button class="btn ghost" id="mail-reply">↩ Reply</button>
        </div>
      </div>
      <div id="mail-ai"></div>
      <div class="mail-body">${m.text ? `<pre>${escapeHtml(m.text)}</pre>` : md.render('(no plain-text body)')}</div>`;
    $('#mail-summarize').addEventListener('click', () => summarizeMail(m));
    $('#mail-reply').addEventListener('click', () => composeMail({ to: m.from, subject: 'Re: ' + m.subject }));
  } catch (e) {
    read.innerHTML = `<div class="empty-hint" style="color:var(--red)">${escapeHtml(String(e.message || e))}</div>`;
  }
}

async function summarizeMail(m) {
  const out = $('#mail-ai');
  out.innerHTML = `<div class="panel"><span class="spin"></span> summarizing…</div>`;
  const res = await api.llmOnce({
    model: defaultModel(),
    messages: [
      { role: 'system', content: 'Summarize the email in 2-3 bullet points and state any action items or whether it looks like spam/promotional.' },
      { role: 'user', content: `Subject: ${m.subject}\nFrom: ${m.from}\n\n${m.text}` },
    ],
  });
  out.innerHTML = `<div class="panel">${res.ok ? md.render(res.content) : escapeHtml(res.error)}</div>`;
}

function composeMail(pre = {}) {
  const read = $('#mail-read');
  read.innerHTML = `
    <div class="mail-compose">
      <h3>New message</h3>
      <input id="cm-to" placeholder="to@example.com" value="${escapeAttr(pre.to || '')}" />
      <input id="cm-subj" placeholder="Subject" value="${escapeAttr(pre.subject || '')}" />
      <textarea id="cm-body" placeholder="Write your message…"></textarea>
      <div class="img-btn-row">
        <button class="btn" id="cm-send">Send</button>
        <button class="btn ghost" id="cm-ai">✨ Draft with AI</button>
      </div>
      <div id="cm-status" class="help"></div>
    </div>`;
  $('#cm-send').addEventListener('click', async () => {
    const to = $('#cm-to').value.trim(), subject = $('#cm-subj').value.trim(), body = $('#cm-body').value;
    if (!to) return toast('Add a recipient.', 'err');
    $('#cm-status').textContent = 'Sending…';
    const r = await api.mailSend({ to, subject, body });
    $('#cm-status').textContent = r.ok ? '✓ Sent' : `✗ ${r.error}`;
    $('#cm-status').style.color = r.ok ? 'var(--green)' : 'var(--red)';
    if (r.ok) toast('Email sent', 'ok');
  });
  $('#cm-ai').addEventListener('click', async () => {
    const topic = prompt('What should the email say?');
    if (!topic) return;
    $('#cm-status').textContent = 'Drafting…';
    const res = await api.llmOnce({
      model: defaultModel(),
      messages: [{ role: 'system', content: 'Write a clear, polite email body only (no subject line).' }, { role: 'user', content: topic }],
    });
    if (res.ok) $('#cm-body').value = res.content;
    $('#cm-status').textContent = '';
  });
}

// ===========================================================================
// CALENDAR
// ===========================================================================
async function renderCalendar() {
  sidebarList.innerHTML = `<div class="empty-hint">A local calendar with to-do lists. Add events/tasks manually or with natural language; everything stays on this machine.</div>`;
  const ref = state.calRef;
  const [events, todos] = await Promise.all([api.calList(), api.todoList()]);
  main.innerHTML = `
    <div class="topbar"><h2>Calendar</h2><div class="spacer"></div>
      <button class="btn ghost" id="cal-prev">‹</button>
      <span id="cal-title" style="min-width:160px;text-align:center">${ref.toLocaleString(undefined, { month: 'long', year: 'numeric' })}</span>
      <button class="btn ghost" id="cal-next">›</button>
      <button class="btn ghost" id="cal-today">Today</button>
      ${state.settings.caldavUrl ? '<button class="btn ghost" id="cal-sync">🔄 Sync</button>' : ''}</div>
    <div class="view-body"><div class="cal-layout">
      <div class="cal-main">
        <div class="cal-quick">
          <input id="cal-nl" placeholder="Quick add event, e.g. 'Dentist next Tuesday 3pm'" />
          <button class="btn" id="cal-nl-btn">✨ Add</button>
        </div>
        <div class="cal-grid" id="cal-grid"></div>
      </div>
      <div class="todo-panel">
        <h3>✓ To-do</h3>
        <div class="todo-add">
          <input id="todo-input" placeholder="Add a task…" />
          <input id="todo-due" type="date" title="Optional due date" />
          <button class="btn" id="todo-add-btn">Add</button>
        </div>
        <div class="todo-list" id="todo-list"></div>
      </div>
    </div></div>`;
  $('#cal-prev').addEventListener('click', () => { state.calRef = new Date(ref.getFullYear(), ref.getMonth() - 1, 1); renderCalendar(); });
  $('#cal-next').addEventListener('click', () => { state.calRef = new Date(ref.getFullYear(), ref.getMonth() + 1, 1); renderCalendar(); });
  $('#cal-today').addEventListener('click', () => { state.calRef = new Date(); renderCalendar(); });
  if ($('#cal-sync')) $('#cal-sync').addEventListener('click', async () => {
    const btn = $('#cal-sync'); btn.disabled = true; btn.textContent = '🔄 syncing…';
    const r = await api.caldavSync();
    btn.disabled = false; btn.textContent = '🔄 Sync';
    if (r.ok) { toast(`Synced — pulled ${r.pulled}, pushed ${r.pushed}`, 'ok'); renderCalendar(); }
    else toast(r.error, 'err');
  });
  $('#cal-nl-btn').addEventListener('click', calNaturalAdd);
  $('#cal-nl').addEventListener('keydown', (e) => { if (e.key === 'Enter') calNaturalAdd(); });

  const addTodo = async () => {
    const text = $('#todo-input').value.trim();
    if (!text) return;
    const dueVal = $('#todo-due').value;
    await api.todoSave({ text, done: false, due: dueVal ? new Date(dueVal + 'T12:00').getTime() : 0 });
    renderCalendar();
  };
  $('#todo-add-btn').addEventListener('click', addTodo);
  $('#todo-input').addEventListener('keydown', (e) => { if (e.key === 'Enter') addTodo(); });

  drawTodoList(todos);
  drawCalendar(events, todos);
}

function drawTodoList(todos) {
  const wrap = $('#todo-list');
  if (!wrap) return;
  const sorted = [...todos].sort((a, b) =>
    (a.done - b.done) || ((a.due || Infinity) - (b.due || Infinity)) || (b.createdAt - a.createdAt));
  if (!sorted.length) { wrap.innerHTML = `<div class="empty-hint">No tasks yet.</div>`; return; }
  wrap.innerHTML = sorted.map((t) => `
    <div class="todo-item ${t.done ? 'done' : ''}" data-id="${t.id}">
      <input type="checkbox" ${t.done ? 'checked' : ''} data-toggle="${t.id}" />
      <div class="todo-text">${escapeHtml(t.text)}${t.due ? `<span class="todo-due-lbl ${!t.done && t.due < Date.now() ? 'overdue' : ''}">${new Date(t.due).toLocaleDateString()}</span>` : ''}</div>
      <button class="todo-del" data-del="${t.id}" title="Delete">✕</button>
    </div>`).join('');
  $$('[data-toggle]', wrap).forEach((cb) =>
    cb.addEventListener('change', async () => {
      const t = todos.find((x) => x.id === cb.dataset.toggle);
      await api.todoSave({ ...t, done: cb.checked });
      renderCalendar();
    }));
  $$('[data-del]', wrap).forEach((b) =>
    b.addEventListener('click', async () => { await api.todoDelete(b.dataset.del); renderCalendar(); }));
}

function drawCalendar(events, todos = []) {
  const ref = state.calRef;
  const grid = $('#cal-grid');
  const year = ref.getFullYear(), month = ref.getMonth();
  const first = new Date(year, month, 1);
  const startDay = first.getDay();
  const daysInMonth = new Date(year, month + 1, 0).getDate();
  const todayKey = new Date().toDateString();
  const byDay = {};
  for (const ev of events) {
    const d = new Date(ev.date);
    if (d.getFullYear() === year && d.getMonth() === month) (byDay[d.getDate()] = byDay[d.getDate()] || []).push(ev);
  }
  const todoByDay = {};
  for (const t of todos) {
    if (!t.due) continue;
    const d = new Date(t.due);
    if (d.getFullYear() === year && d.getMonth() === month) (todoByDay[d.getDate()] = todoByDay[d.getDate()] || []).push(t);
  }
  const dow = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'].map((d) => `<div class="cal-dow">${d}</div>`).join('');
  let cells = '';
  for (let i = 0; i < startDay; i++) cells += `<div class="cal-cell empty"></div>`;
  for (let day = 1; day <= daysInMonth; day++) {
    const isToday = new Date(year, month, day).toDateString() === todayKey;
    const evs = (byDay[day] || []).sort((a, b) => (a.time || '').localeCompare(b.time || ''));
    const tds = todoByDay[day] || [];
    cells += `<div class="cal-cell ${isToday ? 'today' : ''}" data-day="${day}">
      <div class="cal-day">${day}</div>
      <div class="cal-events">
        ${evs.map((ev) => `<div class="cal-ev" data-id="${ev.id}" title="${escapeAttr(ev.title)}">${ev.time ? `<b>${escapeHtml(ev.time)}</b> ` : ''}${escapeHtml(ev.title)}</div>`).join('')}
        ${tds.map((t) => `<div class="cal-todo ${t.done ? 'done' : ''}" title="${escapeAttr(t.text)}">${t.done ? '✓' : '▢'} ${escapeHtml(t.text)}</div>`).join('')}
      </div>
    </div>`;
  }
  grid.innerHTML = dow + cells;
  $$('.cal-cell:not(.empty)', grid).forEach((c) =>
    c.addEventListener('click', (e) => { if (!e.target.closest('.cal-ev') && !e.target.closest('.cal-todo')) addEventOnDay(Number(c.dataset.day)); }));
  $$('.cal-ev', grid).forEach((el) =>
    el.addEventListener('click', async (e) => {
      e.stopPropagation();
      if (confirm('Delete this event?')) { await api.calDelete(el.dataset.id); renderCalendar(); }
    }));
}

async function addEventOnDay(day) {
  const ref = state.calRef;
  const title = prompt(`New event on ${ref.toLocaleString(undefined, { month: 'short' })} ${day}:`);
  if (!title) return;
  const time = prompt('Time (optional, e.g. 14:30):', '') || '';
  await api.calSave({ title: title.trim(), time: time.trim(), date: new Date(ref.getFullYear(), ref.getMonth(), day, 12).getTime() });
  renderCalendar();
}

async function calNaturalAdd() {
  const text = $('#cal-nl').value.trim();
  if (!text) return;
  if (!state.ollamaOk) return toast('Ollama offline — needed to parse the date.', 'err');
  $('#cal-nl-btn').disabled = true;
  const today = new Date().toISOString().slice(0, 10);
  const res = await api.llmOnce({
    model: defaultModel(),
    messages: [
      { role: 'system', content: `Today is ${today}. Extract a calendar event from the user's text. Respond ONLY with JSON: {"title": string, "date": "YYYY-MM-DD", "time": "HH:MM" or ""}. No prose.` },
      { role: 'user', content: text },
    ],
  });
  $('#cal-nl-btn').disabled = false;
  try {
    const j = JSON.parse((res.content || '').match(/\{[\s\S]*\}/)[0]);
    const d = new Date(j.date + 'T' + (j.time || '12:00'));
    if (isNaN(d.getTime())) throw new Error('bad date');
    await api.calSave({ title: j.title, time: j.time || '', date: d.getTime() });
    $('#cal-nl').value = '';
    state.calRef = new Date(d.getFullYear(), d.getMonth(), 1);
    toast('Event added', 'ok');
    renderCalendar();
  } catch {
    toast("Couldn't parse that — try a clearer date.", 'err');
  }
}

// helper alias used in templates
function escapeHtml(s) { return md.escapeHtml(String(s ?? '')); }

init();
