/* 灯下 · 首页
 * 问候 / 继续读 / 今天 / 今日一句。数据全部从 Store 现取。
 */
(function (global) {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const SUBTITLES = [
    '今天也留一页给自己。',
    '读到一半的地方，最像家。',
    '慢一点，字会自己走过来。',
    '灯亮着，书就不会冷。',
    '有些句子读完要停一会儿。',
    '一页一页，日子就有了折痕。',
    '想不明白的，先夹在书里。',
    '今晚读两页就很好。'
  ];

  function hashString(text) {
    let h = 0x811c9dc5;
    for (let i = 0; i < String(text).length; i++) {
      h = (h ^ String(text).charCodeAt(i)) * 16777619;
      h = h >>> 0;
    }
    return h;
  }

  // 同一天必须一致：日期 hash % 8
  function dailySubtitle() {
    const key = Store.dateKey();
    return SUBTITLES[hashString(key + '#sub') % SUBTITLES.length];
  }

  function greeting(hour) {
    if (hour >= 5 && hour < 11) return '早上好';
    if (hour >= 11 && hour < 14) return '中午好';
    if (hour >= 14 && hour < 18) return '下午好';
    if (hour >= 18 && hour < 23) return '晚上好';
    return '还没睡';
  }

  function momentLine(now) {
    const hour = now.getHours();
    let scene;
    if (hour >= 5 && hour < 11) scene = '窗边有一点光，慢慢读。';
    else if (hour >= 11 && hour < 14) scene = '午后的字，读起来有点软。';
    else if (hour >= 14 && hour < 18) scene = '再读一会儿，天就慢慢暗了。';
    else if (hour >= 18 && hour < 23) scene = '夜色落下来，灯刚好亮。';
    else scene = '夜很深了，读完这一页就睡。';
    const pad = (n) => String(n).padStart(2, '0');
    return pad(now.getHours()) + ':' + pad(now.getMinutes()) + ' · ' + scene;
  }

  function dayStart() {
    const d = new Date();
    d.setHours(0, 0, 0, 0);
    return d.getTime();
  }

  function renderContinue(books) {
    const box = $('home-continue');
    box.innerHTML = '';
    if (!books.length) {
      const btn = document.createElement('button');
      btn.className = 'continue-empty';
      const b = document.createElement('b');
      b.textContent = '书架还是空的';
      const span = document.createElement('span');
      span.textContent = '去书房导入第一本。粘贴一段文字、传一个 TXT / EPUB，或者拍张书页照片都可以。';
      const em = document.createElement('em');
      em.textContent = '去书房 ›';
      btn.appendChild(b);
      btn.appendChild(span);
      btn.appendChild(em);
      btn.addEventListener('click', () => App.showTab('shelf'));
      box.appendChild(btn);
      return;
    }

    const book = books[0];
    const total = book.pages ? book.pages.length : 0;
    const idx = Math.min(book.lastPageIdx || 0, Math.max(0, total - 1));
    const percent = App.bookProgressPercent(book);

    const cover = document.createElement('div');
    cover.className = 'continue-cover';
    if (book.coverDataUrl) {
      const img = document.createElement('img');
      img.src = book.coverDataUrl;
      img.alt = book.title;
      cover.appendChild(img);
    } else {
      const tone = App.coverTone(book.title);
      cover.style.background = tone.bg;
      cover.textContent = (book.title || '书').trim().charAt(0);
    }

    const main = document.createElement('div');
    main.className = 'continue-main';
    const label = document.createElement('div');
    label.className = 'continue-label';
    label.textContent = '继续读';
    const title = document.createElement('div');
    title.className = 'continue-title';
    title.textContent = book.title;
    const meta = document.createElement('div');
    meta.className = 'continue-meta';
    const bar = document.createElement('div');
    bar.className = 'continue-bar';
    const fill = document.createElement('i');
    fill.style.width = percent + '%';
    bar.appendChild(fill);
    const pages = document.createElement('span');
    pages.textContent = '第 ' + (idx + 1) + ' / ' + total + ' 页';
    meta.appendChild(bar);
    meta.appendChild(pages);
    main.appendChild(label);
    main.appendChild(title);
    main.appendChild(meta);

    const go = document.createElement('button');
    go.className = 'continue-go';
    go.textContent = '接着读';
    go.addEventListener('click', () => Reader.open(book.id));

    box.appendChild(cover);
    box.appendChild(main);
    box.appendChild(go);
  }

  async function renderToday() {
    let pages = 0;
    let notes = 0;
    let quotes = 0;
    const start = dayStart();
    try {
      pages = await Store.getTodayPages();
      const allNotes = await Store.listNotes();
      notes = allNotes.filter((n) => (n.createdAt || 0) >= start).length;
      const allMemories = await Store.listMemories();
      quotes = allMemories.filter((m) => (m.createdAt || 0) >= start).length;
    } catch (err) {
      /* 读不到就显示 0，不藏起来 */
    }
    $('home-pages').textContent = String(pages);
    $('home-notes').textContent = String(notes);
    $('home-quotes').textContent = String(quotes);
  }

  async function renderQuote() {
    const card = $('home-quote-card');
    card.innerHTML = '';
    const label = document.createElement('div');
    label.className = 'quote-label';
    label.textContent = '今日一句';
    card.appendChild(label);

    let list = [];
    try {
      list = (await Store.listMemories()).filter((m) => (m.quote || '').trim());
    } catch (err) {
      list = [];
    }

    if (!list.length) {
      const empty = document.createElement('div');
      empty.className = 'quote-empty';
      empty.textContent = '还没有收藏金句。读到好句子，选中它，点「收藏金句」，这里就会长出一句。';
      card.appendChild(empty);
      return;
    }

    // 同一天固定一句，不每次刷新都换
    const index = hashString(Store.dateKey() + '#quote') % list.length;
    const memory = list[index];

    const text = document.createElement('div');
    text.className = 'quote-text';
    text.textContent = memory.quote;
    const from = document.createElement('div');
    from.className = 'quote-from';
    from.textContent =
      '《' + (memory.bookTitle || '这本书') + '》 · 第 ' + ((memory.pageIdx || 0) + 1) + ' 页';

    card.appendChild(text);
    card.appendChild(from);
    card.onclick = async () => {
      if (!memory.bookId) return;
      await Reader.open(memory.bookId);
      if (typeof memory.pageIdx === 'number') Reader.jumpToPage(memory.pageIdx);
    };
  }

  async function render() {
    const settings = Store.getSettings();
    const name = (settings.name || '加加').trim() || '加加';
    const now = new Date();
    $('home-greeting').textContent = greeting(now.getHours()) + '，' + name;
    $('home-sub').textContent = dailySubtitle();
    $('home-moment').textContent = momentLine(now);

    let books = [];
    try {
      books = await Store.listBooks();
    } catch (err) {
      books = [];
    }
    renderContinue(books);
    await renderToday();
    await renderQuote();
  }

  global.Home = { render: render, greeting: greeting, dailySubtitle: dailySubtitle };
})(window);
