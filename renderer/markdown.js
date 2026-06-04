// Tiny, dependency-free Markdown -> HTML renderer with HTML-escaping.
// Good enough for chat & note previews; keeps the app fully offline.
(function () {
  function escapeHtml(s) {
    return s
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function inline(text) {
    let t = escapeHtml(text);
    // inline code
    t = t.replace(/`([^`]+)`/g, (_, c) => `<code>${c}</code>`);
    // bold + italic
    t = t.replace(/\*\*([^*]+)\*\*/g, '<strong>$1</strong>');
    t = t.replace(/(^|[^*])\*([^*]+)\*/g, '$1<em>$2</em>');
    t = t.replace(/__([^_]+)__/g, '<strong>$1</strong>');
    // links [text](url)  — only http/https
    t = t.replace(/\[([^\]]+)\]\((https?:\/\/[^\s)]+)\)/g,
      (_, txt, url) => `<a href="${url}" target="_blank" rel="noreferrer">${txt}</a>`);
    return t;
  }

  function render(md) {
    if (!md) return '';
    const lines = md.replace(/\r\n/g, '\n').split('\n');
    let html = '';
    let i = 0;
    let listType = null; // 'ul' | 'ol'

    const closeList = () => { if (listType) { html += `</${listType}>`; listType = null; } };

    while (i < lines.length) {
      let line = lines[i];

      // fenced code block
      const fence = line.match(/^```(\w+)?\s*$/);
      if (fence) {
        closeList();
        const lang = fence[1] || '';
        const buf = [];
        i++;
        while (i < lines.length && !/^```\s*$/.test(lines[i])) { buf.push(lines[i]); i++; }
        i++; // skip closing fence
        html += `<pre data-lang="${lang}"><button class="copy-btn">copy</button><code>${escapeHtml(buf.join('\n'))}</code></pre>`;
        continue;
      }

      // headings
      const h = line.match(/^(#{1,6})\s+(.*)$/);
      if (h) { closeList(); html += `<h${h[1].length}>${inline(h[2])}</h${h[1].length}>`; i++; continue; }

      // horizontal rule
      if (/^(-{3,}|\*{3,})\s*$/.test(line)) { closeList(); html += '<hr />'; i++; continue; }

      // blockquote
      if (/^>\s?/.test(line)) {
        closeList();
        const buf = [];
        while (i < lines.length && /^>\s?/.test(lines[i])) { buf.push(lines[i].replace(/^>\s?/, '')); i++; }
        html += `<blockquote>${inline(buf.join(' '))}</blockquote>`;
        continue;
      }

      // unordered list
      if (/^\s*[-*+]\s+/.test(line)) {
        if (listType !== 'ul') { closeList(); html += '<ul>'; listType = 'ul'; }
        html += `<li>${inline(line.replace(/^\s*[-*+]\s+/, ''))}</li>`;
        i++; continue;
      }
      // ordered list
      if (/^\s*\d+\.\s+/.test(line)) {
        if (listType !== 'ol') { closeList(); html += '<ol>'; listType = 'ol'; }
        html += `<li>${inline(line.replace(/^\s*\d+\.\s+/, ''))}</li>`;
        i++; continue;
      }

      // blank line
      if (/^\s*$/.test(line)) { closeList(); i++; continue; }

      // paragraph (gather consecutive non-blank, non-special lines)
      closeList();
      const buf = [line];
      i++;
      while (i < lines.length && !/^\s*$/.test(lines[i]) && !/^(#{1,6}\s|```|>|\s*[-*+]\s|\s*\d+\.\s|-{3,}|\*{3,})/.test(lines[i])) {
        buf.push(lines[i]); i++;
      }
      html += `<p>${inline(buf.join(' '))}</p>`;
    }
    closeList();
    return html;
  }

  window.md = { render, escapeHtml };
})();
