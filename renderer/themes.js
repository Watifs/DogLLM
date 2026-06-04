// themes.js — theme presets + a tiny theming engine for the renderer.
// A theme is just a set of CSS custom-property values applied to <html>.
// Editable base tokens are listed in EDITABLE; a few tokens (accent-dim,
// accent-soft, bg-hover) are derived automatically so users only pick colors
// that matter. Presets and user-made custom themes share the same shape.
(function () {
  // The colours a user can pick in the editor. Order = layout order.
  const EDITABLE = [
    { key: '--bg',         label: 'Background' },
    { key: '--bg-elev',    label: 'Surface' },
    { key: '--bg-elev2',   label: 'Surface (raised)' },
    { key: '--border',     label: 'Border' },
    { key: '--text',       label: 'Text' },
    { key: '--text-dim',   label: 'Text — dim' },
    { key: '--text-faint', label: 'Text — faint' },
    { key: '--accent',     label: 'Accent' },
    { key: '--green',      label: 'Success' },
    { key: '--red',        label: 'Error' },
    { key: '--yellow',     label: 'Warning' },
  ];

  // ---- colour helpers ----
  const clamp = (n) => Math.max(0, Math.min(255, Math.round(n)));
  function parseHex(h) {
    h = String(h || '').replace('#', '').trim();
    if (h.length === 3) h = h.split('').map((c) => c + c).join('');
    return [parseInt(h.slice(0, 2), 16) || 0, parseInt(h.slice(2, 4), 16) || 0, parseInt(h.slice(4, 6), 16) || 0];
  }
  const toHex = (r, g, b) => '#' + [r, g, b].map((x) => clamp(x).toString(16).padStart(2, '0')).join('');
  function darken(hex, amt) { const [r, g, b] = parseHex(hex); return toHex(r * (1 - amt), g * (1 - amt), b * (1 - amt)); }
  function lighten(hex, amt) { const [r, g, b] = parseHex(hex); return toHex(r + (255 - r) * amt, g + (255 - g) * amt, b + (255 - b) * amt); }
  function rgba(hex, a) { const [r, g, b] = parseHex(hex); return `rgba(${r}, ${g}, ${b}, ${a})`; }
  function luminance(hex) { const [r, g, b] = parseHex(hex); return (0.299 * r + 0.587 * g + 0.114 * b) / 255; }
  const isDark = (vars) => luminance(vars['--bg'] || '#000000') < 0.5;

  // Apply a set of token values to the document, deriving the rest.
  function applyVars(vars, dark) {
    const root = document.documentElement;
    EDITABLE.forEach(({ key }) => { if (vars[key]) root.style.setProperty(key, vars[key]); });

    const accent = vars['--accent'] || '#7c6cff';
    root.style.setProperty('--accent-dim', vars['--accent-dim'] || darken(accent, 0.18));
    root.style.setProperty('--accent-soft', vars['--accent-soft'] || rgba(accent, 0.14));

    const elev2 = vars['--bg-elev2'];
    if (elev2) root.style.setProperty('--bg-hover', vars['--bg-hover'] || (dark ? lighten(elev2, 0.08) : darken(elev2, 0.05)));

    const radius = vars['--radius'] != null ? vars['--radius'] : 10;
    root.style.setProperty('--radius', typeof radius === 'number' ? radius + 'px' : radius);
    root.style.setProperty('color-scheme', dark === false ? 'light' : 'dark');
  }

  // ---- built-in presets ----
  const PRESETS = [
    { id: 'midnight', name: 'Midnight', dark: true, vars: {
      '--bg': '#16161e', '--bg-elev': '#1c1c27', '--bg-elev2': '#23232f', '--border': '#2e2e3e',
      '--text': '#e6e6ef', '--text-dim': '#9a9ab0', '--text-faint': '#6b6b80',
      '--accent': '#7c6cff', '--green': '#36d399', '--red': '#f87272', '--yellow': '#fbbd23' } },
    { id: 'light', name: 'Daylight', dark: false, vars: {
      '--bg': '#ffffff', '--bg-elev': '#f5f5f7', '--bg-elev2': '#ececf1', '--border': '#d9d9e0',
      '--text': '#1c1c27', '--text-dim': '#55556a', '--text-faint': '#8a8a9a',
      '--accent': '#6b5cff', '--green': '#16a34a', '--red': '#dc2626', '--yellow': '#d97706' } },
    { id: 'nord', name: 'Nord', dark: true, vars: {
      '--bg': '#2e3440', '--bg-elev': '#3b4252', '--bg-elev2': '#434c5e', '--border': '#4c566a',
      '--text': '#eceff4', '--text-dim': '#d8dee9', '--text-faint': '#9aa3b2',
      '--accent': '#88c0d0', '--green': '#a3be8c', '--red': '#bf616a', '--yellow': '#ebcb8b' } },
    { id: 'dracula', name: 'Dracula', dark: true, vars: {
      '--bg': '#282a36', '--bg-elev': '#2f313f', '--bg-elev2': '#383a4a', '--border': '#44475a',
      '--text': '#f8f8f2', '--text-dim': '#bdc0cf', '--text-faint': '#8a8da0',
      '--accent': '#bd93f9', '--green': '#50fa7b', '--red': '#ff5555', '--yellow': '#f1fa8c' } },
    { id: 'solarized-dark', name: 'Solarized Dark', dark: true, vars: {
      '--bg': '#002b36', '--bg-elev': '#073642', '--bg-elev2': '#0b3c4a', '--border': '#194e5a',
      '--text': '#eee8d5', '--text-dim': '#93a1a1', '--text-faint': '#657b83',
      '--accent': '#268bd2', '--green': '#859900', '--red': '#dc322f', '--yellow': '#b58900' } },
    { id: 'solarized-light', name: 'Solarized Light', dark: false, vars: {
      '--bg': '#fdf6e3', '--bg-elev': '#eee8d5', '--bg-elev2': '#e4ddc8', '--border': '#d3cbb3',
      '--text': '#073642', '--text-dim': '#586e75', '--text-faint': '#93a1a1',
      '--accent': '#268bd2', '--green': '#859900', '--red': '#dc322f', '--yellow': '#b58900' } },
    { id: 'gruvbox', name: 'Gruvbox', dark: true, vars: {
      '--bg': '#282828', '--bg-elev': '#32302f', '--bg-elev2': '#3c3836', '--border': '#504945',
      '--text': '#ebdbb2', '--text-dim': '#bdae93', '--text-faint': '#928374',
      '--accent': '#fabd2f', '--green': '#b8bb26', '--red': '#fb4934', '--yellow': '#fe8019' } },
    { id: 'rose-pine', name: 'Rosé Pine', dark: true, vars: {
      '--bg': '#191724', '--bg-elev': '#1f1d2e', '--bg-elev2': '#26233a', '--border': '#403d52',
      '--text': '#e0def4', '--text-dim': '#c4c1e0', '--text-faint': '#908caa',
      '--accent': '#ebbcba', '--green': '#9ccfd8', '--red': '#eb6f92', '--yellow': '#f6c177' } },
    { id: 'forest', name: 'Forest', dark: true, vars: {
      '--bg': '#0f1a14', '--bg-elev': '#15241c', '--bg-elev2': '#1c3026', '--border': '#2a4636',
      '--text': '#e3f0e8', '--text-dim': '#9cbcaa', '--text-faint': '#6f8c7c',
      '--accent': '#3fbf7f', '--green': '#5fd99a', '--red': '#e06c75', '--yellow': '#e5c07b' } },
    { id: 'ocean', name: 'Ocean', dark: true, vars: {
      '--bg': '#0d1b2a', '--bg-elev': '#142536', '--bg-elev2': '#1b3147', '--border': '#294763',
      '--text': '#e0ecf5', '--text-dim': '#9fb6ca', '--text-faint': '#6d8499',
      '--accent': '#4ea8de', '--green': '#4cd4b0', '--red': '#ef6f6f', '--yellow': '#f2c14e' } },
    { id: 'mono', name: 'Mono', dark: true, vars: {
      '--bg': '#101012', '--bg-elev': '#18181b', '--bg-elev2': '#212126', '--border': '#323238',
      '--text': '#ededed', '--text-dim': '#a0a0a6', '--text-faint': '#6a6a70',
      '--accent': '#d4d4d8', '--green': '#7dd3a0', '--red': '#e88', '--yellow': '#e6c07b' } },
  ];

  // Resolve the active theme object for the given settings.
  function resolve(settings) {
    let id = (settings && settings.theme) || 'midnight';
    if (id === 'dark') id = 'midnight';
    if (id === 'light' && !PRESETS.some((p) => p.id === 'light')) id = 'light';
    const custom = ((settings && settings.customThemes) || []).find((t) => t.id === id);
    if (custom) return { id: custom.id, name: custom.name, vars: custom.vars, dark: custom.dark !== false, custom: true };
    const p = PRESETS.find((t) => t.id === id) || PRESETS[0];
    return { id: p.id, name: p.name, vars: p.vars, dark: p.dark, custom: false };
  }

  // Resolve + apply in one step. Returns the active theme.
  function apply(settings) {
    const a = resolve(settings);
    applyVars(a.vars, a.dark);
    return a;
  }

  window.Themes = { EDITABLE, PRESETS, applyVars, resolve, apply, isDark, helpers: { darken, lighten, rgba } };
})();
