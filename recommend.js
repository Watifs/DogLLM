// recommend.js — hardware detection (GPU/VRAM) + a curated Ollama model catalog
// ranked by how well each model fits the user's machine.
//
// Inspired by "odysseus": given the user's CPU/RAM/GPU, recommend local LLMs
// ordered from most compatible (runs fast / great) to least (won't fit).

const os = require('os');
const { execFile } = require('child_process');

// Run a command and resolve its stdout as text, or '' on any failure.
function execText(cmd, args, timeout = 4000) {
  return new Promise((resolve) => {
    try {
      execFile(cmd, args, { timeout, windowsHide: true }, (err, stdout) =>
        resolve(err ? '' : String(stdout || '')));
    } catch {
      resolve('');
    }
  });
}

let _gpuCache = null;

// Best-effort GPU + VRAM detection across NVIDIA / Windows / macOS.
async function detectGpu() {
  if (_gpuCache) return _gpuCache;
  let gpu = '';
  let vramGB = 0;
  let vendor = '';
  let unifiedMemory = false;

  // 1) NVIDIA — exact VRAM via nvidia-smi (the common case for local LLMs).
  const smi = await execText('nvidia-smi', ['--query-gpu=name,memory.total', '--format=csv,noheader,nounits']);
  const smiLine = smi.split(/\r?\n/).map((s) => s.trim()).filter(Boolean)[0];
  if (smiLine) {
    const [name, mib] = smiLine.split(',').map((s) => s.trim());
    const v = parseFloat(mib);
    if (name) {
      gpu = name;
      vendor = 'nvidia';
      if (isFinite(v)) vramGB = Math.round((v / 1024) * 10) / 10;
    }
  }

  // 2) Windows fallback — WMI. Note: AdapterRAM is a 32-bit field that caps at
  // ~4 GB (4294967295) for larger cards, so treat that bogus value as unknown.
  if (!gpu && process.platform === 'win32') {
    const out = await execText('powershell', ['-NoProfile', '-NonInteractive', '-Command',
      'Get-CimInstance Win32_VideoController | Sort-Object AdapterRAM -Descending | Select-Object -First 1 | ForEach-Object { "$($_.Name)|$($_.AdapterRAM)" }']);
    const [name, ram] = out.trim().split('|');
    if (name && name.trim()) {
      gpu = name.trim();
      vendor = /nvidia|geforce|rtx|gtx|quadro/i.test(gpu) ? 'nvidia'
        : /radeon|amd/i.test(gpu) ? 'amd'
        : /intel|uhd|iris/i.test(gpu) ? 'intel' : '';
      const bytes = parseFloat(ram);
      if (isFinite(bytes) && bytes > 0 && bytes < 4294967295) {
        vramGB = Math.round((bytes / 1024 ** 3) * 10) / 10;
      }
    }
  }

  // 3) macOS — Apple Silicon shares system RAM with the GPU (unified memory).
  if (!gpu && process.platform === 'darwin') {
    const out = await execText('system_profiler', ['SPDisplaysDataType']);
    const m = out.match(/Chipset Model:\s*(.+)/);
    if (m) gpu = m[1].trim();
    if (/Apple/i.test(out) || !gpu) {
      vendor = 'apple';
      unifiedMemory = true;
      // Roughly two-thirds of unified memory is usable by the GPU.
      vramGB = Math.round((os.totalmem() / 1024 ** 3) * 0.66);
      if (!gpu) gpu = 'Apple GPU (unified memory)';
    }
  }

  _gpuCache = { gpu, vramGB, gpuVendor: vendor, unifiedMemory };
  return _gpuCache;
}

// Full hardware snapshot used by both the UI and the recommendation engine.
async function getHardware() {
  const mem = os.totalmem() / 1024 ** 3;
  const g = await detectGpu();
  return {
    platform: process.platform,
    arch: process.arch,
    cpu: os.cpus()[0]?.model?.trim() || 'Unknown CPU',
    cores: os.cpus().length,
    totalRamGB: Math.round(mem * 10) / 10,
    gpu: g.gpu,
    vramGB: g.vramGB,
    gpuVendor: g.gpuVendor,
    unifiedMemory: g.unifiedMemory,
  };
}

// Curated set of popular Ollama models. `ramGB` is a realistic minimum to run
// the default (≈Q4) quant at a usable context; `sizeGB` is the download size.
const CATALOG = [
  { name: 'qwen2.5:0.5b',    params: 0.5, sizeGB: 0.4,  ramGB: 1.5, category: 'Tiny',      blurb: 'Ultra-light — runs on almost anything.' },
  { name: 'llama3.2:1b',     params: 1,   sizeGB: 1.3,  ramGB: 2.5, category: 'Tiny',      blurb: 'Tiny Llama, great for quick chat on low-end machines.' },
  { name: 'gemma2:2b',       params: 2,   sizeGB: 1.6,  ramGB: 3,   category: 'Small',     blurb: "Google's compact model, strong for its size." },
  { name: 'llama3.2:3b',     params: 3,   sizeGB: 2.0,  ramGB: 4,   category: 'Small',     blurb: 'Well-rounded small model for everyday tasks.' },
  { name: 'phi3.5',          params: 3.8, sizeGB: 2.2,  ramGB: 4.5, category: 'Small',     blurb: 'Microsoft Phi-3.5 — punches above its weight on reasoning.' },
  { name: 'mistral',         params: 7,   sizeGB: 4.1,  ramGB: 6.5, category: 'Medium',    blurb: 'Fast, capable 7B classic.' },
  { name: 'qwen2.5:7b',      params: 7,   sizeGB: 4.7,  ramGB: 7,   category: 'Medium',    blurb: 'Excellent all-round 7B — strong at coding & multilingual.' },
  { name: 'llama3.1:8b',     params: 8,   sizeGB: 4.7,  ramGB: 8,   category: 'Medium',    blurb: "Meta's flagship 8B — great general assistant." },
  { name: 'deepseek-r1:8b',  params: 8,   sizeGB: 4.9,  ramGB: 8,   category: 'Reasoning', blurb: 'Distilled reasoning model with visible thinking.' },
  { name: 'gemma2:9b',       params: 9,   sizeGB: 5.4,  ramGB: 9,   category: 'Medium',    blurb: 'Larger Gemma, noticeably more capable than 2B.' },
  { name: 'qwen2.5:14b',     params: 14,  sizeGB: 9,    ramGB: 12,  category: 'Large',     blurb: 'Strong mid-large model, very good at code.' },
  { name: 'deepseek-r1:14b', params: 14,  sizeGB: 9,    ramGB: 12,  category: 'Reasoning', blurb: 'Deeper reasoning at 14B.' },
  { name: 'gemma2:27b',      params: 27,  sizeGB: 16,   ramGB: 22,  category: 'Large',     blurb: 'High-quality 27B for capable machines.' },
  { name: 'qwen2.5:32b',     params: 32,  sizeGB: 20,   ramGB: 26,  category: 'X-Large',   blurb: 'Near-frontier open model — needs a beefy rig.' },
  { name: 'deepseek-r1:32b', params: 32,  sizeGB: 20,   ramGB: 26,  category: 'Reasoning', blurb: 'Top-tier open reasoning at 32B.' },
  { name: 'llama3.1:70b',    params: 70,  sizeGB: 40,   ramGB: 48,  category: 'X-Large',   blurb: 'Workstation-class 70B. Slow without lots of VRAM.' },
  { name: 'nomic-embed-text', params: 0.1, sizeGB: 0.27, ramGB: 1,  category: 'Embedding', embedding: true, blurb: 'Embeddings for memory/RAG — pull this so search works.' },
];

const VERDICT_LABELS = {
  gpu: 'Runs fast on your GPU',
  great: 'Runs great',
  ok: 'Runs OK (CPU)',
  tight: 'Tight fit — may be slow',
  no: "Won't fit",
};

// Rank the catalog for a given hardware snapshot, most → least compatible.
function rankModels(hw) {
  const totalRam = hw.totalRamGB || 0;
  // Unified-memory GPUs (Apple) share system RAM, so don't double-count it.
  const vram = hw.unifiedMemory ? 0 : (hw.vramGB || 0);
  const usableRam = Math.max(1, totalRam - 2); // leave ~2 GB for the OS

  const recommendations = CATALOG.filter((m) => !m.embedding).map((m) => {
    const fitsGpu = vram > 0 && vram >= m.ramGB;
    let verdict;
    let base;
    if (fitsGpu) { verdict = 'gpu'; base = 1000; }
    else if (m.ramGB <= usableRam * 0.7) { verdict = 'great'; base = 800; }
    else if (m.ramGB <= usableRam) { verdict = 'ok'; base = 600; }
    else if (m.ramGB <= totalRam) { verdict = 'tight'; base = 200; }
    else { verdict = 'no'; base = 0; }
    return { ...m, verdict, fitsGpu, label: VERDICT_LABELS[verdict], score: base + m.params };
  }).sort((a, b) => b.score - a.score);

  // Best pick = the most capable model that still runs *well*. Prefer fast tiers
  // (GPU / great) by capability, only falling back to slower tiers if needed.
  const byParams = (a, b) => b.params - a.params;
  const tiers = [
    recommendations.filter((r) => r.verdict === 'gpu' || r.verdict === 'great'),
    recommendations.filter((r) => r.verdict === 'ok'),
    recommendations.filter((r) => r.verdict === 'tight'),
  ];
  const bestTier = tiers.find((t) => t.length) || [];
  const bestPick = bestTier.sort(byParams)[0] || null;

  return {
    recommendations,
    bestPick: bestPick ? bestPick.name : null,
    embeddingModel: CATALOG.find((m) => m.embedding) || null,
  };
}

module.exports = { getHardware, detectGpu, rankModels, CATALOG, VERDICT_LABELS };
