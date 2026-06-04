// Local vector memory (RAG). Stores text + embeddings in a single JSON file and
// does cosine-similarity search in-process. Embeddings come from a local Ollama
// embedding model (default: nomic-embed-text), so nothing leaves the machine.
const fs = require('fs');
const path = require('path');

function cosine(a, b) {
  let dot = 0, na = 0, nb = 0;
  for (let i = 0; i < a.length; i++) {
    dot += a[i] * b[i];
    na += a[i] * a[i];
    nb += b[i] * b[i];
  }
  return na && nb ? dot / (Math.sqrt(na) * Math.sqrt(nb)) : 0;
}

class MemoryStore {
  // embedFn: async (text) => number[]   (provided by main, calls Ollama)
  constructor(filePath, embedFn) {
    this.filePath = filePath;
    this.embedFn = embedFn;
    this.items = this._load();
  }

  _load() {
    try { return JSON.parse(fs.readFileSync(this.filePath, 'utf-8')); }
    catch { return []; }
  }

  _save() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = this.filePath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.items));
    fs.renameSync(tmp, this.filePath);
  }

  // Public list omits the heavy vectors.
  list() {
    return this.items
      .map(({ vec, ...meta }) => meta)
      .sort((a, b) => (b.createdAt || 0) - (a.createdAt || 0));
  }

  async add(text, source = 'manual') {
    text = String(text || '').trim();
    if (!text) throw new Error('Empty memory');
    const vec = await this.embedFn(text);
    const item = {
      id: `${Date.now()}-${Math.random().toString(36).slice(2, 8)}`,
      text,
      source,
      createdAt: Date.now(),
      vec,
    };
    this.items.push(item);
    this._save();
    const { vec: _omit, ...meta } = item;
    return meta;
  }

  delete(id) {
    const before = this.items.length;
    this.items = this.items.filter((i) => i.id !== id);
    if (this.items.length !== before) this._save();
    return true;
  }

  clear() { this.items = []; this._save(); return true; }

  // Returns top-k { id, text, source, score } above an optional threshold.
  async search(query, k = 5, minScore = 0.2) {
    if (!this.items.length) return [];
    const qv = await this.embedFn(String(query));
    return this.items
      .map((i) => ({ id: i.id, text: i.text, source: i.source, score: cosine(qv, i.vec) }))
      .filter((r) => r.score >= minScore)
      .sort((a, b) => b.score - a.score)
      .slice(0, k);
  }
}

// Chunk text into ~maxChars pieces, preferring paragraph boundaries.
function chunkText(text, maxChars = 700) {
  const paras = String(text).split(/\n\s*\n/).map((p) => p.trim()).filter(Boolean);
  const chunks = [];
  let buf = '';
  for (const p of paras) {
    if ((buf + '\n\n' + p).length > maxChars && buf) { chunks.push(buf); buf = p; }
    else buf = buf ? buf + '\n\n' + p : p;
    while (buf.length > maxChars) { chunks.push(buf.slice(0, maxChars)); buf = buf.slice(maxChars); }
  }
  if (buf) chunks.push(buf);
  return chunks;
}

// Document RAG store: indexes documents as embedded chunks keyed by docId so a
// document can be re-indexed (old chunks replaced) without duplication.
class DocStore {
  constructor(filePath, embedFn) {
    this.filePath = filePath;
    this.embedFn = embedFn;
    this.chunks = this._load();
  }
  _load() { try { return JSON.parse(fs.readFileSync(this.filePath, 'utf-8')); } catch { return []; } }
  _save() {
    fs.mkdirSync(path.dirname(this.filePath), { recursive: true });
    const tmp = this.filePath + '.tmp';
    fs.writeFileSync(tmp, JSON.stringify(this.chunks));
    fs.renameSync(tmp, this.filePath);
  }

  async indexDoc(docId, title, text) {
    this.chunks = this.chunks.filter((c) => c.docId !== docId);
    const pieces = chunkText(text);
    for (let i = 0; i < pieces.length; i++) {
      const vec = await this.embedFn(pieces[i]);
      this.chunks.push({ docId, title, idx: i, text: pieces[i], vec, updatedAt: Date.now() });
    }
    this._save();
    return { docId, title, chunks: pieces.length };
  }

  removeDoc(docId) {
    const before = this.chunks.length;
    this.chunks = this.chunks.filter((c) => c.docId !== docId);
    if (this.chunks.length !== before) this._save();
    return true;
  }

  clear() { this.chunks = []; this._save(); return true; }

  // One row per indexed document.
  listDocs() {
    const by = {};
    for (const c of this.chunks) {
      if (!by[c.docId]) by[c.docId] = { docId: c.docId, title: c.title, chunks: 0, updatedAt: 0 };
      by[c.docId].chunks++;
      by[c.docId].updatedAt = Math.max(by[c.docId].updatedAt, c.updatedAt || 0);
    }
    return Object.values(by).sort((a, b) => b.updatedAt - a.updatedAt);
  }

  async search(query, k = 5, minScore = 0.2) {
    if (!this.chunks.length) return [];
    const qv = await this.embedFn(String(query));
    return this.chunks
      .map((c) => ({ docId: c.docId, title: c.title, text: c.text, score: cosine(qv, c.vec) }))
      .filter((r) => r.score >= minScore)
      .sort((a, b) => b.score - a.score)
      .slice(0, k);
  }
}

module.exports = { MemoryStore, DocStore };
