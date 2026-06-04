// Simple JSON-file persistence layer stored under the app's userData directory.
// Holds settings, conversations, and notes/documents — all local, nothing leaves the machine.
const fs = require('fs');
const path = require('path');

class Store {
  constructor(baseDir) {
    this.baseDir = baseDir;
    this.dirs = {
      root: baseDir,
      workspaces: path.join(baseDir, 'workspaces'),
      conversations: path.join(baseDir, 'conversations'),
      notes: path.join(baseDir, 'notes'),
      events: path.join(baseDir, 'events'),
      quicknotes: path.join(baseDir, 'quicknotes'),
      todos: path.join(baseDir, 'todos'),
    };
    for (const d of Object.values(this.dirs)) {
      fs.mkdirSync(d, { recursive: true });
    }
    this.settingsPath = path.join(baseDir, 'settings.json');
  }

  // ---- low-level helpers ----
  _readJSON(file, fallback) {
    try {
      return JSON.parse(fs.readFileSync(file, 'utf-8'));
    } catch {
      return fallback;
    }
  }

  _writeJSON(file, data) {
    const tmp = file + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(data, null, 2));
    fs.renameSync(tmp, file); // atomic-ish write
  }

  // ---- settings ----
  getSettings() {
    return this._readJSON(this.settingsPath, {
      ollamaUrl: 'http://localhost:11434',
      theme: 'midnight',
      // user-created themes: [{ id, name, dark, vars: { '--bg': '#...', ... } }]
      customThemes: [],
      defaultModel: '',
      // active workspace (chats are organized into named workspaces, each with its own model)
      activeWorkspaceId: '',
      systemPrompt: '',
      embedModel: 'nomic-embed-text',
      useMemory: true,
      agentMaxSteps: 8,
      // email (IMAP/SMTP) — empty until the user configures it
      imapHost: '', imapPort: 993, imapSecure: true,
      smtpHost: '', smtpPort: 587, smtpSecure: false,
      emailUser: '', emailPass: '', emailFrom: '',
      // blind model testing
      blindMode: false, blindStats: {},
      // MCP servers: [{ name, command, args: [], env: {} }]
      mcpServers: [],
      // CalDAV
      caldavUrl: '', caldavUser: '', caldavPass: '',
    });
  }

  setSettings(patch) {
    const next = { ...this.getSettings(), ...patch };
    this._writeJSON(this.settingsPath, next);
    return next;
  }

  // ---- generic collection helpers (conversations / notes) ----
  _list(kind) {
    const dir = this.dirs[kind];
    const items = [];
    for (const f of fs.readdirSync(dir)) {
      if (!f.endsWith('.json')) continue;
      const data = this._readJSON(path.join(dir, f), null);
      if (data) {
        // For list view, omit heavy fields
        const { messages, body, ...meta } = data;
        items.push(meta);
      }
    }
    items.sort((a, b) => (b.updatedAt || 0) - (a.updatedAt || 0));
    return items;
  }

  _get(kind, id) {
    return this._readJSON(path.join(this.dirs[kind], `${id}.json`), null);
  }

  _save(kind, item) {
    if (!item.id) item.id = `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`;
    if (!item.createdAt) item.createdAt = Date.now();
    item.updatedAt = Date.now();
    this._writeJSON(path.join(this.dirs[kind], `${item.id}.json`), item);
    return item;
  }

  _delete(kind, id) {
    const file = path.join(this.dirs[kind], `${id}.json`);
    if (fs.existsSync(file)) fs.unlinkSync(file);
    return true;
  }

  // ---- workspaces ----
  // A workspace groups chats and pins a default model (AnythingLLM-style).
  listWorkspaces() {
    const items = this._list('workspaces');
    // Guarantee at least one workspace exists so the UI always has a home.
    if (!items.length) {
      const w = this.saveWorkspace({ name: 'My Workspace', model: '', systemPrompt: '' });
      return [w];
    }
    return items;
  }
  getWorkspace(id) { return this._get('workspaces', id); }
  saveWorkspace(w) { return this._save('workspaces', w); }
  deleteWorkspace(id) {
    // Remove the workspace and every conversation that lives inside it.
    for (const c of this._list('conversations')) {
      if (c.workspaceId === id) this._delete('conversations', c.id);
    }
    return this._delete('workspaces', id);
  }

  // ---- conversations ----
  // When a workspaceId is given, only that workspace's conversations are returned.
  listConversations(workspaceId) {
    const all = this._list('conversations');
    if (!workspaceId) return all;
    return all.filter((c) => c.workspaceId === workspaceId);
  }
  getConversation(id) { return this._get('conversations', id); }
  saveConversation(c) { return this._save('conversations', c); }
  deleteConversation(id) { return this._delete('conversations', id); }

  // ---- notes / documents ----
  listNotes() { return this._list('notes'); }
  getNote(id) { return this._get('notes', id); }
  saveNote(n) { return this._save('notes', n); }
  deleteNote(id) { return this._delete('notes', id); }

  // ---- calendar events ----
  listEvents() { return this._list('events'); }
  saveEvent(e) { return this._save('events', e); }
  deleteEvent(id) { return this._delete('events', id); }

  // ---- quick notes (plain, Apple-Notes style) ----
  listQuickNotes() { return this._list('quicknotes'); }
  getQuickNote(id) { return this._get('quicknotes', id); }
  saveQuickNote(n) { return this._save('quicknotes', n); }
  deleteQuickNote(id) { return this._delete('quicknotes', id); }

  // ---- todos ----
  listTodos() { return this._list('todos'); }
  saveTodo(t) { return this._save('todos', t); }
  deleteTodo(id) { return this._delete('todos', id); }
}

module.exports = { Store };
