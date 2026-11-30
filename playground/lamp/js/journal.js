/* 灯下 · 手帐 tab
 * 选书 → 自动摘录（最多 6 条）→ 四种底纸 → 12 个贴纸。
 * 底纸与贴纸位置保存在 IndexedDB 的 assets 里，键名 journal:<bookId>。
 */
(function (global) {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const STICKERS = ['✨', '🌙', '🍃', '☕', '🌿', '📖', '💜', '🕯️', '🌸', '🍂', '🐈', '⭐'];

  const PAPERS = [
    { id: 'lines', label: '横线', color: '#fbf6e8', ink: '#322e26', sub: '#8d8574', accent: '#6d4aff', texture: 'lines' },
    { id: 'grid', label: '方格', color: '#fdfaf1', ink: '#322e26', sub: '#8d8574', accent: '#6d4aff', texture: 'grid' },
    { id: 'plain', label: '米黄', color: '#f4e9cf', ink: '#3a3327', sub: '#8d8574', accent: '#7a5a2c', texture: 'none' },
    { id: 'kraft', label: '牛皮', color: '#d8c3a0', ink: '#3f3122', sub: '#7d6849', accent: '#8a5a24', texture: 'none' }
  ];

  const state = {
    book: null,
    books: [],
    notes: [],
    memories: [],
    entries: [],
    paper: 'lines',
    stickers: [],
    selected: null,
    seq: 0,
    history: [],
    saveTimer: null
  };

  function layoutKey(bookId) {
    return 'journal:' + bookId;
  }

  /* ---------- 挂载 / 选书 ---------- */

  async function mount() {
    let books = [];
    try {
      books = await Store.listBooks();
    } catch (err) {
      App.toast('书架读取失败：' + ((err && err.message) || String(err)));
    }
    state.books = books;
    const select = $('journal-book');
    select.innerHTML = '';
    books.forEach((book) => {
      const option = document.createElement('option');
      option.value = book.id;
      option.textContent = book.title;
      select.appendChild(option);
    });
    $('journal-book').disabled = !books.length;
    $('btn-journal-export').disabled = !books.length;
    $('journal-empty').hidden = books.length > 0;
    $('journal-paper').hidden = !books.length;
    $('paper-switch').hidden = !books.length;
    $('sticker-tray').hidden = !books.length;
    $('journal-actions').hidden = !books.length;
    if (!books.length) {
      $('sticker-controls').hidden = true;
      state.book = null;
      return;
    }
    const wanted = App.journalBookId && books.some((b) => b.id === App.journalBookId)
      ? App.journalBookId
      : books[0].id;
    await mountBook(wanted);
  }

  async function mountBook(bookId) {
    const book = await Store.getBook(bookId);
    if (!book) {
      App.toast('这本书找不到了');
      return;
    }
    state.book = book;
    App.journalBookId = bookId;
    $('journal-book').value = bookId;
    state.notes = await Store.listNotes(bookId);
    state.memories = await Store.listMemories(bookId);
    state.entries = collectEntries();

    const layout = await loadLayout(bookId);
    state.paper = layout.paper || 'lines';
    state.stickers = (layout.stickers || []).map((sticker, index) => Object.assign({}, sticker, {
      id: sticker.id || 's' + (index + 1)
    }));
    state.seq = state.stickers.length;
    state.selected = null;
    state.history = [];
    updateUndoButton();
    $('journal-layers').hidden = true;
    $('btn-journal-layers').setAttribute('aria-expanded', 'false');

    $('journal-paper').className = 'journal-paper paper-' + state.paper;
    renderPaper();
    renderPaperSwitch();
    renderTray();
    renderStickerLayer();
    renderLayerPanel();
    $('sticker-controls').hidden = true;
  }

  async function open(bookId) {
    App.journalBookId = bookId;
    App.showTab('journal');
  }

  /* ---------- 布局存取 ---------- */

  async function loadLayout(bookId) {
    try {
      const record = await Store.getAsset(layoutKey(bookId));
      if (!record || !record.blob) return { paper: 'lines', stickers: [] };
      const text = await record.blob.text();
      const data = JSON.parse(text || '{}');
      return {
        paper: data.paper || 'lines',
        stickers: Array.isArray(data.stickers) ? data.stickers : []
      };
    } catch (err) {
      return { paper: 'lines', stickers: [] };
    }
  }

  function pushHistory() {
    state.history.push({
      paper: state.paper,
      stickers: state.stickers.map((sticker) => Object.assign({}, sticker))
    });
    if (state.history.length > 30) state.history.shift();
    updateUndoButton();
  }

  function updateUndoButton() {
    const button = $('btn-journal-undo');
    if (button) button.disabled = !state.history.length;
  }

  function undo() {
    const previous = state.history.pop();
    if (!previous) return;
    state.paper = previous.paper;
    state.stickers = previous.stickers.map((sticker) => Object.assign({}, sticker));
    state.selected = null;
    $('journal-paper').className = 'journal-paper paper-' + state.paper;
    renderPaperSwitch();
    renderStickerLayer();
    renderLayerPanel();
    select(null);
    updateUndoButton();
    saveLayoutSoon();
  }

  function saveLayoutSoon() {
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(saveLayoutNow, 350);
  }

  async function saveLayoutNow() {
    if (!state.book) return;
    try {
      const payload = JSON.stringify({
        paper: state.paper,
        stickers: state.stickers,
        savedAt: Date.now()
      });
      const blob = new Blob([payload], { type: 'application/json' });
      await Store.putAsset(layoutKey(state.book.id), blob, { name: '手帐布局', type: 'application/json' });
    } catch (err) {
      /* 布局保存失败不打断操作，下次操作会再试 */
    }
  }

  /* ---------- 自动摘录（批注 + 金句，最多 6 条） ---------- */

  function collectEntries() {
    const items = [];
    state.memories.forEach((m) => {
      if ((m.quote || '').trim() || (m.thought || '').trim()) {
        items.push({
          kind: 'quote',
          text: (m.quote || '').trim(),
          sub: (m.thought || '').trim(),
          at: m.createdAt || 0,
          style: 'review'
        });
      }
    });
    state.notes.forEach((n) => {
      if ((n.body || '').trim()) {
        items.push({
          kind: 'note',
          text: (n.body || '').trim(),
          sub: (n.quote || '').trim(),
          at: n.createdAt || 0,
          style: n.style || (n.type === 'ai' ? 'review' : 'thought'),
          ai: n.type === 'ai'
        });
      }
    });
    return items.sort((a, b) => b.at - a.at).slice(0, 6);
  }

  /* ---------- 纸面 ---------- */

  function renderPaper() {
    const book = state.book;
    const box = $('journal-inner');
    box.innerHTML = '';
    if (!book) return;
    const total = book.pages ? book.pages.length : 0;
    const readTo = Math.min(total, (book.lastPageIdx || 0) + 1);

    const title = document.createElement('h2');
    title.className = 'j-title';
    title.textContent = book.title;

    const date = document.createElement('div');
    date.className = 'j-date';
    const now = new Date();
    date.textContent =
      now.getFullYear() + ' · ' + String(now.getMonth() + 1).padStart(2, '0') + ' · ' + String(now.getDate()).padStart(2, '0');

    const stats = document.createElement('div');
    stats.className = 'j-stats';
    [
      [readTo, '读到第几页'],
      [total, '全书页数'],
      [state.memories.length, '金句'],
      [state.notes.length, '批注']
    ].forEach(([value, label]) => {
      const item = document.createElement('div');
      item.className = 'j-stat';
      const b = document.createElement('b');
      b.textContent = String(value);
      const span = document.createElement('span');
      span.textContent = label;
      item.appendChild(b);
      item.appendChild(span);
      stats.appendChild(item);
    });

    box.appendChild(title);
    box.appendChild(date);
    box.appendChild(stats);

    const section = document.createElement('div');
    section.className = 'j-section';
    const label = document.createElement('div');
    label.className = 'j-label';
    label.textContent = '摘录';
    section.appendChild(label);

    if (!state.entries.length) {
      const empty = document.createElement('div');
      empty.className = 'j-empty';
      empty.textContent = '还没有摘录。读到好句子，选中它，点「收藏金句」或者写一条批注。';
      section.appendChild(empty);
    } else {
      const labels = { thought: '随手记', review: '赏析', question: '疑问' };
      state.entries.forEach((entry, index) => {
        const card = document.createElement('div');
        card.className = 'j-card ' + (entry.kind === 'quote' ? 'j-card-quote' : 'j-card-note');
        if (entry.kind === 'note') card.classList.add('style-' + (entry.style || 'thought'));
        if (index % 2 === 1) card.classList.add('tilt');

        if (entry.kind === 'quote') {
          const mark = document.createElement('span');
          mark.className = 'j-card-mark';
          mark.textContent = '「';
          const text = document.createElement('div');
          text.className = 'j-card-text';
          text.textContent = entry.text || entry.sub;
          card.appendChild(mark);
          card.appendChild(text);
          if (entry.sub) {
            const thought = document.createElement('div');
            thought.className = 'j-card-sub';
            thought.textContent = entry.sub;
            card.appendChild(thought);
          }
        } else {
          const head = document.createElement('div');
          head.className = 'j-card-head';
          const badge = document.createElement('b');
          badge.textContent = labels[entry.style] || '随手记';
          head.appendChild(badge);
          if (entry.ai) {
            const ai = document.createElement('em');
            ai.textContent = 'AI 写的';
            head.appendChild(ai);
          }
          const text = document.createElement('div');
          text.className = 'j-card-text';
          text.textContent = entry.text;
          card.appendChild(head);
          card.appendChild(text);
          if (entry.sub) {
            const ref = document.createElement('div');
            ref.className = 'j-card-ref';
            ref.textContent = '「' + entry.sub + '」';
            card.appendChild(ref);
          }
        }
        section.appendChild(card);
      });
    }
    box.appendChild(section);
  }

  /* ---------- 底纸切换 ---------- */

  function renderPaperSwitch() {
    const wrap = $('paper-switch');
    wrap.innerHTML = '';
    PAPERS.forEach((paper) => {
      const btn = document.createElement('button');
      btn.className = state.paper === paper.id ? 'on' : '';
      const dot = document.createElement('span');
      dot.className = 'dot';
      dot.style.background = paper.color;
      btn.appendChild(dot);
      btn.appendChild(document.createTextNode(paper.label));
      btn.addEventListener('click', () => {
        if (state.paper === paper.id) return;
        pushHistory();
        state.paper = paper.id;
        $('journal-paper').className = 'journal-paper paper-' + paper.id;
        renderPaperSwitch();
        saveLayoutSoon();
      });
      wrap.appendChild(btn);
    });
  }

  /* ---------- 贴纸 ---------- */

  function renderTray() {
    const tray = $('sticker-tray');
    if (tray.childElementCount) return;
    tray.innerHTML = '';
    STICKERS.forEach((emoji) => {
      const btn = document.createElement('button');
      btn.textContent = emoji;
      btn.addEventListener('click', () => addSticker(emoji));
      tray.appendChild(btn);
    });
  }

  function renderStickerLayer() {
    const layer = $('sticker-layer');
    layer.innerHTML = '';
    state.stickers.forEach((sticker) => {
      layer.appendChild(createStickerEl(sticker));
    });
  }

  function renderLayerPanel() {
    const panel = $('journal-layers');
    if (!panel) return;
    panel.innerHTML = '';
    if (!state.stickers.length) {
      const empty = document.createElement('p');
      empty.className = 'journal-layers-empty';
      empty.textContent = '还没有贴纸。先从下方贴纸栏添加一枚。';
      panel.appendChild(empty);
      return;
    }
    state.stickers.slice().reverse().forEach((sticker, reverseIndex) => {
      const index = state.stickers.length - 1 - reverseIndex;
      const row = document.createElement('div');
      row.className = 'journal-layer-row' + (state.selected === sticker.id ? ' selected' : '');
      const choose = document.createElement('button');
      choose.type = 'button';
      choose.className = 'journal-layer-name';
      choose.dataset.layerSelect = sticker.id;
      choose.textContent = sticker.emoji + ' 贴纸 ' + (index + 1);
      const up = document.createElement('button');
      up.type = 'button';
      up.textContent = '上移';
      up.dataset.layerMove = 'up';
      up.dataset.id = sticker.id;
      up.disabled = index === state.stickers.length - 1;
      const down = document.createElement('button');
      down.type = 'button';
      down.textContent = '下移';
      down.dataset.layerMove = 'down';
      down.dataset.id = sticker.id;
      down.disabled = index === 0;
      row.append(choose, up, down);
      panel.appendChild(row);
    });
  }

  function moveLayer(id, direction) {
    const index = state.stickers.findIndex((item) => item.id === id);
    const target = direction === 'up' ? index + 1 : index - 1;
    if (index < 0 || target < 0 || target >= state.stickers.length) return;
    pushHistory();
    const items = state.stickers.slice();
    const current = items[index];
    items[index] = items[target];
    items[target] = current;
    state.stickers = items;
    renderStickerLayer();
    select(id);
    renderLayerPanel();
    saveLayoutSoon();
  }

  function addSticker(emoji) {
    if (!state.book) return;
    const paper = $('journal-paper');
    const rect = paper.getBoundingClientRect();
    pushHistory();
    state.seq += 1;
    const sticker = {
      id: 's' + Date.now().toString(36) + state.seq,
      emoji: emoji,
      x: Math.max(8, rect.width / 2 - 20 + (Math.random() * 80 - 40)),
      y: Math.max(8, rect.height * 0.35 + (Math.random() * 120 - 60)),
      scale: 1,
      rotate: Math.round(Math.random() * 24 - 12)
    };
    state.stickers.push(sticker);
    $('sticker-layer').appendChild(createStickerEl(sticker));
    select(sticker.id);
    renderLayerPanel();
    saveLayoutSoon();
  }

  function createStickerEl(sticker) {
    const el = document.createElement('div');
    el.className = 'sticker';
    el.dataset.id = sticker.id;
    el.textContent = sticker.emoji;
    applyStickerStyle(sticker, el);
    bindStickerDrag(el, sticker);
    return el;
  }

  function applyStickerStyle(sticker, el) {
    const node = el || document.querySelector('.sticker[data-id="' + sticker.id + '"]');
    if (!node) return;
    node.style.left = sticker.x + 'px';
    node.style.top = sticker.y + 'px';
    node.style.transform = 'rotate(' + sticker.rotate + 'deg) scale(' + sticker.scale + ')';
  }

  function bindStickerDrag(el, sticker) {
    let dragging = null;

    el.addEventListener('pointerdown', (e) => {
      e.preventDefault();
      e.stopPropagation();
      select(sticker.id);
      try {
        el.setPointerCapture(e.pointerId);
      } catch (err) {
        /* 合成事件或旧浏览器不支持捕获时忽略 */
      }
      dragging = { x0: e.clientX, y0: e.clientY, sx: sticker.x, sy: sticker.y, recorded: false };
    });

    el.addEventListener('pointermove', (e) => {
      if (!dragging) return;
      if (!dragging.recorded) {
        pushHistory();
        dragging.recorded = true;
      }
      const paper = $('journal-paper');
      const maxX = paper.clientWidth - 24;
      const maxY = paper.clientHeight - 24;
      sticker.x = Math.max(0, Math.min(maxX, dragging.sx + (e.clientX - dragging.x0)));
      sticker.y = Math.max(0, Math.min(maxY, dragging.sy + (e.clientY - dragging.y0)));
      applyStickerStyle(sticker, el);
    });

    const stop = () => {
      if (!dragging) return;
      const changed = dragging.recorded;
      dragging = null;
      if (changed) {
        renderLayerPanel();
        saveLayoutSoon();
      }
    };
    el.addEventListener('pointerup', stop);
    el.addEventListener('pointercancel', stop);
  }

  function select(id) {
    state.selected = id;
    document.querySelectorAll('.sticker').forEach((el) => {
      el.classList.toggle('sel', el.dataset.id === id);
    });
    $('sticker-controls').hidden = !id;
    renderLayerPanel();
  }

  function selectedSticker() {
    return state.stickers.find((s) => s.id === state.selected) || null;
  }

  /* ---------- 事件 ---------- */

  function bind() {
    const exportBtn = $('btn-journal-export');
    if (!exportBtn) return;

    $('journal-book').addEventListener('change', async (e) => {
      await saveLayoutNow();
      await mountBook(e.target.value);
    });
    exportBtn.addEventListener('click', exportPng);

    $('btn-journal-undo').addEventListener('click', undo);
    $('btn-journal-layers').addEventListener('click', () => {
      const panel = $('journal-layers');
      panel.hidden = !panel.hidden;
      $('btn-journal-layers').setAttribute('aria-expanded', String(!panel.hidden));
    });
    $('journal-layers').addEventListener('click', (e) => {
      const choose = e.target.closest('button[data-layer-select]');
      if (choose) {
        select(choose.dataset.layerSelect);
        renderLayerPanel();
        return;
      }
      const move = e.target.closest('button[data-layer-move]');
      if (move) moveLayer(move.dataset.id, move.dataset.layerMove);
    });

    $('sticker-controls').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-sticker]');
      if (!btn) return;
      const sticker = selectedSticker();
      if (!sticker) return;
      const action = btn.dataset.sticker;
      pushHistory();
      if (action === 'scale-up') sticker.scale = Math.min(2.4, Number((sticker.scale + 0.15).toFixed(2)));
      else if (action === 'scale-down') sticker.scale = Math.max(0.5, Number((sticker.scale - 0.15).toFixed(2)));
      else if (action === 'rotate') sticker.rotate = (sticker.rotate + 15) % 360;
      else if (action === 'remove') {
        state.stickers = state.stickers.filter((s) => s.id !== sticker.id);
        const el = document.querySelector('.sticker[data-id="' + sticker.id + '"]');
        if (el) el.remove();
        select(null);
        renderLayerPanel();
        saveLayoutSoon();
        return;
      }
      applyStickerStyle(sticker);
      renderLayerPanel();
      saveLayoutSoon();
    });

    $('journal-paper').addEventListener('pointerdown', (e) => {
      if (e.target.closest('.sticker')) return;
      select(null);
    });
  }

  /* ---------- 导出 PNG（2x） ---------- */

  function wrapText(ctx, text, maxWidth) {
    const chars = Array.from(String(text || ''));
    const lines = [];
    let line = '';
    chars.forEach((ch) => {
      if (ch === '\n') {
        lines.push(line);
        line = '';
        return;
      }
      const test = line + ch;
      if (ctx.measureText(test).width > maxWidth && line) {
        lines.push(line);
        line = ch;
      } else {
        line = test;
      }
    });
    if (line) lines.push(line);
    return lines;
  }

  function drawWrapped(ctx, text, x, y, maxWidth, lineHeight, maxLines, color) {
    const lines = wrapText(ctx, text, maxWidth);
    const count = Math.min(lines.length, maxLines || 99);
    ctx.fillStyle = color;
    for (let i = 0; i < count; i++) {
      let line = lines[i];
      if (i === count - 1 && lines.length > count) line = line.slice(0, Math.max(0, line.length - 1)) + '…';
      ctx.fillText(line, x, y + i * lineHeight);
    }
    return y + count * lineHeight;
  }

  function roundRect(ctx, x, y, width, height, radius) {
    const r = Math.min(radius, height / 2, width / 2);
    ctx.beginPath();
    ctx.moveTo(x + r, y);
    ctx.lineTo(x + width - r, y);
    ctx.quadraticCurveTo(x + width, y, x + width, y + r);
    ctx.lineTo(x + width, y + height - r);
    ctx.quadraticCurveTo(x + width, y + height, x + width - r, y + height);
    ctx.lineTo(x + r, y + height);
    ctx.quadraticCurveTo(x, y + height, x, y + height - r);
    ctx.lineTo(x, y + r);
    ctx.quadraticCurveTo(x, y, x + r, y);
    ctx.closePath();
  }

  function exportPng() {
    if (!state.book) {
      App.toast('先去书房导入一本书');
      return;
    }
    const paperEl = $('journal-paper');
    const scale = 920 / Math.max(paperEl.clientWidth, 280);
    const width = Math.round(paperEl.clientWidth * scale);
    const paperHeight = Math.round(paperEl.offsetHeight * scale);
    const canvas = document.createElement('canvas');
    canvas.width = width;
    canvas.height = Math.max(paperHeight, 1200);
    const ctx = canvas.getContext('2d');
    const paper = PAPERS.find((p) => p.id === state.paper) || PAPERS[0];

    /* 底纸 */
    ctx.fillStyle = paper.color;
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    if (paper.texture === 'lines') {
      ctx.strokeStyle = 'rgba(70, 90, 120, 0.16)';
      ctx.lineWidth = 1;
      const gap = 30 * scale;
      for (let y = gap; y < canvas.height; y += gap) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(canvas.width, y);
        ctx.stroke();
      }
    } else if (paper.texture === 'grid') {
      ctx.strokeStyle = 'rgba(70, 90, 120, 0.12)';
      ctx.lineWidth = 1;
      const gap = 22 * scale;
      for (let y = gap; y < canvas.height; y += gap) {
        ctx.beginPath();
        ctx.moveTo(0, y);
        ctx.lineTo(canvas.width, y);
        ctx.stroke();
      }
      for (let x = gap; x < canvas.width; x += gap) {
        ctx.beginPath();
        ctx.moveTo(x, 0);
        ctx.lineTo(x, canvas.height);
        ctx.stroke();
      }
    }

    const padX = 22 * scale;
    const contentWidth = canvas.width - padX * 2;
    const hand = '"Kaiti SC", "STKaiti", "KaiTi", "KaiTi_GB2312", "Songti SC", serif';
    let y = 26 * scale;

    /* 书名 */
    ctx.textBaseline = 'top';
    ctx.font = '600 ' + Math.round(24 * scale) + 'px ' + hand;
    const titleLines = wrapText(ctx, state.book.title, contentWidth);
    titleLines.slice(0, 2).forEach((line, i) => {
      ctx.fillStyle = paper.ink;
      ctx.fillText(line, padX, y + i * 24 * scale * 1.45);
    });
    y += Math.max(1, Math.min(titleLines.length, 2)) * 24 * scale * 1.45 + 4 * scale;

    /* 日期 */
    const now = new Date();
    ctx.font = Math.round(11 * scale) + 'px ' + hand;
    ctx.fillStyle = paper.sub;
    ctx.fillText(
      now.getFullYear() + ' · ' + String(now.getMonth() + 1).padStart(2, '0') + ' · ' + String(now.getDate()).padStart(2, '0'),
      padX,
      y
    );
    y += 14 * scale + 12 * scale;

    /* 统计 */
    const total = state.book.pages ? state.book.pages.length : 0;
    const readTo = Math.min(total, (state.book.lastPageIdx || 0) + 1);
    const stats = [
      [readTo, '读到第几页'],
      [total, '全书页数'],
      [state.memories.length, '金句'],
      [state.notes.length, '批注']
    ];
    let sx = padX;
    stats.forEach(([value, label]) => {
      ctx.font = '600 ' + Math.round(20 * scale) + 'px ' + hand;
      ctx.fillStyle = paper.accent;
      ctx.fillText(String(value), sx, y);
      ctx.font = Math.round(10 * scale) + 'px ' + hand;
      ctx.fillStyle = paper.sub;
      ctx.fillText(label, sx, y + 26 * scale);
      sx += contentWidth / 4;
    });
    y += 52 * scale;

    /* 分隔线 */
    ctx.strokeStyle = 'rgba(0, 0, 0, 0.18)';
    ctx.lineWidth = 1;
    ctx.beginPath();
    ctx.moveTo(padX, y);
    ctx.lineTo(canvas.width - padX, y);
    ctx.stroke();
    y += 14 * scale;

    /* 摘录 */
    ctx.font = Math.round(10.5 * scale) + 'px ' + hand;
    ctx.fillStyle = paper.sub;
    ctx.fillText('摘 录', padX, y);
    y += 20 * scale;

    if (!state.entries.length) {
      ctx.font = Math.round(13 * scale) + 'px ' + hand;
      y = drawWrapped(ctx, '还没有摘录。', padX, y, contentWidth, 24 * scale, 2, paper.sub) + 8 * scale;
    } else {
      const labels = { thought: '随手记', review: '赏析', question: '疑问' };
      state.entries.forEach((entry) => {
        const isQuote = entry.kind === 'quote';
        const inner = contentWidth - 28 * scale;
        ctx.font = Math.round((isQuote ? 14.5 : 13.5) * scale) + 'px ' + hand;
        const bodyLines = Math.max(1, Math.min(3, wrapText(ctx, entry.text || entry.sub || '', inner).length));
        const subText = entry.sub || '';
        const subLines = subText ? Math.max(1, Math.min(2, wrapText(ctx, subText, inner).length)) : 0;
        const cardHeight = 12 * scale + (isQuote ? 0 : 16 * scale) + bodyLines * 24 * scale + (subLines ? 4 * scale + subLines * 20 * scale : 0) + 10 * scale;

        ctx.fillStyle = isQuote ? 'rgba(255, 253, 246, 0.52)' : 'rgba(255, 253, 246, 0.34)';
        roundRect(ctx, padX, y, contentWidth, cardHeight, 8 * scale);
        ctx.fill();
        ctx.fillStyle = isQuote ? paper.accent : entry.style === 'question' ? '#9a6b3f' : 'rgba(109, 74, 255, 0.6)';
        ctx.fillRect(padX, y + 8 * scale, 2.5 * scale, cardHeight - 16 * scale);

        let ty = y + 9 * scale;
        if (!isQuote) {
          ctx.font = Math.round(10 * scale) + 'px ' + hand;
          ctx.fillStyle = paper.sub;
          ctx.fillText((labels[entry.style] || '随手记') + (entry.ai ? ' · AI' : ''), padX + 14 * scale, ty);
          ty += 17 * scale;
        }
        ctx.font = Math.round((isQuote ? 14.5 : 13.5) * scale) + 'px ' + hand;
        ty = drawWrapped(ctx, entry.text || entry.sub || '', padX + 14 * scale, ty, inner, 24 * scale, 3, paper.ink);
        if (subLines) {
          ctx.font = Math.round((isQuote ? 12.5 : 11.5) * scale) + 'px ' + hand;
          ty = drawWrapped(ctx, subText, padX + 14 * scale, ty + 4 * scale, inner, 20 * scale, 2, paper.sub);
        }
        y += cardHeight + 9 * scale;
      });
    }

    /* 贴纸 */
    state.stickers.forEach((sticker) => {
      ctx.save();
      ctx.translate(sticker.x * scale, sticker.y * scale);
      ctx.rotate((sticker.rotate * Math.PI) / 180);
      ctx.font = Math.round(34 * scale * sticker.scale) + 'px "Apple Color Emoji", "Segoe UI Emoji", "Noto Color Emoji", sans-serif';
      ctx.textAlign = 'center';
      ctx.textBaseline = 'middle';
      ctx.fillText(sticker.emoji, 0, 0);
      ctx.restore();
    });

    /* 页脚 */
    ctx.font = Math.round(10 * scale) + 'px ' + hand;
    ctx.fillStyle = paper.sub;
    ctx.textAlign = 'right';
    ctx.fillText('灯下 · 手帐 · ' + state.book.title, canvas.width - padX, canvas.height - 18 * scale);
    ctx.textAlign = 'left';

    canvas.toBlob((blob) => {
      if (!blob) {
        App.toastLong('导出失败：canvas 没有生成图片');
        return;
      }
      const dateStr = Store.dateKey();
      const safeTitle = String(state.book.title || '书')
        .replace(/[\\/:*?"<>|\s]+/g, '_')
        .slice(0, 24);
      const filename = safeTitle + '-手帐-' + dateStr + '.png';
      const url = URL.createObjectURL(blob);
      const a = document.createElement('a');
      a.href = url;
      a.download = filename;
      document.body.appendChild(a);
      a.click();
      a.remove();
      setTimeout(() => URL.revokeObjectURL(url), 4000);
      App.toast('已导出 ' + filename);
    }, 'image/png');
  }

  global.Journal = {
    mount: mount,
    open: open,
    mountBook: mountBook,
    saveLayoutNow: saveLayoutNow,
    state: state
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else {
    bind();
  }
})(window);
