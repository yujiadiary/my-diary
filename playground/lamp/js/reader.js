/* 灯下 · 阅读器
 * 分页展示、跟手翻页、批注、目录、AI 陪读。
 * 阅读进度在每次翻页后写回 books.lastPageIdx。
 */
(function (global) {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const state = {
    book: null,
    pageIdx: 0,
    chapterIdx: 0,
    drag: null,
    draftQuote: '',
    noteIsAi: false,
    aiBusy: false,
    saveTimer: null,
    scrollSaveTimer: null,
    pageScrollTop: 0,
    readerFontScale: 1,
    readerLineHeight: 1.92,
    readerTheme: 'day',
    readerFontFamily: 'serif',
    readerAlign: 'justify',
    readerMargin: 'normal',
    readerLetterSpacing: 'normal',
    renderToken: 0
  };

  const FONT_STEPS = [0.9, 1, 1.15, 1.3];
  const LINE_HEIGHT_STEPS = [1.65, 1.8, 1.92, 2.08, 2.2];
  const FONT_FAMILIES = {
    serif: '"Noto Serif CJK SC", "Songti SC", SimSun, serif',
    sans: '"PingFang SC", "Microsoft YaHei", sans-serif',
    kai: '"Kaiti SC", KaiTi, STKaiti, serif'
  };
  const READER_THEMES = ['day', 'night', 'paper'];
  const READER_MARGINS = { narrow: '14px', normal: '22px', wide: '32px' };
  const LETTER_SPACING = { tight: '0.01em', normal: '0.04em', loose: '0.08em' };

  function validFontScale(value) {
    const n = Number(value);
    return FONT_STEPS.some((step) => Math.abs(step - n) < 0.001) ? n : 1;
  }

  function validLineHeight(value) {
    const n = Number(value);
    return LINE_HEIGHT_STEPS.some((step) => Math.abs(step - n) < 0.001) ? n : 1.92;
  }

  function applyReaderTypography() {
    document.documentElement.style.setProperty('--reader-font-size', (17 * state.readerFontScale).toFixed(1) + 'px');
    document.documentElement.style.setProperty('--reader-line-height', String(state.readerLineHeight));
    document.documentElement.style.setProperty('--reader-font-family', FONT_FAMILIES[state.readerFontFamily] || FONT_FAMILIES.serif);
    document.documentElement.style.setProperty('--reader-text-align', state.readerAlign === 'left' ? 'left' : 'justify');
    document.documentElement.style.setProperty('--reader-side-margin', READER_MARGINS[state.readerMargin] || READER_MARGINS.normal);
    document.documentElement.style.setProperty('--reader-letter-spacing', LETTER_SPACING[state.readerLetterSpacing] || LETTER_SPACING.normal);
    const familySelect = $('reader-font-family');
    if (familySelect) familySelect.value = state.readerFontFamily;
    document.querySelectorAll('#reader-align button').forEach((b) => b.classList.toggle('on', b.dataset.align === state.readerAlign));
    document.querySelectorAll('#reader-margin button').forEach((b) => b.classList.toggle('on', b.dataset.margin === state.readerMargin));
    document.querySelectorAll('#reader-letter-spacing button').forEach((b) => b.classList.toggle('on', b.dataset.spacing === state.readerLetterSpacing));
    const fontBtn = $('btn-font-minus');
    const lineBtn = $('btn-line-height');
    if (fontBtn) fontBtn.setAttribute('aria-label', '当前字号 ' + state.readerFontScale);
    if (lineBtn) {
      const index = LINE_HEIGHT_STEPS.findIndex((v) => Math.abs(v - state.readerLineHeight) < 0.001);
      lineBtn.textContent = state.readerLineHeight.toFixed(1) + '×';
      lineBtn.setAttribute('aria-label', '行距档位 ' + (index + 1) + '，共五档');
    }
  }

  function pages() {
    return state.book && state.book.pages ? state.book.pages : [];
  }

  function currentPageText() {
    const list = pages();
    return list[state.pageIdx] || '';
  }

  function progressPercent() {
    const total = pages().length;
    if (!total) return 0;
    if (state.pageIdx >= total - 1) return 100;
    return Math.round(state.pageIdx / total * 100);
  }

  function chapterIndexForPage(pageIdx) {
    const starts = state.book && state.book.chapterStart ? state.book.chapterStart : [];
    let found = 0;
    for (let i = 0; i < starts.length; i++) {
      if (starts[i] <= pageIdx) found = i;
    }
    return found;
  }

  /* ---------- 打开 / 关闭 ---------- */

  async function open(bookId) {
    if (state.book) await persistProgress();
    const book = await Store.getBook(bookId);
    if (!book) {
      App.toast('这本书找不到了');
      return;
    }
    if (!book.pages || !book.pages.length) {
      App.toast('这本书没有可读的内容');
      return;
    }
    state.book = book;
    state.pageIdx = Math.min(Math.max(Number(book.lastPageIdx) || 0, 0), book.pages.length - 1);
    state.pageScrollTop = Math.max(0, Number(book.lastPageScrollTop) || 0);
    state.readerFontScale = validFontScale(book.readerFontScale || Store.getSettings().fontScale);
    state.readerLineHeight = validLineHeight(book.readerLineHeight);
    state.readerTheme = READER_THEMES.includes(book.readerTheme) ? book.readerTheme : (Store.getSettings().theme || 'day');
    state.readerFontFamily = ['serif', 'sans', 'kai'].includes(book.readerFontFamily) ? book.readerFontFamily : 'serif';
    state.readerAlign = ['justify', 'left'].includes(book.readerAlign) ? book.readerAlign : 'justify';
    state.readerMargin = ['narrow', 'normal', 'wide'].includes(book.readerMargin) ? book.readerMargin : 'normal';
    state.readerLetterSpacing = ['tight', 'normal', 'loose'].includes(book.readerLetterSpacing) ? book.readerLetterSpacing : 'normal';
    App.applyTheme(state.readerTheme);
    applyReaderTypography();
    App.currentBookId = bookId;

    const view = $('view-reader');
    view.classList.remove('chrome-hidden');

    $('reader-book-title').textContent = book.title;
    renderPage({ restoreScroll: true });
    renderNotesBadge();

    App.openLayer('reader');
    await Store.updateBook(bookId, { lastReadAt: Date.now(), lastPageIdx: state.pageIdx });
  }

  async function close() {
    await persistProgress();
    App.applyTheme(Store.getSettings().theme || 'day');
    App.closeLayer('reader');
    App.refreshTab();
  }

  function persistProgress() {
    if (!state.book) return Promise.resolve();
    clearTimeout(state.saveTimer);
    clearTimeout(state.scrollSaveTimer);
    return Store.updateBook(state.book.id, {
      lastPageIdx: state.pageIdx,
      lastPageScrollTop: Math.max(0, Number(state.pageScrollTop) || 0),
      lastReadAt: Date.now()
    }).catch(() => {});
  }

  function persistProgressSoon() {
    clearTimeout(state.saveTimer);
    state.saveTimer = setTimeout(persistProgress, 450);
  }

  function onPageScroll() {
    const textEl = $('page-text');
    if (!textEl || !state.book) return;
    state.pageScrollTop = Math.max(0, Math.round(textEl.scrollTop || 0));
    clearTimeout(state.scrollSaveTimer);
    state.scrollSaveTimer = setTimeout(persistProgress, 650);
  }

  function reloadMetadata() {
    if (!state.book) return;
    Store.getBook(state.book.id).then((book) => {
      if (!book) return;
      state.book.title = book.title;
      $('reader-book-title').textContent = book.title;
    });
  }

  /* ---------- 渲染 ---------- */

  function renderPage(options) {
    const opts = options || {};
    const token = ++state.renderToken;
    const paper = $('page-paper');
    const textEl = $('page-text');
    const text = currentPageText();
    textEl.textContent = text || '';
    if (!text) {
      const span = document.createElement('span');
      span.className = 'page-empty';
      span.textContent = '这一页是空的。';
      textEl.appendChild(span);
    }
    paper.scrollTop = 0;
    state.pageScrollTop = opts.restoreScroll ? Math.max(0, Number(state.pageScrollTop) || 0) : 0;
    textEl.scrollTop = 0;
    if (opts.restoreScroll && state.pageScrollTop > 0) {
      const targetScroll = state.pageScrollTop;
      const restore = () => {
        if (token !== state.renderToken || !state.book) return;
        textEl.scrollTop = targetScroll;
        state.pageScrollTop = Math.max(0, Math.round(textEl.scrollTop || 0));
      };
      if (typeof requestAnimationFrame === 'function') requestAnimationFrame(restore);
      else setTimeout(restore, 0);
    }

    const total = pages().length;
    $('page-number').textContent = state.pageIdx + 1 + ' / ' + total;

    state.chapterIdx = chapterIndexForPage(state.pageIdx);
    const chapter = (state.book.chapters || [])[state.chapterIdx];
    $('reader-chapter').textContent = chapter ? chapter.title : '';

    const pct = progressPercent();
    $('reader-progress').style.width = pct + '%';
    $('reader-progress-text').textContent = pct + '%';

    updateTOCActive();
    persistProgressSoon();
  }

  /* ---------- 翻页 ---------- */

  function animateSwap(direction) {
    const paper = $('page-paper');
    const distance = Math.max(window.innerWidth * 0.9, 320);
    paper.classList.add('snapping');
    paper.style.transform = 'translate3d(' + (direction > 0 ? -distance : distance) + 'px,0,0)';
    paper.style.opacity = '0';

    setTimeout(() => {
      renderPage();
      paper.classList.remove('snapping');
      paper.style.transform = 'translate3d(' + (direction > 0 ? distance * 0.25 : -distance * 0.25) + 'px,0,0)';
      paper.style.opacity = '0.4';
      // 强制重排，再动画回到原位
      void paper.offsetWidth;
      paper.classList.add('snapping');
      paper.style.transform = '';
      paper.style.opacity = '';
      setTimeout(() => paper.classList.remove('snapping'), 360);
    }, 170);
  }

  function turn(direction) {
    const total = pages().length;
    const next = state.pageIdx + direction;
    if (next < 0 || next >= total) {
      springBack();
      return false;
    }
    state.pageIdx = next;
    state.pageScrollTop = 0;
    animateSwap(direction);
    Store.bumpReadPages(1).catch(() => {});
    return true;
  }

  function springBack() {
    const paper = $('page-paper');
    paper.classList.add('snapping');
    paper.style.transform = '';
    paper.style.opacity = '';
    setTimeout(() => paper.classList.remove('snapping'), 340);
  }

  function jumpToPage(index) {
    const total = pages().length;
    const target = Math.min(Math.max(index, 0), total - 1);
    if (target === state.pageIdx) return;
    const direction = target > state.pageIdx ? 1 : -1;
    state.pageIdx = target;
    state.pageScrollTop = 0;
    animateSwap(direction);
  }

  function toggleChrome() {
    $('view-reader').classList.toggle('chrome-hidden');
  }

  /* ---------- 手势 ---------- */

  function bindStage() {
    const stage = $('reader-stage');
    const paper = $('page-paper');
    let drag = null;

    const onDown = (e) => {
      if (drag || (e.pointerType === 'touch' && e.isPrimary === false)) return;
      if (e.target.closest('button') || e.target.closest('textarea') || e.target.closest('input') || e.target.closest('[contenteditable="true"]')) return;
      if (e.button !== undefined && e.button !== 0) return;
      drag = {
        id: e.pointerId,
        x0: e.clientX,
        y0: e.clientY,
        dx: 0,
        dy: 0,
        axis: null,
        t0: Date.now()
      };
      state.drag = drag;
      paper.classList.remove('snapping');
    };

    const onMove = (e) => {
      if (!drag || drag.id !== e.pointerId) return;
      drag.dx = e.clientX - drag.x0;
      drag.dy = e.clientY - drag.y0;
      if (!drag.axis) {
        if (Math.abs(drag.dx) > 7 && Math.abs(drag.dx) > Math.abs(drag.dy)) drag.axis = 'x';
        else if (Math.abs(drag.dy) > 7) drag.axis = 'y';
      }
      if (drag.axis !== 'x') return;
      if (e.cancelable) e.preventDefault();

      const atStart = state.pageIdx === 0 && drag.dx > 0;
      const atEnd = state.pageIdx === pages().length - 1 && drag.dx < 0;
      const shift = atStart || atEnd ? drag.dx * 0.32 : drag.dx;
      paper.style.transform = 'translate3d(' + shift + 'px,0,0)';
      paper.style.opacity = String(1 - Math.min(Math.abs(shift) / window.innerWidth, 1) * 0.2);
      paper.classList.toggle('drag-left', shift < 0);
    };

    const finish = (e) => {
      if (!drag || (e.pointerId !== undefined && drag.id !== e.pointerId)) return;
      const d = drag;
      drag = null;
      state.drag = null;
      paper.classList.remove('drag-left');

      const moved = Math.abs(d.dx) > 6 || Math.abs(d.dy) > 6;
      if (!moved && Date.now() - d.t0 < 420) {
        springBack();
        if (window.getSelection && window.getSelection().toString().trim()) return;
        const x = (e.clientX !== undefined ? e.clientX : d.x0) / window.innerWidth;
        if (x < 0.3) turn(-1);
        else if (x > 0.7) turn(1);
        else toggleChrome();
        return;
      }

      if (d.axis === 'x' && Math.abs(d.dx) > window.innerWidth * 0.16) {
        turn(d.dx < 0 ? 1 : -1);
      } else {
        springBack();
      }
    };

    stage.addEventListener('pointerdown', onDown);
    stage.addEventListener('pointermove', onMove, { passive: false });
    stage.addEventListener('pointerup', finish);
    stage.addEventListener('pointercancel', (e) => {
      if (!drag || (e.pointerId !== undefined && drag.id !== e.pointerId)) return;
      drag = null;
      state.drag = null;
      springBack();
    });
  }

  /* ---------- 选中文字 ---------- */

  function selectionInsidePage(selection) {
    const textEl = $('page-text');
    if (!selection || !selection.rangeCount || !textEl) return false;
    const range = selection.getRangeAt(0);
    return textEl.contains(range.startContainer) && textEl.contains(range.endContainer);
  }

  function checkSelection(retry) {
    if (App.layer !== 'reader') return;
    const selection = window.getSelection();
    const text = selection ? selection.toString().replace(/\s+$/g, '') : '';
    if (!text || !selectionInsidePage(selection)) {
      // 浏览器有时会把选区延迟一拍才真正落地，这里再等一次
      if (!text && retry !== false) {
        setTimeout(() => checkSelection(false), 160);
        return;
      }
      App.hideSelectionMenu();
      return;
    }
    const range = selection.getRangeAt(0);
    const rects = range.getClientRects();
    let rect = null;
    for (let i = 0; i < rects.length; i++) {
      if (rects[i].width || rects[i].height) {
        rect = rects[i];
        break;
      }
    }
    if (!rect) rect = range.getBoundingClientRect();
    if (!rect) return;
    App.showSelectionMenu(rect, text.slice(0, 1000));
  }

  function bindSelection() {
    let timer = null;
    const schedule = (delay) => {
      clearTimeout(timer);
      timer = setTimeout(checkSelection, delay === undefined ? 40 : delay);
    };
    document.addEventListener('pointerup', () => {
      schedule(40);
      setTimeout(() => checkSelection(false), 220);
    });
    document.addEventListener('touchend', () => schedule(60));
    document.addEventListener('keyup', () => schedule(80));
    document.addEventListener('selectionchange', () => {
      const selection = window.getSelection();
      if (!selection || !selection.toString().trim()) {
        App.hideSelectionMenu(false);
        return;
      }
      schedule(0);
    });
  }

  /* ---------- 批注 ---------- */

  async function renderNotesBadge() {
    if (!state.book) return;
    try {
      const notes = await Store.listNotes(state.book.id);
      $('note-count').textContent = String(notes.length);
    } catch (err) {
      $('note-count').textContent = '!';
    }
  }

  const NOTE_STYLES = ['thought', 'review', 'question'];

  function noteStyle() {
    const btn = document.querySelector('#note-style button.on');
    return btn && NOTE_STYLES.indexOf(btn.dataset.style) >= 0 ? btn.dataset.style : 'thought';
  }

  function setNoteStyle(style) {
    document.querySelectorAll('#note-style button').forEach((btn) => {
      btn.classList.toggle('on', btn.dataset.style === (style || 'thought'));
    });
  }

  function startNote(quote) {
    state.draftQuote = quote;
    state.noteIsAi = false;
    $('note-quote').textContent = quote;
    $('note-body').value = '';
    $('note-status').textContent = '';
    setNoteStyle('thought');
    App.openSheet('sheet-note');
  }

  async function saveNote() {
    if (!state.book) return;
    const body = $('note-body').value.trim();
    if (!body) {
      $('note-status').textContent = '批注还是空的，写一句再保存。';
      return;
    }
    const record = {
      bookId: state.book.id,
      chapterIdx: state.chapterIdx,
      pageIdx: state.pageIdx,
      quote: state.draftQuote,
      body: body,
      createdAt: Date.now(),
      type: state.noteIsAi ? 'ai' : 'manual',
      style: noteStyle()
    };
    try {
      await Store.addNote(record);
      $('note-status').textContent = '';
      App.closeSheets();
      await renderNotesBadge();
      App.toast('批注已保存');
    } catch (err) {
      $('note-status').textContent = '保存失败：' + err.message;
    }
  }

  async function aiWriteNote() {
    if (!state.book) return;
    const statusEl = $('note-status');
    if (!AI.isConfigured()) {
      statusEl.textContent = '还没配置 AI 接口：设置 → AI 接口（需要 Base URL / Key / 模型名）。';
      return;
    }
    const btn = $('btn-note-ai');
    btn.disabled = true;
    statusEl.textContent = 'AI 正在写…';
    try {
      const body = await AI.annotate(state.draftQuote, currentPageText());
      $('note-body').value = body;
      state.noteIsAi = true;
      statusEl.textContent = '可以再改改，满意了再保存。';
    } catch (err) {
      statusEl.textContent = err.message;
    } finally {
      btn.disabled = false;
    }
  }

  async function renderNotesPanel() {
    const container = $('notes-list');
    container.innerHTML = '';
    if (!state.book) return;
    const notes = await Store.listNotes(state.book.id);
    if (!notes.length) {
      const hint = document.createElement('div');
      hint.className = 'empty-hint';
      hint.textContent = '这本书还没有批注。\n在正文里选中一段文字，点「做批注」。';
      container.appendChild(hint);
      return;
    }
    notes.forEach((note) => {
      const style = NOTE_STYLES.indexOf(note.style) >= 0 ? note.style : (note.type === 'ai' ? 'review' : 'thought');
      const card = document.createElement('div');
      card.className = 'note-card style-' + style;

      const badge = document.createElement('div');
      badge.className = 'note-style-badge';
      badge.textContent = { thought: '随手记', review: '赏析', question: '疑问' }[style];

      const quote = document.createElement('div');
      quote.className = 'note-quote';
      quote.textContent = note.quote || '（没有引用原文）';

      const body = document.createElement('div');
      body.className = 'note-body';
      body.textContent = note.body;

      const meta = document.createElement('div');
      meta.className = 'note-meta';
      const left = document.createElement('span');
      left.textContent = '第 ' + ((note.pageIdx || 0) + 1) + ' 页 · ' + App.formatDate(note.createdAt);
      const tag = document.createElement('span');
      tag.className = 'tag';
      tag.textContent = note.type === 'ai' ? 'AI' : '我';
      left.prepend(tag);

      const del = document.createElement('button');
      del.className = 'note-del';
      del.textContent = '删除';
      del.addEventListener('click', async () => {
        await Store.deleteNote(note.id);
        await renderNotesPanel();
        await renderNotesBadge();
        App.toast('批注已删除');
      });

      meta.appendChild(left);
      meta.appendChild(del);
      card.appendChild(badge);
      card.appendChild(quote);
      card.appendChild(body);
      card.appendChild(meta);
      container.appendChild(card);
    });
  }

  /* ---------- 金句 ---------- */

  async function starQuote(quote) {
    if (!state.book) return;
    try {
      await Store.addMemory({
        bookId: state.book.id,
        bookTitle: state.book.title,
        chapterIdx: state.chapterIdx,
        pageIdx: state.pageIdx,
        quote: quote,
        thought: '',
        tags: [],
        source: 'star'
      });
      App.toast('已收藏到金句 · 手帐里会用上');
    } catch (err) {
      App.toastLong('收藏失败：' + ((err && err.message) || String(err)));
    }
  }

  /* ---------- 目录 ---------- */

  function renderTOC() {
    if (!state.book) return;
    const list = $('toc-list');
    const starts = state.book.chapterStart || [];
    list.innerHTML = '';
    (state.book.chapters || []).forEach((chapter, index) => {
      const btn = document.createElement('button');
      btn.dataset.chapter = String(index);
      const idx = document.createElement('span');
      idx.className = 'idx';
      idx.textContent = String(index + 1);
      const name = document.createElement('span');
      name.className = 'name';
      name.textContent = chapter.title || '第 ' + (index + 1) + ' 章';
      btn.appendChild(idx);
      btn.appendChild(name);
      btn.classList.toggle('on', index === state.chapterIdx);
      btn.addEventListener('click', () => {
        jumpToPage(starts[index] || 0);
        App.closeSheets();
      });
      list.appendChild(btn);
    });
    $('toc-sub').textContent = (state.book.chapters || []).length + ' 章 · ' + pages().length + ' 页';
  }

  function updateTOCActive() {
    document.querySelectorAll('#toc-list button').forEach((btn) => {
      btn.classList.toggle('on', Number(btn.dataset.chapter) === state.chapterIdx);
    });
  }

  function openTOC() {
    renderTOC();
    App.openDrawer('drawer-toc');
  }

  /* ---------- AI 陪读 ---------- */

  function appendMessage(role, content, extraClass, memories) {
    const log = $('ai-log');
    const bubble = document.createElement('div');
    bubble.className = 'ai-msg ' + role + (extraClass ? ' ' + extraClass : '');
    bubble.textContent = content;
    log.appendChild(bubble);
    if (memories && memories.length) appendMemoryRef(memories);
    log.scrollTop = log.scrollHeight;
    return bubble;
  }

  // AI 回复下方的小字：引用了哪几条记忆，点开可看
  function appendMemoryRef(memories) {
    const log = $('ai-log');
    const wrap = document.createElement('div');
    wrap.className = 'ai-mem';
    const btn = document.createElement('button');
    btn.type = 'button';
    btn.className = 'ai-mem-btn';
    btn.textContent = '（引用了你的 ' + memories.length + ' 条记忆）';
    const list = document.createElement('div');
    list.className = 'ai-mem-list';
    list.hidden = true;
    memories.forEach((memory) => {
      const item = document.createElement('div');
      item.className = 'ai-mem-item';
      const title = document.createElement('b');
      title.textContent = memory.bookTitle ? '《' + memory.bookTitle + '》' : '这本书';
      const text = document.createElement('span');
      text.textContent = (memory.quote ? '「' + memory.quote + '」' : '') + (memory.thought ? ' · ' + memory.thought : '') + (memory.reason ? '（' + memory.reason + '）' : '');
      item.appendChild(title);
      item.appendChild(text);
      list.appendChild(item);
    });
    btn.addEventListener('click', () => {
      list.hidden = !list.hidden;
      log.scrollTop = log.scrollHeight;
    });
    wrap.appendChild(btn);
    wrap.appendChild(list);
    log.appendChild(wrap);
  }

  async function openAI(prefill) {
    if (!state.book) return;
    const log = $('ai-log');
    log.innerHTML = '';
    let chats = [];
    try {
      chats = await Store.listChats(state.book.id);
    } catch (err) {
      chats = [];
    }
    if (!chats.length) {
      appendMessage('assistant', '我在。这一页读到哪儿了？有想聊的直接说，或者选中一段文字问我。');
    } else {
      chats.forEach((m) => appendMessage(m.role, m.content));
    }
    $('ai-text').value = prefill || '';
    App.openSheet('sheet-ai');
    if (!AI.isConfigured()) {
      const hint = document.createElement('div');
      hint.className = 'ai-msg assistant';
      hint.textContent = '还没有配置 AI 接口。打开「设置 → AI 接口」，填 Base URL、Key 和模型名之后就能聊了。';
      log.appendChild(hint);
      log.scrollTop = log.scrollHeight;
    }
  }

  function appendRetryError(message, failedText) {
    const bubble = appendMessage('error', '发送失败：' + message);
    bubble.classList.add('retry-error');
    const retry = document.createElement('button');
    retry.type = 'button';
    retry.className = 'ai-retry-btn';
    retry.textContent = '重试这条消息';
    retry.addEventListener('click', () => {
      retry.disabled = true;
      bubble.remove();
      sendAI(failedText, true);
    });
    bubble.appendChild(document.createElement('br'));
    bubble.appendChild(retry);
    return bubble;
  }

  async function sendAI(retryText, isRetry) {
    if (!state.book || state.aiBusy) return;
    const targetBook = state.book;
    const pageSnapshot = currentPageText();
    const inputEl = $('ai-text');
    const text = String(retryText !== undefined ? retryText : inputEl.value).trim();
    if (!text) return;
    if (!AI.isConfigured()) {
      appendMessage('error', '还没有配置 AI 接口：设置 → AI 接口（Base URL / Key / 模型名）。');
      return;
    }

    // 在任何异步读写前锁定发送状态，避免快速连点产生重复消息。
    state.aiBusy = true;
    $('ai-send').disabled = true;
    $('btn-ai-clear').disabled = true;
    let history;
    try {
      history = await Store.listChats(targetBook.id);
    } catch (err) {
      state.aiBusy = false;
      $('ai-send').disabled = false;
      $('btn-ai-clear').disabled = false;
      appendMessage('error', '无法读取本地对话记录：' + (err && err.message ? err.message : String(err)));
      return;
    }
    // 重试时，数据库里已经有原始 user 消息；将它作为本次输入而不是重复塞进历史。
    if (isRetry) {
      const last = history[history.length - 1];
      if (last && last.role === 'user' && last.content === text) history = history.slice(0, -1);
      else isRetry = false;
    }

    if (!isRetry) {
      inputEl.value = '';
      appendMessage('user', text);
      try {
        await Store.addChat({ bookId: targetBook.id, role: 'user', content: text });
      } catch (err) {
        state.aiBusy = false;
        $('ai-send').disabled = false;
        $('btn-ai-clear').disabled = false;
        appendMessage('error', '消息没有写入本地记录，暂时未发送：' + (err && err.message ? err.message : String(err)));
        return;
      }
    } else {
      inputEl.value = '';
    }

    const pending = appendMessage('assistant', '正在连接陪读搭子…', 'pending');

    try {
      const result = await AI.chat({
        bookId: targetBook.id,
        bookTitle: targetBook.title,
        pageText: pageSnapshot,
        history: history.map((m) => ({ role: m.role, content: m.content })),
        input: text
      });
      pending.remove();
      appendMessage('assistant', result.text, null, result.memories);
      try {
        await Store.addChat({ bookId: targetBook.id, role: 'assistant', content: result.text });
      } catch (saveErr) {
        appendMessage('error', 'AI 已经回复，但本地保存失败：' + (saveErr && saveErr.message ? saveErr.message : String(saveErr)) + '。请尽快导出备份并检查设备存储空间。');
      }
    } catch (err) {
      pending.remove();
      appendRetryError(err && err.message ? err.message : String(err), text);
    } finally {
      state.aiBusy = false;
      $('ai-send').disabled = false;
      $('btn-ai-clear').disabled = false;
    }
  }

  function clearAI() {
    if (!state.book) return;
    App.confirm('清空这本书和 AI 的对话记录？').then(async (ok) => {
      if (!ok) return;
      await Store.clearChats(state.book.id);
      openAI('');
      App.toast('对话已清空');
    });
  }

  /* ---------- 选词查义 ---------- */

  async function lookupQuote(quote) {
    if (!state.book || !quote) return;
    state.lookupQuote = quote;
    state.lookupResult = '';
    $('lookup-title').textContent = '查一下';
    $('lookup-term').textContent = quote;
    $('lookup-result').textContent = '';
    $('lookup-status').textContent = '';
    $('btn-lookup-save').hidden = false;
    $('btn-lookup-ask').hidden = false;
    $('btn-lookup-save').disabled = true;
    App.openSheet('sheet-lookup');

    if (!AI.isConfigured()) {
      $('lookup-status').textContent = '还没配置 AI 接口：设置 → AI 接口（Base URL / Key / 模型名）。';
      return;
    }
    $('lookup-status').textContent = '正在查…';
    try {
      const text = await AI.define(quote, currentPageText());
      state.lookupResult = text;
      $('lookup-result').textContent = text;
      $('lookup-status').textContent = '';
      $('btn-lookup-save').disabled = false;
    } catch (err) {
      $('lookup-status').textContent = err && err.message ? err.message : String(err);
    }
  }

  async function translateQuote(quote) {
    if (!state.book || !quote) return;
    state.lookupQuote = quote;
    state.lookupResult = '';
    $('lookup-title').textContent = '翻译';
    $('lookup-term').textContent = quote;
    $('lookup-result').textContent = '';
    $('lookup-status').textContent = '';
    $('btn-lookup-save').hidden = true;
    $('btn-lookup-ask').hidden = true;
    App.openSheet('sheet-lookup');

    if (!AI.isConfigured()) {
      $('lookup-status').textContent = '还没有配置 AI 接口：设置 → AI 接口（Base URL / Key / 模型名）。';
      return;
    }
    $('lookup-status').textContent = '正在翻译…';
    try {
      const text = await AI.translate(quote, currentPageText());
      state.lookupResult = text;
      $('lookup-result').textContent = text;
      $('lookup-status').textContent = '';
    } catch (err) {
      $('lookup-status').textContent = err && err.message ? err.message : String(err);
    }
  }

  async function saveLookup() {
    if (!state.book || !state.lookupQuote || !state.lookupResult) return;
    try {
      await Store.addMemory({
        bookId: state.book.id,
        bookTitle: state.book.title,
        chapterIdx: state.chapterIdx,
        pageIdx: state.pageIdx,
        quote: state.lookupQuote,
        thought: state.lookupResult,
        tags: [String(state.lookupQuote).replace(/\s+/g, '').slice(0, 8)],
        source: 'manual'
      });
      App.closeSheets();
      App.toast('已存进记忆，下次聊到会想起来');
    } catch (err) {
      $('lookup-status').textContent = '保存失败：' + ((err && err.message) || String(err));
    }
  }

  function askLookup() {
    const quote = state.lookupQuote;
    if (!quote) return;
    const detail = state.lookupResult ? '\n\n（刚才查到：' + state.lookupResult.slice(0, 120) + '）' : '';
    App.closeSheets();
    openAI('「' + quote.slice(0, 120) + '」这个说法怎么理解？' + detail);
  }

  /* ---------- 字号 / 主题 ---------- */

  function setFontScale(scale) {
    state.readerFontScale = validFontScale(scale);
    applyReaderTypography();
    if (state.book) {
      state.book.readerFontScale = state.readerFontScale;
      Store.updateBook(state.book.id, { readerFontScale: state.readerFontScale }).catch(() => App.toast('字号保存失败'));
    }
  }

  function changeFont(delta) {
    const current = state.readerFontScale || 1;
    let index = FONT_STEPS.findIndex((v) => Math.abs(v - current) < 0.001);
    if (index < 0) index = 1;
    index = Math.min(FONT_STEPS.length - 1, Math.max(0, index + delta));
    setFontScale(FONT_STEPS[index]);
  }


  function cycleLineHeight() {
    let index = LINE_HEIGHT_STEPS.findIndex((v) => Math.abs(v - state.readerLineHeight) < 0.001);
    if (index < 0) index = 2;
    state.readerLineHeight = LINE_HEIGHT_STEPS[(index + 1) % LINE_HEIGHT_STEPS.length];
    applyReaderTypography();
    if (state.book) {
      state.book.readerLineHeight = state.readerLineHeight;
      Store.updateBook(state.book.id, { readerLineHeight: state.readerLineHeight }).catch(() => App.toast('行距保存失败'));
    }
  }

  function setTheme(theme) {
    if (!READER_THEMES.includes(theme)) return;
    state.readerTheme = theme;
    App.applyTheme(theme);
    if (state.book) Store.updateBook(state.book.id, { readerTheme: theme }).catch(() => App.toast('主题保存失败'));
  }

  function cycleTheme() {
    const current = state.readerTheme || Store.getSettings().theme || 'day';
    const next = READER_THEMES[(READER_THEMES.indexOf(current) + 1) % READER_THEMES.length];
    setTheme(next);
  }

  function saveReaderPreference(key, value) {
    if (!state.book) return;
    state.book[key] = value;
    Store.updateBook(state.book.id, { [key]: value }).catch(() => App.toast('阅读设置保存失败'));
  }

  function bindReaderPersonalization() {
    $('reader-font-family').addEventListener('change', (e) => {
      state.readerFontFamily = ['serif', 'sans', 'kai'].includes(e.target.value) ? e.target.value : 'serif';
      applyReaderTypography(); saveReaderPreference('readerFontFamily', state.readerFontFamily);
    });
    $('reader-align').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-align]'); if (!b) return;
      state.readerAlign = b.dataset.align === 'left' ? 'left' : 'justify';
      applyReaderTypography(); saveReaderPreference('readerAlign', state.readerAlign);
    });
    $('reader-margin').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-margin]'); if (!b) return;
      state.readerMargin = ['narrow', 'normal', 'wide'].includes(b.dataset.margin) ? b.dataset.margin : 'normal';
      applyReaderTypography(); saveReaderPreference('readerMargin', state.readerMargin);
    });
    $('reader-letter-spacing').addEventListener('click', (e) => {
      const b = e.target.closest('button[data-spacing]'); if (!b) return;
      state.readerLetterSpacing = ['tight', 'normal', 'loose'].includes(b.dataset.spacing) ? b.dataset.spacing : 'normal';
      applyReaderTypography(); saveReaderPreference('readerLetterSpacing', state.readerLetterSpacing);
    });
  }

  /* ---------- 绑定 ---------- */

  function bind() {
    $('btn-reader-back').addEventListener('click', close);
    $('btn-toc').addEventListener('click', openTOC);
    $('btn-reader-settings').addEventListener('click', () => {
      App.fillSettings();
      applyReaderTypography();
      App.openSheet('sheet-settings');
    });
    $('btn-font-minus').addEventListener('click', () => changeFont(-1));
    $('btn-font-plus').addEventListener('click', () => changeFont(1));
    $('btn-line-height').addEventListener('click', cycleLineHeight);
    $('page-text').addEventListener('scroll', onPageScroll, { passive: true });
    $('btn-theme').addEventListener('click', cycleTheme);
    bindReaderPersonalization();
    $('btn-prev').addEventListener('click', () => turn(-1));
    $('btn-next').addEventListener('click', () => turn(1));

    $('btn-notes').addEventListener('click', () => {
      renderNotesPanel();
      App.openSheet('sheet-notes');
    });

    $('btn-lookup-save').addEventListener('click', saveLookup);
    $('btn-lookup-ask').addEventListener('click', askLookup);

    $('note-style').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-style]');
      if (btn) setNoteStyle(btn.dataset.style);
    });

    $('btn-note-save').addEventListener('click', saveNote);
    $('btn-note-ai').addEventListener('click', aiWriteNote);

    $('ai-send').addEventListener('click', sendAI);
    $('btn-ai-clear').addEventListener('click', clearAI);
    $('ai-text').addEventListener('keydown', (e) => {
      if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) {
        e.preventDefault();
        sendAI();
      }
    });

    bindStage();
    bindSelection();
    if (typeof window.addEventListener === 'function') window.addEventListener('pagehide', persistProgress);
  }

  global.Reader = {
    open: open,
    close: close,
    persistProgress: persistProgress,
    reloadMetadata: reloadMetadata,
    startNote: startNote,
    starQuote: starQuote,
    lookupQuote: lookupQuote,
    translateQuote: translateQuote,
    saveLookup: saveLookup,
    askAboutQuote: function (quote) {
      openAI('这段「' + quote.slice(0, 120) + '」你怎么看？');
    },
    jumpToPage: jumpToPage,
    changeFont: changeFont,
    setFontScale: setFontScale,
    cycleLineHeight: cycleLineHeight,
    cycleTheme: cycleTheme,
    setTheme: setTheme,
    state: state
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else {
    bind();
  }
})(window);
