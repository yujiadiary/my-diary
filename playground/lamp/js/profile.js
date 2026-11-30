/* 灯下 · 我的
 * 身份、统计、我的记忆（本书/全部 + 搜索 + 编辑）、数据备份与清空。
 */
(function (global) {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const state = {
    scope: 'book',
    bookId: '',
    query: '',
    items: [],
    bookTitles: {},
    editing: null,
    creating: false,
    organizing: false,
    avatarUrl: '',
    searchTimer: null,
    selectingMerge: false,
    selectedMergeIds: new Set(),
    suggestions: [],
    memoryView: 'list'
  };

  function errorText(err) {
    if (!err) return '未知错误（错误对象为空）';
    if (typeof err === 'string') return err;
    if (err.message) return err.message;
    try {
      return JSON.stringify(err);
    } catch (e) {
      return String(err);
    }
  }

  /* ---------- 统计 ---------- */

  function calcStreak(logs) {
    const days = new Set((logs || []).filter((log) => (log.pages || 0) > 0).map((log) => log.date));
    const cursor = new Date();
    if (!days.has(Store.dateKey(cursor.getTime()))) cursor.setDate(cursor.getDate() - 1);
    let count = 0;
    while (days.has(Store.dateKey(cursor.getTime()))) {
      count += 1;
      cursor.setDate(cursor.getDate() - 1);
    }
    return count;
  }

  async function render() {
    const settings = Store.getSettings();
    const name = (settings.name || '加加').trim() || '加加';
    $('profile-name').textContent = name;
    $('avatar-initial').textContent = name.charAt(0);
    $('profile-join').textContent = settings.joinDate ? '加入于 ' + settings.joinDate : '加入于 —';

    let books = [];
    let notes = [];
    let memories = [];
    let logs = [];
    try {
      [books, notes, memories, logs] = await Promise.all([
        Store.listBooks(),
        Store.listNotes(),
        Store.listMemories(),
        Store.listLogs()
      ]);
    } catch (err) {
      App.toast('统计读取失败：' + errorText(err), 4000);
    }
    $('stat-books').textContent = String(books.length);
    $('stat-notes').textContent = String(notes.length);
    $('stat-memories').textContent = String(memories.length);
    $('stat-streak').textContent = String(calcStreak(logs));

    if (!state.bookId && books.length) state.bookId = books[0].id;
    await refreshAvatar();
  }

  async function refreshAvatar() {
    try {
      const record = await Store.getAsset('avatar');
      const img = $('avatar-img');
      const initial = $('avatar-initial');
      if (state.avatarUrl) {
        URL.revokeObjectURL(state.avatarUrl);
        state.avatarUrl = '';
      }
      if (record && record.blob) {
        state.avatarUrl = URL.createObjectURL(record.blob);
        img.src = state.avatarUrl;
        img.hidden = false;
        initial.hidden = true;
      } else {
        img.removeAttribute('src');
        img.hidden = true;
        initial.hidden = false;
      }
    } catch (err) {
      /* 头像读不到就用首字 */
    }
  }

  /* ---------- 我的记忆 ---------- */

  async function openMemories() {
    App.openLayer('memory');
    const books = await Store.listBooks();
    state.bookTitles = {};
    books.forEach((book) => {
      state.bookTitles[book.id] = book.title;
    });
    if (!state.bookId || !books.some((b) => b.id === state.bookId)) {
      state.bookId = App.currentBookId || (books[0] ? books[0].id : '');
    }
    if (!state.bookId) state.scope = 'all';
    renderScope();
    await loadMemories();
    $('memory-search').value = state.query;
    setMemoryView(state.memoryView);
    $('memory-organize-status').textContent =
      '最多置顶 2 条重要记忆；也可以排除 AI 不该引用的内容。选择同一本书的 2–20 条记忆可合并，引用、想法和标签都会保留。';
  }

  function renderScope() {
    document.querySelectorAll('#memory-scope button').forEach((btn) => {
      btn.classList.toggle('on', btn.dataset.scope === state.scope);
    });
    const hint = $('memory-book-hint');
    if (state.scope === 'book') {
      const book = state.bookId ? state.bookId : '';
      hint.textContent = book ? '只看这一本' : '还没有在读的书';
    } else {
      hint.textContent = '所有书';
    }
  }

  async function loadMemories() {
    const bookId = state.scope === 'book' && state.bookId ? state.bookId : undefined;
    let memories = [];
    let notes = [];
    try {
      [memories, notes] = await Promise.all([Store.listMemories(bookId), Store.listNotes(bookId)]);
    } catch (err) {
      App.toast('记忆读取失败：' + errorText(err));
    }
    // 记忆页同时收纳批注：批注以「引用 + 想法」的形式展示，编辑/删除仍走 notes 表
    const memoryItems = memories.map((memory) =>
      Object.assign({ kind: 'memory' }, memory, {
        bookTitle: memory.bookTitle || state.bookTitles[memory.bookId] || ''
      })
    );
    const noteItems = notes.map((note) => ({
      kind: 'note',
      realId: note.id,
      id: 'note:' + note.id,
      bookId: note.bookId,
      bookTitle: state.bookTitles[note.bookId] || '这本书',
      quote: note.quote || '',
      thought: note.body || '',
      tags: [],
      createdAt: note.createdAt || 0,
      updatedAt: note.createdAt || 0,
      source: note.type === 'ai' ? 'ai' : 'manual'
    }));
    state.items = memoryItems.concat(noteItems).sort((a, b) => (b.updatedAt || b.createdAt) - (a.updatedAt || a.createdAt));
    // 刷新列表时清除已不存在的选择项，避免误操作旧记录。
    const validIds = new Set(state.items.filter((item) => item.kind !== 'note').map((item) => item.id));
    state.selectedMergeIds = new Set(Array.from(state.selectedMergeIds).filter((id) => validIds.has(id)));
    renderMemoryList();
    renderMemorySuggestions();
  }

  // 轻量本地相似度：中文二元词组 + 英文词 + 标签，不上传任何内容。
  function memoryTokens(memory) {
    const text = [memory.quote || '', memory.thought || '', (memory.tags || []).join(' ')].join(' ')
      .toLowerCase().replace(/[^\u3400-\u9fff\w\s]/g, ' ');
    const tokens = new Set();
    const chunks = text.split(/\s+/).filter(Boolean);
    chunks.forEach((chunk) => {
      if (/^[\u3400-\u9fff]+$/.test(chunk)) {
        if (chunk.length === 1) tokens.add(chunk);
        for (let i = 0; i < chunk.length - 1; i++) tokens.add(chunk.slice(i, i + 2));
      } else if (chunk.length > 1) tokens.add(chunk);
    });
    (memory.tags || []).forEach((tag) => { if (tag) tokens.add('tag:' + String(tag).toLowerCase()); });
    return tokens;
  }

  function similarityFromTokens(a, b, left, right) {
    if (!left.size || !right.size) return 0;
    let intersection = 0;
    left.forEach((token) => { if (right.has(token)) intersection++; });
    const union = left.size + right.size - intersection;
    const tagA = new Set((a.tags || []).map((x) => String(x).toLowerCase()));
    const tagB = new Set((b.tags || []).map((x) => String(x).toLowerCase()));
    let sharedTags = 0;
    tagA.forEach((tag) => { if (tagB.has(tag)) sharedTags++; });
    const tagBoost = sharedTags ? Math.min(0.18, sharedTags * 0.06) : 0;
    return Math.min(1, intersection / union + tagBoost);
  }

  function memorySimilarity(a, b) {
    return similarityFromTokens(a, b, memoryTokens(a), memoryTokens(b));
  }

  function findMemorySuggestions(items) {
    // 列表按最近更新排序；限制参与计算的数量，避免大量记忆拖慢手机。
    const memories = (items || []).filter((item) => item.kind !== 'note' && (item.quote || item.thought)).slice(0, 400);
    const records = memories.map((item) => ({ item, tokens: memoryTokens(item) }));
    const pairs = [];
    for (let i = 0; i < records.length; i++) {
      for (let j = i + 1; j < records.length; j++) {
        const a = records[i].item; const b = records[j].item;
        if ((a.bookId || '') !== (b.bookId || '')) continue;
        const score = similarityFromTokens(a, b, records[i].tokens, records[j].tokens);
        if (score >= 0.22) pairs.push({ a, b, score, sharedTags: (a.tags || []).filter((tag) => (b.tags || []).some((other) => String(other).toLowerCase() === String(tag).toLowerCase())) });
      }
    }
    pairs.sort((a, b) => b.score - a.score);
    const used = new Set();
    return pairs.filter((pair) => {
      if (used.has(pair.a.id) || used.has(pair.b.id)) return false;
      used.add(pair.a.id); used.add(pair.b.id); return true;
    }).slice(0, 8);
  }

  function renderMemorySuggestions() {
    const list = $('memory-suggestion-list');
    const intro = $('memory-suggestion-intro');
    if (!list || !intro) return;
    const visible = state.items.filter((item) => {
      if (item.kind === 'note') return false;
      if (state.scope === 'book' && state.bookId && (item.bookId || '') !== state.bookId) return false;
      const q = state.query.trim().toLowerCase();
      if (!q) return true;
      return [item.quote || '', item.thought || '', item.bookTitle || '', (item.tags || []).join(' ')].join(' ').toLowerCase().includes(q);
    });
    state.suggestions = findMemorySuggestions(visible);
    list.innerHTML = '';
    intro.textContent = state.suggestions.length
      ? '发现 ' + state.suggestions.length + ' 组可能相似的记忆。最多检查最近 400 条；相似度仅供参考，请检查内容后再决定。'
      : '暂时没有发现足够相似的记忆。只分析本地内容，不会自动合并或删除。';
    state.suggestions.forEach((suggestion, index) => {
      const card = document.createElement('div'); card.className = 'memory-suggestion-card';
      const title = document.createElement('div'); title.className = 'memory-suggestion-title';
      title.textContent = '建议 ' + (index + 1) + ' · ' + Math.round(suggestion.score * 100) + '% 相似';
      const samples = document.createElement('div'); samples.className = 'memory-suggestion-samples';
      [suggestion.a, suggestion.b].forEach((memory) => {
        const sample = document.createElement('p');
        sample.textContent = (memory.quote || memory.thought || '').slice(0, 92);
        samples.appendChild(sample);
      });
      const reason = document.createElement('div'); reason.className = 'memory-suggestion-reason';
      reason.textContent = suggestion.sharedTags.length ? '共同标签：' + suggestion.sharedTags.join('、') : '文字主题或表达相近';
      const action = document.createElement('button'); action.type = 'button'; action.className = 'btn small'; action.textContent = '选择这两条去合并';
      action.addEventListener('click', () => {
        state.selectingMerge = true; state.selectedMergeIds = new Set([suggestion.a.id, suggestion.b.id]);
        renderMemoryList(); updateMergeToolbar();
        $('memory-merge-tools').scrollIntoView({ behavior: 'smooth', block: 'nearest' });
      });
      card.append(title, samples, reason, action); list.appendChild(card);
    });
  }

  function visibleMemoryItems() {
    const query = state.query.trim().toLowerCase();
    return state.items.filter((memory) => {
      if (!query) return true;
      return [memory.quote || '', memory.thought || '', memory.bookTitle || '', (memory.tags || []).join(' ')]
        .join(' ').toLowerCase().includes(query);
    });
  }

  function setMemoryView(view) {
    state.memoryView = view === 'timeline' ? 'timeline' : 'list';
    const list = $('memory-list');
    const timeline = $('memory-timeline');
    const listButton = $('btn-memory-view-list');
    const timelineButton = $('btn-memory-view-timeline');
    list.hidden = state.memoryView !== 'list';
    timeline.hidden = state.memoryView !== 'timeline';
    listButton.classList.toggle('on', state.memoryView === 'list');
    timelineButton.classList.toggle('on', state.memoryView === 'timeline');
    listButton.setAttribute('aria-pressed', String(state.memoryView === 'list'));
    timelineButton.setAttribute('aria-pressed', String(state.memoryView === 'timeline'));
    if (state.memoryView === 'timeline') renderMemoryTimeline();
  }

  function renderMemoryTimeline() {
    const root = $('memory-timeline');
    if (!root) return;
    const items = visibleMemoryItems().slice().sort((a, b) =>
      (a.createdAt || a.updatedAt || 0) - (b.createdAt || b.updatedAt || 0));
    root.innerHTML = '';
    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'memory-empty';
      empty.textContent = state.query ? '没有符合搜索条件的时间线记录。' : '还没有可以展示的记忆。';
      root.appendChild(empty);
      return;
    }

    const intro = document.createElement('p');
    intro.className = 'memory-timeline-intro';
    intro.textContent = '按记录时间排列。时间线帮助你回看想法的变化；日期来自本机保存的记录时间。';
    root.appendChild(intro);

    const groups = new Map();
    items.forEach((item) => {
      const stamp = item.createdAt || item.updatedAt || 0;
      const date = new Date(stamp);
      const key = Number.isNaN(date.getTime()) ? '日期未知' : date.getFullYear() + '年' + (date.getMonth() + 1) + '月';
      if (!groups.has(key)) groups.set(key, []);
      groups.get(key).push(item);
    });

    groups.forEach((groupItems, month) => {
      const section = document.createElement('section');
      section.className = 'memory-timeline-month';
      const heading = document.createElement('h3');
      heading.textContent = month;
      section.appendChild(heading);
      const rail = document.createElement('div');
      rail.className = 'memory-timeline-rail';
      groupItems.forEach((item) => {
        const entry = document.createElement('article');
        entry.className = 'memory-timeline-entry';
        const dot = document.createElement('span'); dot.className = 'memory-timeline-dot';
        const body = document.createElement('div'); body.className = 'memory-timeline-body';
        const stamp = item.createdAt || item.updatedAt || 0;
        const date = new Date(stamp);
        const dateLabel = Number.isNaN(date.getTime()) ? '日期未知' :
          (date.getMonth() + 1) + '月' + date.getDate() + '日';
        const dateNode = document.createElement('div'); dateNode.className = 'memory-timeline-date';
        dateNode.textContent = dateLabel + (item.updatedAt && item.createdAt && item.updatedAt > item.createdAt ? ' · 后有更新' : '');
        const title = document.createElement('div'); title.className = 'memory-timeline-title';
        title.textContent = item.bookTitle || '通用记忆';
        const content = document.createElement('p'); content.className = 'memory-timeline-content';
        content.textContent = (item.quote || item.thought || '（空白记录）').slice(0, 180);
        const meta = document.createElement('div'); meta.className = 'memory-timeline-meta';
        const type = document.createElement('span');
        type.textContent = item.kind === 'note' ? '阅读批注' : (item.source === 'merged' ? '合并记忆' : item.source === 'auto' ? '自动整理' : '个人记忆');
        meta.appendChild(type);
        if (item.aiPinned) { const pinned = document.createElement('span'); pinned.textContent = '已置顶'; meta.appendChild(pinned); }
        if (item.aiExcluded) { const excluded = document.createElement('span'); excluded.textContent = '已排除 AI 引用'; meta.appendChild(excluded); }
        body.append(dateNode, title, content, meta);
        entry.append(dot, body);
        if (item.kind !== 'note') {
          const edit = document.createElement('button'); edit.type = 'button'; edit.className = 'memory-timeline-edit';
          edit.textContent = '查看 / 编辑'; edit.addEventListener('click', () => openEditor(item));
          body.appendChild(edit);
        }
        rail.appendChild(entry);
      });
      section.appendChild(rail);
      root.appendChild(section);
    });
  }

  function updateMergeToolbar() {
    const tools = $('memory-merge-tools');
    const count = state.selectedMergeIds.size;
    tools.hidden = !state.selectingMerge;
    $('memory-merge-count').textContent = '已选 ' + count + ' 条（需同一本书）';
    $('btn-memory-merge').disabled = count < 2 || count > 20;
    $('btn-memory-select').textContent = state.selectingMerge ? '退出合并' : '选择合并';
  }

  function toggleMergeSelection(memory, checked, checkbox) {
    if (checked) {
      const existing = state.items.find((item) => state.selectedMergeIds.has(item.id));
      if (existing && (existing.bookId || '') !== (memory.bookId || '')) {
        checkbox.checked = false;
        App.toast('只能合并同一本书的记忆；通用记忆也只能彼此合并');
        return;
      }
      if (state.selectedMergeIds.size >= 20) {
        checkbox.checked = false;
        App.toast('一次最多合并 20 条');
        return;
      }
      state.selectedMergeIds.add(memory.id);
    } else state.selectedMergeIds.delete(memory.id);
    updateMergeToolbar();
  }

  async function mergeSelectedMemories() {
    const ids = Array.from(state.selectedMergeIds);
    if (ids.length < 2 || ids.length > 20) { App.toast('请选择 2–20 条记忆'); return; }
    const selected = state.items.filter((item) => ids.includes(item.id) && item.kind !== 'note');
    const bookIds = new Set(selected.map((item) => item.bookId || ''));
    if (selected.length !== ids.length || bookIds.size !== 1) {
      App.toast('只能合并同一本书（或同为通用记忆）的内容');
      return;
    }
    const ok = await App.confirm('将这 ' + ids.length + ' 条记忆合并为一条。原记忆会被新记忆完整替代，引用、想法和标签会保留。继续吗？');
    if (!ok) return;
    const btn = $('btn-memory-merge');
    btn.disabled = true;
    try {
      await Store.mergeMemories(ids);
      state.selectedMergeIds.clear();
      state.selectingMerge = false;
      await loadMemories();
      updateMergeToolbar();
      App.toast('合并完成，原内容已保留');
    } catch (err) {
      App.toast('合并失败：' + errorText(err), 4000);
      updateMergeToolbar();
    }
  }

  function renderMemoryList() {
    const box = $('memory-list');
    box.innerHTML = '';
    const items = visibleMemoryItems();

    $('memory-count').textContent = items.length + ' 条';

    if (!items.length) {
      const empty = document.createElement('div');
      empty.className = 'memory-empty';
      empty.textContent = state.query
        ? '没搜到。换一个词试试，或者切到「全部」。'
        : '还没留下什么。读到好句子，选中它，点收藏；或者点上面的「记一条」。';
      box.appendChild(empty);
      updateMergeToolbar();
      renderMemorySuggestions();
      if (state.memoryView === 'timeline') renderMemoryTimeline();
      return;
    }

    items.forEach((memory) => {
      const card = document.createElement('div');
      card.className = 'memory-item';

      if (state.selectingMerge && memory.kind !== 'note') {
        const selectRow = document.createElement('label');
        selectRow.className = 'memory-merge-select';
        const checkbox = document.createElement('input');
        checkbox.type = 'checkbox';
        checkbox.checked = state.selectedMergeIds.has(memory.id);
        checkbox.addEventListener('change', () => toggleMergeSelection(memory, checkbox.checked, checkbox));
        const selectText = document.createElement('span');
        selectText.textContent = '选择这条记忆';
        selectRow.appendChild(checkbox);
        selectRow.appendChild(selectText);
        card.appendChild(selectRow);
      }

      const quote = document.createElement('div');
      quote.className = 'memory-quote';
      quote.textContent = (memory.quote || memory.thought || '（没有引用）').slice(0, 120);

      const thought = document.createElement('div');
      thought.className = 'memory-thought';
      thought.textContent = memory.quote ? memory.thought || '' : '';

      const meta = document.createElement('div');
      meta.className = 'memory-meta';
      const tag = document.createElement('span');
      tag.className = 'book-tag';
      tag.textContent = memory.bookTitle || '这本书';
      meta.appendChild(tag);
      if (memory.source === 'auto' || memory.source === 'merged') {
        const source = document.createElement('span');
        source.className = 'memory-source';
        source.textContent = memory.source === 'merged' ? '合并整理' : '自动整理';
        meta.appendChild(source);
      }
      const time = document.createElement('span');
      time.textContent = App.formatDate(memory.updatedAt || memory.createdAt);
      const spacer = document.createElement('span');
      spacer.className = 'spacer';
      const edit = document.createElement('button');
      edit.textContent = '编辑';
      edit.addEventListener('click', () => openEditor(memory));
      const del = document.createElement('button');
      del.className = 'del';
      del.textContent = '删除';
      del.addEventListener('click', async () => {
        const ok = await App.confirm('删除这条记忆？删了就找不回来了。');
        if (!ok) return;
        if (memory.kind === 'note') await Store.deleteNote(memory.realId);
        else await Store.deleteMemory(memory.id);
        await loadMemories();
        App.toast('已删除');
      });

      meta.appendChild(tag);
      if (memory.kind !== 'note') {
        const pin = document.createElement('button');
        pin.type = 'button';
        pin.textContent = memory.aiPinned ? '★ 已置顶' : '☆ 置顶';
        pin.title = '置顶后，AI 陪读会优先记住这条内容';
        pin.addEventListener('click', async () => {
          try {
            if (!memory.aiPinned) {
              const allMemories = await Store.listMemories();
              const pinnedCount = allMemories.filter((item) => item.aiPinned && item.id !== memory.id).length;
              if (pinnedCount >= 2) {
                App.toast('最多置顶 2 条。先取消另一条的置顶，再试试。');
                return;
              }
            }
            await Store.updateMemory(memory.id, { aiPinned: !memory.aiPinned });
            await loadMemories();
            App.toast(memory.aiPinned ? '已取消置顶' : '已置顶，AI 会优先参考');
          } catch (err) { App.toast('更新失败：' + errorText(err)); }
        });
        const exclude = document.createElement('button');
        exclude.type = 'button';
        exclude.textContent = memory.aiExcluded ? '不让 AI 引用' : 'AI 可引用';
        exclude.title = '控制这条记忆是否进入 AI 陪读上下文';
        exclude.addEventListener('click', async () => {
          try {
            const next = !memory.aiExcluded;
            await Store.updateMemory(memory.id, { aiExcluded: next, aiPinned: next ? false : memory.aiPinned });
            await loadMemories();
            App.toast(next ? '已从 AI 记忆检索中排除' : '已恢复 AI 引用');
          } catch (err) { App.toast('更新失败：' + errorText(err)); }
        });
        meta.appendChild(pin);
        meta.appendChild(exclude);
      }
      meta.appendChild(time);
      meta.appendChild(spacer);
      meta.appendChild(edit);
      meta.appendChild(del);

      card.appendChild(quote);
      if (thought.textContent) card.appendChild(thought);
      if ((memory.tags || []).length) {
        const tags = document.createElement('div');
        tags.className = 'memory-tags';
        memory.tags.forEach((text) => {
          const item = document.createElement('span');
          item.textContent = '#' + text;
          tags.appendChild(item);
        });
        card.appendChild(tags);
      }
      card.appendChild(meta);
      box.appendChild(card);
    });
    updateMergeToolbar();
    renderMemorySuggestions();
    if (state.memoryView === 'timeline') renderMemoryTimeline();
  }

  function renderBookOptions() {
    const select = $('memory-edit-book');
    select.innerHTML = '';
    const none = document.createElement('option');
    none.value = '';
    none.textContent = '不关联书（通用记忆）';
    select.appendChild(none);
    Object.keys(state.bookTitles).forEach((id) => {
      const option = document.createElement('option');
      option.value = id;
      option.textContent = state.bookTitles[id];
      select.appendChild(option);
    });
    select.value = state.scope === 'book' && state.bookId ? state.bookId : '';
  }

  function openEditor(memory) {
    state.editing = memory || null;
    state.creating = !memory;
    const isNote = !!(memory && memory.kind === 'note');

    $('memory-edit-title').textContent = state.creating ? '新记忆' : '这条记忆';
    const quoteBox = $('memory-edit-quote');
    const quoteField = $('memory-edit-quote-field');
    const quoteInput = $('memory-edit-quote-input');
    const bookField = $('memory-edit-book-field');

    if (isNote) {
      quoteBox.hidden = false;
      quoteBox.textContent = memory.quote || '（没有引用原文）';
      quoteField.hidden = true;
      bookField.hidden = true;
    } else {
      quoteBox.hidden = true;
      quoteField.hidden = false;
      quoteInput.value = memory ? memory.quote || '' : '';
      quoteInput.placeholder = state.creating
        ? '可以是书里的句子，也可以是你想记住的一件小事…'
        : '留空也可以，只写想法。';
      bookField.hidden = !state.creating;
      if (state.creating) renderBookOptions();
    }

    $('memory-edit-thought').value = memory ? memory.thought || '' : '';
    $('memory-edit-tags').value = memory ? (memory.tags || []).join(', ') : '';
    $('btn-memory-delete').hidden = state.creating;
    $('memory-edit-status').textContent = '';
    App.openSheet('sheet-memory');
  }

  async function saveEditor() {
    const memory = state.editing;
    const isNote = !!(memory && memory.kind === 'note');
    const thought = $('memory-edit-thought').value.trim();
    const tags = $('memory-edit-tags')
      .value.split(/[,，\s]+/)
      .map((tag) => tag.trim())
      .filter(Boolean)
      .slice(0, 6);
    try {
      if (state.creating) {
        const quote = $('memory-edit-quote-input').value.trim();
        if (!quote && !thought) {
          $('memory-edit-status').textContent = '至少写一句原文或一个想法。';
          return;
        }
        const bookId = $('memory-edit-book').value;
        await Store.addMemory({
          quote: quote,
          thought: thought,
          tags: tags,
          bookId: bookId,
          bookTitle: bookId ? state.bookTitles[bookId] || '' : '',
          source: 'manual'
        });
        // 新记忆不关联当前书时，「本书」范围看不到它，自动切到「全部」
        if (!bookId && state.scope === 'book') {
          state.scope = 'all';
          renderScope();
        }
      } else if (isNote) {
        await Store.updateNote(memory.realId, { body: thought });
      } else if (memory) {
        const quote = $('memory-edit-quote-input').value.trim();
        await Store.updateMemory(memory.id, { quote: quote, thought: thought, tags: tags });
      } else {
        return;
      }
      App.closeSheets();
      await loadMemories();
      App.toast(state.creating ? '记住了' : '已保存');
    } catch (err) {
      $('memory-edit-status').textContent = '保存失败：' + errorText(err);
    }
  }

  async function deleteEditor() {
    const memory = state.editing;
    if (!memory) return;
    App.closeSheets();
    const ok = await App.confirm('删除这条记忆？删了就找不回来了。');
    if (!ok) return;
    if (memory.kind === 'note') await Store.deleteNote(memory.realId);
    else await Store.deleteMemory(memory.id);
    await loadMemories();
    App.toast('已删除');
  }

  /* ---------- 自动整理记忆 ---------- */

  function memoryKey(item) {
    return ((item.quote || '') + '|' + (item.thought || '')).replace(/\s+/g, '').slice(0, 120);
  }

  async function organizeMemories() {
    if (state.organizing) return;
    const status = $('memory-organize-status');
    if (!AI.isConfigured()) {
      status.textContent = '还没配置 AI 接口：设置 → AI 接口（Base URL / Key / 模型名）。';
      App.toast('还没配置 AI 接口，暂时不能自动整理');
      return;
    }

    let chats = [];
    let books = [];
    let memories = [];
    try {
      [chats, books, memories] = await Promise.all([
        Store.listChats(),
        Store.listBooks(),
        Store.listMemories()
      ]);
    } catch (err) {
      status.textContent = '读取聊天失败：' + errorText(err);
      return;
    }

    // 只取上次整理之后的新聊天，避免每次都把历史对话再付一遍 token
    const lastAt = Number(Store.getSettings().memoryOrganizedAt || 0);
    const pending = chats.filter((chat) => (chat.createdAt || 0) > lastAt);
    if (!pending.length) {
      status.textContent = '没有新的聊天。等和 AI 聊过之后再来整理。';
      return;
    }

    const ok = await App.confirm(
      '会读取上次整理后的 ' + pending.length + ' 条对话，调用一次 AI 整理成记忆卡片。继续？'
    );
    if (!ok) return;

    state.organizing = true;
    const btn = $('btn-memory-organize');
    btn.disabled = true;
    status.textContent = '正在整理…（只发送这次的新聊天）';

    try {
      const titleById = {};
      books.forEach((book) => {
        titleById[book.id] = book.title;
      });
      const proposals = await AI.organizeMemories({
        chats: pending.map((chat) => ({
          role: chat.role,
          content: chat.content,
          bookTitle: titleById[chat.bookId] || '',
          createdAt: chat.createdAt
        })),
        existing: memories
      });

      const keys = new Set(memories.map(memoryKey));
      let added = 0;
      let skipped = 0;
      for (const proposal of proposals) {
        const key = memoryKey(proposal);
        if (keys.has(key)) {
          skipped += 1;
          continue;
        }
        keys.add(key);
        const book = books.find(
          (item) =>
            proposal.book &&
            (item.title === proposal.book ||
              item.title.indexOf(proposal.book) >= 0 ||
              proposal.book.indexOf(item.title) >= 0)
        );
        await Store.addMemory({
          quote: proposal.quote,
          thought: proposal.thought,
          tags: proposal.tags,
          bookId: book ? book.id : '',
          bookTitle: book ? book.title : proposal.book || '',
          source: 'auto'
        });
        added += 1;
      }

      Store.saveSettings({ memoryOrganizedAt: Date.now() });
      if (added && state.scope === 'book') {
        // 整理出的通用记忆不在「本书」里，切到「全部」让用户看见结果
        state.scope = 'all';
        renderScope();
      }
      await loadMemories();
      status.textContent =
        '整理完成：新增 ' + added + ' 条' + (skipped ? '，跳过 ' + skipped + ' 条重复' : '') + '。';
      App.toast(added ? '整理出 ' + added + ' 条新记忆' : '这次没有新的记忆');
    } catch (err) {
      status.textContent = '整理失败：' + errorText(err);
    } finally {
      state.organizing = false;
      btn.disabled = false;
    }
  }

  /* ---------- 备份 / 清空 ---------- */

  function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  function safeBackupSettings(settings) {
    const safe = Object.assign({}, settings || {});
    // 密钥不应进入可分享的 JSON 备份。
    delete safe.apiKey;
    delete safe.visionKey;
    return safe;
  }

  async function createBackupData() {
    const [books, notes, memories, chats, logs, assets] = await Promise.all([
      Store.listBooks(),
      Store.listNotes(),
      Store.listMemories(),
      Store.listChats(),
      Store.listLogs(),
      Store.listAssets()
    ]);
    const assetOut = [];
    for (const record of assets) {
      assetOut.push({
        key: record.key,
        meta: record.meta || {},
        savedAt: record.savedAt || 0,
        type: (record.blob && record.blob.type) || '',
        dataUrl: record.blob ? await blobToDataUrl(record.blob) : ''
      });
    }
    return {
      app: '灯下',
      schema: 'readingApp',
      version: 2,
      exportedAt: new Date().toISOString(),
      settings: safeBackupSettings(Store.getSettings()),
      books: books,
      notes: notes,
      memories: memories,
      chats: chats,
      logs: logs,
      assets: assetOut
    };
  }

  function downloadJson(data, filename) {
    const blob = new Blob([JSON.stringify(data)], { type: 'application/json' });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    document.body.appendChild(a);
    a.click();
    a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 4000);
  }

  async function exportBackup() {
    const status = $('settings-status');
    status.textContent = '正在打包…';
    try {
      const data = await createBackupData();
      const filename = '灯下-备份-' + Store.dateKey() + '.json';
      downloadJson(data, filename);
      status.textContent =
        '已导出 ' + filename + '（' + data.books.length + ' 本书 / ' + data.notes.length + ' 条批注 / ' + data.memories.length + ' 条记忆）。API Key 未包含在备份中。';
    } catch (err) {
      status.textContent = '导出失败：' + errorText(err);
    }
  }

  function validateBackup(data) {
    if (!data || typeof data !== 'object' || Array.isArray(data)) throw new Error('文件内容不是有效的备份对象');
    if (data.app !== '灯下' || data.schema !== 'readingApp') throw new Error('这不是「灯下」生成的备份文件');
    if (data.version !== 2) throw new Error('暂不支持该备份版本：' + String(data.version));
    const fields = ['books', 'notes', 'memories', 'chats', 'logs', 'assets'];
    fields.forEach((key) => {
      if (!Array.isArray(data[key])) throw new Error('备份缺少有效的数据表：' + key);
    });
    if (!data.settings || typeof data.settings !== 'object' || Array.isArray(data.settings)) {
      throw new Error('备份中的设置数据无效');
    }
    const specs = {
      books: 'id', notes: 'id', memories: 'id', chats: 'id', assets: 'key', logs: 'date'
    };
    Object.keys(specs).forEach((table) => {
      const key = specs[table];
      const seen = new Set();
      data[table].forEach((row, index) => {
        if (!row || typeof row !== 'object' || Array.isArray(row) || row[key] === undefined || row[key] === null || row[key] === '') {
          throw new Error(table + ' 第 ' + (index + 1) + ' 条记录缺少 ' + key);
        }
        const value = String(row[key]);
        if (seen.has(value)) throw new Error(table + ' 中存在重复主键：' + value);
        seen.add(value);
      });
    });
    data.assets.forEach((asset, index) => {
      if (typeof asset.dataUrl !== 'string' || (asset.dataUrl && !/^data:[^,]*,/.test(asset.dataUrl))) {
        throw new Error('本地资源第 ' + (index + 1) + ' 项不是有效的 Data URL');
      }
    });
    return data;
  }

  function dataUrlToBlob(dataUrl, fallbackType) {
    if (!dataUrl) return new Blob([], { type: fallbackType || '' });
    const match = /^data:([^,]*?),(.*)$/s.exec(dataUrl);
    if (!match) throw new Error('资源 Data URL 格式错误');
    const header = match[1] || '';
    const isBase64 = /;base64/i.test(header);
    const mime = (header.split(';')[0] || fallbackType || 'application/octet-stream');
    if (isBase64) {
      const binary = atob(match[2]);
      const bytes = new Uint8Array(binary.length);
      for (let i = 0; i < binary.length; i++) bytes[i] = binary.charCodeAt(i);
      return new Blob([bytes], { type: mime });
    }
    return new Blob([decodeURIComponent(match[2])], { type: mime });
  }

  async function importBackup(file) {
    const status = $('settings-status');
    if (!file) return;
    if (file.size > 150 * 1024 * 1024) {
      status.textContent = '备份文件超过 150MB，暂不支持直接导入。';
      return;
    }
    status.textContent = '正在检查备份文件…';
    try {
      const raw = await file.text();
      let parsed;
      try { parsed = JSON.parse(raw); }
      catch (err) { throw new Error('JSON 解析失败，请确认文件没有损坏'); }
      const data = validateBackup(parsed);
      const counts = '书籍 ' + data.books.length + ' 本、批注 ' + data.notes.length + ' 条、记忆 ' + data.memories.length + ' 条、聊天 ' + data.chats.length + ' 条';
      const ok = await App.confirm(
        '即将恢复：' + counts + '。\n\n这会替换本机现有数据。系统会先下载当前数据备份；本机现有 API Key 会保留，不会从文件导入。确定继续吗？'
      );
      if (!ok) {
        status.textContent = '已取消恢复，现有数据没有变化。';
        return;
      }

      status.textContent = '正在生成恢复前备份…';
      const current = await createBackupData();
      downloadJson(current, '灯下-恢复前备份-' + Store.dateKey() + '.json');

      const restoredAssets = data.assets.map((asset) => ({
        key: asset.key,
        meta: asset.meta || {},
        savedAt: asset.savedAt || 0,
        blob: dataUrlToBlob(asset.dataUrl, asset.type)
      }));
      status.textContent = '正在恢复数据，请不要关闭页面…';
      await Store.replaceAllData({
        books: data.books,
        notes: data.notes,
        memories: data.memories,
        chats: data.chats,
        logs: data.logs,
        assets: restoredAssets,
        settings: data.settings
      });
      status.textContent = '恢复完成：' + counts + '。正在重新载入…';
      App.toastLong('数据恢复完成，正在重新载入…');
      setTimeout(() => location.reload(), 900);
    } catch (err) {
      status.textContent = '恢复失败：' + errorText(err) + '。原有数据未被主动清空；如已下载恢复前备份，可用它还原。';
    }
  }

  async function clearData() {
    const first = await App.confirm('清空所有数据？书、批注、金句、对话、音乐都会被删掉。');
    if (!first) return;
    const second = await App.confirm('真的清空？这一步不能撤销。');
    if (!second) return;
    try {
      await Store.clearAll();
      App.toastLong('已清空，正在重新打开…');
      setTimeout(() => location.reload(), 600);
    } catch (err) {
      $('settings-status').textContent = '清空失败：' + errorText(err);
    }
  }

  /* ---------- 绑定 ---------- */

  function bind() {
    if (!$('btn-memories')) return;

    $('btn-memories').addEventListener('click', openMemories);
    $('btn-memory-back').addEventListener('click', () => {
      state.selectingMerge = false;
      state.selectedMergeIds.clear();
      updateMergeToolbar();
      App.closeLayer('memory');
      App.refreshTab();
    });

    $('btn-edit-name').addEventListener('click', () => {
      const current = Store.getSettings().name || '加加';
      const next = window.prompt('你的名字', current);
      if (next === null) return;
      const name = next.trim().slice(0, 12);
      if (!name) {
        App.toast('名字不能是空的');
        return;
      }
      Store.saveSettings({ name: name });
      render();
      App.toast('名字已改成 ' + name);
    });

    $('btn-avatar').addEventListener('click', () => $('file-avatar').click());
    $('file-avatar').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      if (!/^image\//.test(file.type)) {
        App.toast('这不是图片：' + file.type);
        return;
      }
      try {
        await Store.putAsset('avatar', file, { name: file.name, type: file.type });
        Store.saveSettings({ avatarName: file.name });
        await refreshAvatar();
        App.toast('头像已换好');
      } catch (err) {
        App.toastLong('头像保存失败：' + errorText(err));
      }
    });

    $('memory-search').addEventListener('input', (e) => {
      state.query = e.target.value;
      clearTimeout(state.searchTimer);
      state.searchTimer = setTimeout(renderMemoryList, 120);
    });
    $('btn-memory-view-list').addEventListener('click', () => setMemoryView('list'));
    $('btn-memory-view-timeline').addEventListener('click', () => setMemoryView('timeline'));

    $('memory-scope').addEventListener('click', async (e) => {
      const btn = e.target.closest('button[data-scope]');
      if (!btn) return;
      state.scope = btn.dataset.scope;
      if (state.scope === 'book' && !state.bookId) {
        const books = await Store.listBooks();
        state.bookId = App.currentBookId || (books[0] ? books[0].id : '');
      }
      renderScope();
      await loadMemories();
    });

    $('btn-memory-save').addEventListener('click', saveEditor);
    $('btn-memory-delete').addEventListener('click', deleteEditor);
    $('btn-memory-add').addEventListener('click', () => openEditor(null));
    $('btn-memory-organize').addEventListener('click', organizeMemories);
    $('btn-memory-suggest-refresh').addEventListener('click', () => { renderMemorySuggestions(); App.toast('已重新检查相似记忆'); });
    $('btn-memory-select').addEventListener('click', () => {
      state.selectingMerge = !state.selectingMerge;
      state.selectedMergeIds.clear();
      renderMemoryList();
      updateMergeToolbar();
    });
    $('btn-memory-cancel-select').addEventListener('click', () => {
      state.selectingMerge = false;
      state.selectedMergeIds.clear();
      renderMemoryList();
      updateMergeToolbar();
    });
    $('btn-memory-merge').addEventListener('click', mergeSelectedMemories);
    $('btn-export-backup').addEventListener('click', exportBackup);
    $('file-import-backup').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      await importBackup(file);
    });
    $('btn-clear-data').addEventListener('click', clearData);
  }

  global.Profile = { render: render, openMemories: openMemories, findMemorySuggestions: findMemorySuggestions, memorySimilarity: memorySimilarity };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else {
    bind();
  }
})(window);
