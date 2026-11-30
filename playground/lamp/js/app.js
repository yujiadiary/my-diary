/* 灯下 · App 壳与路由
 * 四个 tab：首页 / 书房 / 手帐 / 我的。
 * 阅读页、记忆页是全屏层；导入、设置是全屏面板；其余是底部抽屉。
 */
(function (global) {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const TABS = ['home', 'shelf', 'journal', 'profile'];

  const App = {
    tab: 'home',
    layer: null,
    currentBookId: null,
    journalBookId: '',
    ocrResults: [],
    _toastTimer: null,
    _confirmResolve: null,
    _menuBookId: null,
    _selection: '',
    shelfQuery: '',
    shelfFilter: 'all',
    shelfSort: 'recent'
  };

  /* ---------- 小工具 ---------- */

  function toast(message, duration) {
    const el = $('toast');
    el.textContent = message;
    el.classList.add('show');
    clearTimeout(App._toastTimer);
    App._toastTimer = setTimeout(() => el.classList.remove('show'), duration || 2200);
  }

  function confirmDialog(message) {
    const modal = $('modal-confirm');
    $('confirm-text').textContent = message;
    modal.hidden = false;
    requestAnimationFrame(() => modal.classList.add('show'));
    return new Promise((resolve) => {
      App._confirmResolve = resolve;
    });
  }

  function settleConfirm(value) {
    const modal = $('modal-confirm');
    modal.classList.remove('show');
    setTimeout(() => {
      modal.hidden = true;
    }, 180);
    if (App._confirmResolve) {
      App._confirmResolve(value);
      App._confirmResolve = null;
    }
  }

  function formatDate(ts) {
    const d = new Date(ts || Date.now());
    const pad = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate()) + ' ' + pad(d.getHours()) + ':' + pad(d.getMinutes());
  }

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

  function hashString(text) {
    let h = 0x811c9dc5;
    const s = String(text || '');
    for (let i = 0; i < s.length; i++) {
      h = (h ^ s.charCodeAt(i)) * 16777619;
      h = h >>> 0;
    }
    return h;
  }

  // 按书名 hash 取固定配色，同一本书颜色不变
  const COVER_TONES = [
    ['#6f5b43', '#8d7256'],
    ['#4f6270', '#6b8291'],
    ['#5d5470', '#7a6f8d'],
    ['#77524f', '#966c64'],
    ['#4c6a5b', '#688472'],
    ['#6d6547', '#8b8059'],
    ['#555b73', '#6e7590'],
    ['#7a5f3f', '#997a55']
  ];

  function coverTone(title) {
    const pair = COVER_TONES[hashString(title) % COVER_TONES.length];
    return { bg: 'linear-gradient(150deg, ' + pair[0] + ' 0%, ' + pair[1] + ' 100%)', ink: '#fdf7e8' };
  }

  /* ---------- tab / 全屏层 ---------- */

  function showTab(name) {
    const target = TABS.indexOf(name) >= 0 ? name : 'home';
    App.tab = target;
    TABS.forEach((key) => {
      const el = $('view-' + key);
      if (el) el.classList.toggle('active', key === target);
    });
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.classList.toggle('on', btn.dataset.tab === target);
    });
    closeSheets();
    hideSelectionMenu();

    if (target === 'home' && global.Home) Home.render();
    else if (target === 'shelf') renderShelf();
    else if (target === 'journal' && global.Journal) Journal.mount();
    else if (target === 'profile' && global.Profile) Profile.render();
  }

  function openLayer(name) {
    const el = $('view-' + name);
    if (!el) return;
    App.layer = name;
    el.classList.add('active');
    document.body.classList.add('layer-open');
    hideSelectionMenu();
  }

  function closeLayer(name) {
    const el = $('view-' + name);
    if (el) el.classList.remove('active');
    if (!App.layer || App.layer === name) App.layer = null;
    document.body.classList.remove('layer-open');
    hideSelectionMenu();
  }

  function refreshTab() {
    if (App.tab === 'home' && global.Home) Home.render();
    else if (App.tab === 'shelf') renderShelf();
    else if (App.tab === 'journal' && global.Journal) Journal.mount();
    else if (App.tab === 'profile' && global.Profile) Profile.render();
  }

  /* ---------- 抽屉 / 抽屉组 ---------- */

  const SHEETS = [
    'sheet-import',
    'sheet-ocr',
    'sheet-book-menu',
    'sheet-rename',
    'sheet-note',
    'sheet-notes',
    'sheet-lookup',
    'sheet-music',
    'sheet-memory',
    'sheet-ai',
    'sheet-settings'
  ];

  function openSheet(id) {
    SHEETS.forEach((sid) => {
      const el = $(sid);
      if (el && sid !== id) el.classList.remove('show');
    });
    const target = $(id);
    if (!target) return;
    $('backdrop').classList.add('show');
    target.classList.add('show');
  }

  function closeSheets() {
    SHEETS.forEach((sid) => {
      const el = $(sid);
      if (el) el.classList.remove('show');
    });
    $('drawer-toc').classList.remove('show');
    $('backdrop').classList.remove('show');
  }

  function openDrawer(id) {
    closeSheets();
    $('backdrop').classList.add('show');
    $(id).classList.add('show');
  }

  /* ---------- 主题 / 字号 ---------- */

  function applyTheme(theme) {
    const name = theme === 'night' || theme === 'paper' ? theme : 'day';
    document.documentElement.setAttribute('data-theme', name);
    const meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', name === 'night' ? '#141312' : name === 'paper' ? '#ece0c4' : '#f5f1e6');
    const label = { day: '日间', night: '夜间', paper: '纸黄' }[name];
    const btn = $('btn-theme');
    if (btn) btn.textContent = label;
    document.querySelectorAll('#seg-theme button').forEach((b) => {
      b.classList.toggle('on', b.dataset.theme === name);
    });
  }

  function applyFontScale(scale) {
    const value = Math.min(1.6, Math.max(0.8, Number(scale) || 1));
    document.documentElement.style.setProperty('--reader-font-size', (17 * value).toFixed(1) + 'px');
    document.querySelectorAll('#seg-font button').forEach((b) => {
      b.classList.toggle('on', Math.abs(Number(b.dataset.font) - value) < 0.001);
    });
  }

  function applySettings() {
    const s = Store.getSettings();
    if (App.layer !== 'reader') applyTheme(s.theme);
    applyFontScale(s.fontScale);
    return s;
  }

  /* ---------- 自定义背景 ---------- */

  let bgUrl = '';

  async function applyBackground() {
    const s = Store.getSettings();
    const opacity = Math.min(1, Math.max(0, s.bgOpacity === undefined ? 0.4 : Number(s.bgOpacity)));
    const root = document.documentElement;
    root.style.setProperty('--bg-opacity', String(opacity));

    let has = false;
    try {
      const record = await Store.getAsset('background');
      if (record && record.blob) {
        if (bgUrl) URL.revokeObjectURL(bgUrl);
        bgUrl = URL.createObjectURL(record.blob);
        root.style.setProperty('--custom-bg', 'url("' + bgUrl + '")');
        root.classList.add('has-custom-bg');
        has = true;
      }
    } catch (err) {
      has = false;
    }
    if (!has) {
      root.style.setProperty('--custom-bg', 'none');
      root.classList.remove('has-custom-bg');
    }

    const slider = $('set-bg-opacity');
    if (slider) slider.value = String(Math.round(opacity * 100));
    const textEl = $('bg-opacity-text');
    if (textEl) textEl.textContent = Math.round(opacity * 100) + '%';
    const nameEl = $('bg-name');
    if (nameEl) {
      nameEl.textContent = has
        ? '当前背景：' + (s.bgName || '自定义图片') + '（用在首页与阅读页）'
        : '还没有自定义背景，用的是主题底色。换一张图，只用在首页和阅读页。';
    }
  }

  async function setBackground(file) {
    if (!file) return;
    if (!/^image\//.test(file.type)) throw new Error('这不是图片：' + (file.type || file.name));
    await Store.putAsset('background', file, { name: file.name, type: file.type });
    Store.saveSettings({ bgName: file.name });
    await applyBackground();
  }

  async function removeBackground() {
    await Store.deleteAsset('background');
    Store.saveSettings({ bgName: '' });
    await applyBackground();
  }

  function setBackgroundOpacity(value, persist) {
    const opacity = Math.min(1, Math.max(0, Number(value) || 0));
    document.documentElement.style.setProperty('--bg-opacity', String(opacity));
    const textEl = $('bg-opacity-text');
    if (textEl) textEl.textContent = Math.round(opacity * 100) + '%';
    const slider = $('set-bg-opacity');
    if (slider) slider.value = String(Math.round(opacity * 100));
    if (persist !== false) Store.saveSettings({ bgOpacity: opacity });
  }

  /* ---------- 书房 ---------- */

  function bookProgressPercent(book) {
    const total = book.pages ? book.pages.length : 0;
    if (!total) return 0;
    const idx = book.lastPageIdx || 0;
    if (idx >= total - 1) return 100;
    return Math.round(idx / total * 100);
  }

  function isReading(book) {
    const total = book.pages ? book.pages.length : 0;
    return Boolean(book.lastReadAt) && total > 0 && (book.lastPageIdx || 0) < total - 1;
  }

  async function renderShelf() {
    const grid = $('shelf-grid');
    const empty = $('shelf-empty');
    const noResults = $('shelf-no-results');
    const tools = $('shelf-tools');
    let books = [];
    try {
      books = await Store.listBooks();
    } catch (err) {
      toast('书架读取失败：' + errorText(err), 4000);
    }
    const totalBooks = books.length;
    const reading = books.filter(isReading).length;
    $('shelf-sub').textContent = '共 ' + totalBooks + ' 本 · 在读 ' + reading + ' 本';

    const query = App.shelfQuery.trim().toLocaleLowerCase();
    books = books.filter((book) => {
      const matchesQuery = !query || [book.title, book.author].some((v) => String(v || '').toLocaleLowerCase().includes(query));
      const total = book.pages ? book.pages.length : 0;
      const idx = book.lastPageIdx || 0;
      const finished = total > 0 && idx >= total - 1 && Boolean(book.lastReadAt);
      const matchesFilter = App.shelfFilter === 'all' ||
        (App.shelfFilter === 'reading' && isReading(book)) ||
        (App.shelfFilter === 'unread' && !book.lastReadAt) ||
        (App.shelfFilter === 'finished' && finished);
      return matchesQuery && matchesFilter;
    });
    books.sort((a, b) => {
      if (App.shelfSort === 'title') return String(a.title || '').localeCompare(String(b.title || ''), 'zh-Hans-CN');
      if (App.shelfSort === 'added') return (b.addedAt || 0) - (a.addedAt || 0);
      if (App.shelfSort === 'progress') return bookProgressPercent(b) - bookProgressPercent(a);
      return (b.lastReadAt || b.addedAt || 0) - (a.lastReadAt || a.addedAt || 0);
    });

    grid.innerHTML = '';
    empty.hidden = totalBooks > 0;
    tools.hidden = totalBooks === 0;
    noResults.hidden = totalBooks === 0 || books.length > 0;
    grid.hidden = books.length === 0;
    books.forEach((book, index) => {
      const card = document.createElement('div');
      card.className = 'book-card';
      card.dataset.id = book.id;
      card.style.animationDelay = Math.min(index * 40, 480) + 'ms';

      const tone = coverTone(book.title);
      const cover = document.createElement('div');
      cover.className = 'book-cover';
      cover.style.background = tone.bg;
      if (book.coverDataUrl) {
        const img = document.createElement('img');
        img.src = book.coverDataUrl;
        img.alt = book.title;
        cover.appendChild(img);
      } else {
        const initial = document.createElement('span');
        initial.className = 'cover-initial';
        initial.textContent = (book.title || '书').trim().charAt(0);
        cover.appendChild(initial);
      }

      const chip = document.createElement('span');
      chip.className = 'cover-progress';
      chip.textContent = bookProgressPercent(book) + '%';
      cover.appendChild(chip);

      const menuBtn = document.createElement('button');
      menuBtn.className = 'book-menu-btn';
      menuBtn.textContent = '⋯';
      menuBtn.setAttribute('aria-label', '书籍菜单');
      menuBtn.addEventListener('click', (e) => {
        e.stopPropagation();
        openBookMenu(book.id);
      });

      const meta = document.createElement('div');
      meta.className = 'book-meta';
      const title = document.createElement('div');
      title.className = 'book-title';
      title.textContent = book.title;
      const author = document.createElement('div');
      author.className = 'book-author';
      author.textContent = book.author || '';
      meta.appendChild(title);
      meta.appendChild(author);
      card.appendChild(cover);
      card.appendChild(menuBtn);
      card.appendChild(meta);
      bindCardGesture(card, book);
      grid.appendChild(card);
    });
  }

  function imageFileToCover(file) {
    return new Promise((resolve, reject) => {
      if (!file || !/^image\//.test(file.type)) return reject(new Error('请选择图片文件'));
      const url = URL.createObjectURL(file);
      const img = new Image();
      img.onload = () => {
        const maxW = 900, maxH = 1200;
        const scale = Math.min(1, maxW / img.naturalWidth, maxH / img.naturalHeight);
        const canvas = document.createElement('canvas');
        canvas.width = Math.max(1, Math.round(img.naturalWidth * scale));
        canvas.height = Math.max(1, Math.round(img.naturalHeight * scale));
        const ctx = canvas.getContext('2d');
        ctx.drawImage(img, 0, 0, canvas.width, canvas.height);
        URL.revokeObjectURL(url);
        resolve(canvas.toDataURL('image/jpeg', 0.84));
      };
      img.onerror = () => { URL.revokeObjectURL(url); reject(new Error('图片读取失败，请换一张图片')) };
      img.src = url;
    });
  }

  function bindCardGesture(card, book) {
    let timer = null;
    let longPressed = false;
    let startX = 0;
    let startY = 0;

    card.addEventListener('pointerdown', (e) => {
      if (e.target.closest('.book-menu-btn')) return;
      longPressed = false;
      startX = e.clientX;
      startY = e.clientY;
      timer = setTimeout(() => {
        longPressed = true;
        openBookMenu(book.id);
      }, 520);
    });

    card.addEventListener('pointermove', (e) => {
      if (!timer) return;
      if (Math.abs(e.clientX - startX) > 10 || Math.abs(e.clientY - startY) > 10) {
        clearTimeout(timer);
        timer = null;
      }
    });

    const cancel = () => {
      clearTimeout(timer);
      timer = null;
    };
    card.addEventListener('pointerup', cancel);
    card.addEventListener('pointercancel', cancel);
    card.addEventListener('pointerleave', cancel);

    card.addEventListener('click', (e) => {
      if (e.target.closest('.book-menu-btn')) return;
      if (longPressed) {
        longPressed = false;
        return;
      }
      Reader.open(book.id);
    });
  }

  async function openBookMenu(bookId) {
    try {
      const book = await Store.getBook(bookId);
      if (!book) return;
      App._menuBookId = bookId;
      $('book-menu-title').textContent = book.title;
      $('menu-progress').textContent = bookProgressPercent(book) + '% · ' + (book.pages ? book.pages.length : 0) + ' 页';
      $('menu-remove-cover').hidden = !book.coverDataUrl;
      openSheet('sheet-book-menu');
    } catch (err) {
      toast('书籍信息读取失败：' + errorText(err), 4000);
    }
  }

  /* ---------- 导入 ---------- */

  function setImportStatus(text) {
    const el = $('import-status');
    if (el) el.textContent = text || '';
  }

  async function finishImport(book) {
    await Library.saveNewBook(book);
    closeSheets();
    if (App.tab !== 'shelf') showTab('shelf');
    else await renderShelf();
    if (global.Home) Home.render();
    toast('《' + book.title + '》已放上书架 · ' + book.pages.length + ' 页');
  }

  async function handlePasteCreate() {
    const text = $('paste-text').value;
    let title = $('paste-title').value.trim();
    if (!text.trim()) {
      setImportStatus('上面还是空的，先粘一段文字。');
      return;
    }
    if (!title) {
      const firstLine = text.trim().split('\n')[0].trim();
      title = firstLine.slice(0, 18) || '粘贴的书';
    }
    const btn = $('btn-paste-create');
    btn.disabled = true;
    try {
      setImportStatus('整理正文与分页…');
      const book = await Library.importPaste(title, text, setImportStatus);
      await finishImport(book);
      $('paste-text').value = '';
      $('paste-title').value = '';
      setImportStatus('');
    } catch (err) {
      setImportStatus('建书失败：' + errorText(err));
    } finally {
      btn.disabled = false;
    }
  }

  async function handleFile(file, kind) {
    if (!file) return;
    setImportStatus('读取 ' + file.name + '…');
    try {
      let book;
      if (kind === 'txt') book = await Library.importTxt(file, setImportStatus);
      else book = await Library.importEpub(file, setImportStatus);
      await finishImport(book);
    } catch (err) {
      setImportStatus('导入失败：' + errorText(err));
    }
  }

  async function handleImages(files) {
    if (!files.length) return;
    setImportStatus('准备识别 ' + files.length + ' 张图片…');
    try {
      const results = await Library.ocrImages(files, setImportStatus);
      App.ocrResults = results;
      renderOcrSheet(results);
      openSheet('sheet-ocr');
    } catch (err) {
      setImportStatus('识别失败：' + errorText(err));
    }
  }

  function renderOcrSheet(results) {
    const list = $('ocr-list');
    list.innerHTML = '';
    results.forEach((item, index) => {
      const row = document.createElement('div');
      row.className = 'ocr-item';
      if (item.previewUrl) {
        const img = document.createElement('img');
        img.src = item.previewUrl;
        img.alt = '第 ' + (index + 1) + ' 张';
        row.appendChild(img);
      }
      const area = document.createElement('textarea');
      area.value = item.text || '';
      area.dataset.index = String(index);
      row.appendChild(area);
      list.appendChild(row);
    });
    const first = results[0];
    $('ocr-title').value = first && first.title ? first.title : '拍下来的书';
    $('ocr-status').textContent = '';
  }

  async function handleOcrConfirm() {
    const areas = $('ocr-list').querySelectorAll('textarea');
    areas.forEach((area) => {
      const index = Number(area.dataset.index);
      if (!Number.isNaN(index) && App.ocrResults[index]) App.ocrResults[index].text = area.value;
    });
    const title = $('ocr-title').value.trim();
    if (!title) {
      $('ocr-status').textContent = '先给这本书起个名字。';
      return;
    }
    const btn = $('btn-ocr-confirm');
    btn.disabled = true;
    try {
      $('ocr-status').textContent = '建书中…';
      const book = await Library.buildBookFromOcr(App.ocrResults, title);
      await finishImport(book);
      $('ocr-status').textContent = '';
      App.ocrResults = [];
    } catch (err) {
      $('ocr-status').textContent = '建书失败：' + errorText(err);
    } finally {
      btn.disabled = false;
    }
  }

  /* ---------- 设置 ---------- */

  const SETTING_FIELDS = [
    ['set-key', 'apiKey'],
    ['set-base', 'baseUrl'],
    ['set-model', 'model'],
    ['set-persona', 'persona'],
    ['set-ai-history-limit', 'aiHistoryLimit'],
    ['set-vkey', 'visionKey'],
    ['set-vbase', 'visionBase'],
    ['set-vmodel', 'visionModel']
  ];

  function fillSettings() {
    const s = Store.getSettings();
    const readerPersonalization = $('reader-personalization');
    if (readerPersonalization) readerPersonalization.hidden = App.layer !== 'reader';
    SETTING_FIELDS.forEach(([id, key]) => {
      const el = $(id);
      if (el) el.value = s[key] !== undefined && s[key] !== null ? s[key] : '';
    });
    $('set-bg-opacity').value = String(Math.round((s.bgOpacity === undefined ? 0.4 : s.bgOpacity) * 100));
    $('bg-opacity-text').textContent = $('set-bg-opacity').value + '%';
    applyBackground();
    const vol = Math.round((s.volume === undefined ? 0.6 : s.volume) * 100);
    $('set-volume').value = String(vol);
    $('volume-text').textContent = vol + '%';
    $('btn-loop').textContent = s.loop ? '循环开' : '循环关';
    $('bgm-name').textContent = s.bgmName
      ? '当前音乐：' + s.bgmName + '（存在本机）'
      : '还没有上传音乐。音乐只存在本机，不会自动播放。';
    if (App.layer !== 'reader') applyTheme(s.theme);
    applyFontScale(s.fontScale);
  }

  function bindSettings() {
    SETTING_FIELDS.forEach(([id, key]) => {
      const el = $(id);
      if (!el) return;
      el.addEventListener('change', () => {
        let value = el.value.trim();
        if (key === 'aiHistoryLimit') {
          const parsed = Number.parseInt(value, 10);
          value = Number.isFinite(parsed) ? Math.min(100, Math.max(2, parsed)) : 50;
          el.value = String(value);
        }
        Store.saveSettings({ [key]: value });
        $('settings-status').textContent = '已保存 ' + formatDate(Date.now());
      });
    });

    $('seg-font').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-font]');
      if (!btn) return;
      const scale = Number(btn.dataset.font);
      Store.saveSettings({ fontScale: scale });
      applyFontScale(scale);
      if (App.layer === 'reader' && global.Reader && global.Reader.setFontScale) global.Reader.setFontScale(scale);
    });

    $('seg-theme').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-theme]');
      if (!btn) return;
      const theme = btn.dataset.theme;
      if (App.layer === 'reader' && global.Reader && global.Reader.setTheme) {
        global.Reader.setTheme(theme);
      } else {
        Store.saveSettings({ theme: theme });
        applyTheme(theme);
      }
    });

    $('set-volume').addEventListener('input', () => {
      AudioEngine.setVolume(Number($('set-volume').value) / 100);
    });

    $('file-bg').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        await setBackground(file);
        toast('背景已换好，透明度可以慢慢调');
      } catch (err) {
        toastLong('背景设置失败：' + errorText(err));
      }
    });

    $('set-bg-opacity').addEventListener('input', () => {
      setBackgroundOpacity(Number($('set-bg-opacity').value) / 100, false);
    });
    $('set-bg-opacity').addEventListener('change', () => {
      setBackgroundOpacity(Number($('set-bg-opacity').value) / 100, true);
    });

    $('btn-bg-remove').addEventListener('click', async () => {
      await removeBackground();
      toast('背景已清除，回到主题底色');
    });

    $('btn-loop').addEventListener('click', () => {
      const s = Store.getSettings();
      AudioEngine.setLoop(s.loop === false);
    });

    $('file-bgm').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      if (!file) return;
      try {
        $('bgm-name').textContent = '正在保存 ' + file.name + '…';
        await AudioEngine.addFile(file);
        fillSettings();
        toast('已加入曲库，阅读页右下角可以选来听');
      } catch (err) {
        $('bgm-name').textContent = '保存失败：' + errorText(err);
      }
    });

    $('btn-bgm-remove').addEventListener('click', async () => {
      const key = AudioEngine.currentKey() || Store.getSettings().bgmKey;
      if (key) await AudioEngine.remove(key);
      else await AudioEngine.clear();
      fillSettings();
      toast('音乐已清除');
    });
  }

  /* ---------- 选中文字菜单 ---------- */

  function hideSelectionMenu(clearSelection) {
    const menu = $('selection-menu');
    menu.classList.remove('show');
    App._selection = '';
    if (clearSelection !== false) {
      const selection = window.getSelection();
      if (selection && selection.toString()) selection.removeAllRanges();
    }
  }

  function showSelectionMenu(rect, text) {
    const menu = $('selection-menu');
    App._selection = text;
    menu.classList.add('show');
    const width = menu.offsetWidth || 200;
    const height = menu.offsetHeight || 38;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = rect.left + rect.width / 2;
    left = Math.max(width / 2 + 10, Math.min(vw - width / 2 - 10, left));
    let top = rect.top - 10;
    if (top - height < 64) top = rect.bottom + height + 16;
    top = Math.max(height + 64, Math.min(vh - 10, top));
    menu.style.left = left + 'px';
    menu.style.top = top + 'px';
  }

  function bindSelectionMenu() {
    $('selection-menu').addEventListener('click', (e) => {
      const btn = e.target.closest('button[data-act]');
      if (!btn) return;
      const act = btn.dataset.act;
      const quote = App._selection || '';
      hideSelectionMenu();
      if (!quote) return;
      if (act === 'translate') Reader.translateQuote(quote);
      else if (act === 'lookup') Reader.lookupQuote(quote);
      else if (act === 'ask') Reader.askAboutQuote(quote);
      else if (act === 'note') Reader.startNote(quote);
      else if (act === 'star') Reader.starQuote(quote);
    });

    document.addEventListener('pointerdown', (e) => {
      const menu = $('selection-menu');
      if (!menu.classList.contains('show')) return;
      if (e.target.closest('#selection-menu')) return;
      hideSelectionMenu();
    });
  }

  /* ---------- 绑定 ---------- */

  function bindGlobal() {
    document.querySelectorAll('.nav-btn').forEach((btn) => {
      btn.addEventListener('click', () => showTab(btn.dataset.tab));
    });

    $('btn-add-book').addEventListener('click', () => openSheet('sheet-import'));
    $('btn-first-import').addEventListener('click', () => openSheet('sheet-import'));
    $('btn-settings').addEventListener('click', () => {
      fillSettings();
      openSheet('sheet-settings');
    });
    $('btn-profile-settings').addEventListener('click', () => {
      fillSettings();
      openSheet('sheet-settings');
    });

    $('backdrop').addEventListener('click', () => {
      closeSheets();
      hideSelectionMenu();
    });

    document.addEventListener('click', (e) => {
      const closeBtn = e.target.closest('[data-close]');
      if (closeBtn) {
        e.preventDefault();
        closeSheets();
      }
    });

    $('btn-paste-create').addEventListener('click', handlePasteCreate);

    $('file-txt').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      handleFile(file, 'txt');
    });

    $('file-epub').addEventListener('change', (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      handleFile(file, 'epub');
    });

    $('file-image').addEventListener('change', (e) => {
      const files = e.target.files;
      const list = files ? Array.from(files) : [];
      e.target.value = '';
      handleImages(list);
    });

    $('btn-ocr-confirm').addEventListener('click', handleOcrConfirm);

    $('menu-read').addEventListener('click', () => {
      const id = App._menuBookId;
      closeSheets();
      if (id) Reader.open(id);
    });

    $('menu-rename').addEventListener('click', async () => {
      const id = App._menuBookId;
      if (!id) return;
      const book = await Store.getBook(id);
      if (!book) return;
      $('rename-input').value = book.title;
      openSheet('sheet-rename');
    });

    $('btn-rename-save').addEventListener('click', async () => {
      const id = App._menuBookId;
      const title = $('rename-input').value.trim();
      if (!id || !title) return;
      await Store.updateBook(id, { title: title });
      closeSheets();
      await renderShelf();
      if (global.Home) Home.render();
      if (App.currentBookId === id) Reader.reloadMetadata();
      toast('书名已改为《' + title + '》');
    });

    $('file-book-cover').addEventListener('change', async (e) => {
      const file = e.target.files && e.target.files[0];
      e.target.value = '';
      const id = App._menuBookId;
      if (!file || !id) return;
      try {
        const coverDataUrl = await imageFileToCover(file);
        await Store.updateBook(id, { coverDataUrl: coverDataUrl });
        closeSheets();
        await renderShelf();
        if (global.Home) Home.render();
        toast('封面已更新');
      } catch (err) {
        toast('封面更新失败：' + errorText(err), 3500);
      }
    });

    $('menu-remove-cover').addEventListener('click', async () => {
      const id = App._menuBookId;
      if (!id) return;
      await Store.updateBook(id, { coverDataUrl: '' });
      closeSheets();
      await renderShelf();
      if (global.Home) Home.render();
      toast('已恢复默认封面');
    });

    $('shelf-search').addEventListener('input', (e) => {
      App.shelfQuery = e.target.value || '';
      $('shelf-search-clear').hidden = !App.shelfQuery;
      renderShelf();
    });
    $('shelf-search-clear').addEventListener('click', () => {
      $('shelf-search').value = '';
      App.shelfQuery = '';
      $('shelf-search-clear').hidden = true;
      renderShelf();
    });
    $('shelf-filter').addEventListener('change', (e) => {
      App.shelfFilter = e.target.value;
      renderShelf();
    });
    $('shelf-sort').addEventListener('change', (e) => {
      App.shelfSort = e.target.value;
      renderShelf();
    });

    $('menu-journal').addEventListener('click', () => {
      const id = App._menuBookId;
      closeSheets();
      if (id) Journal.open(id);
    });

    $('menu-delete').addEventListener('click', async () => {
      const id = App._menuBookId;
      if (!id) return;
      const book = await Store.getBook(id);
      if (!book) return;
      closeSheets();
      const ok = await confirmDialog('删除《' + book.title + '》？这本书的批注、金句和对话会一起删掉，不能恢复。');
      if (!ok) return;
      await Store.deleteBook(id);
      if (App.currentBookId === id) App.currentBookId = null;
      if (App.journalBookId === id) App.journalBookId = '';
      await renderShelf();
      if (global.Home) Home.render();
      toast('已删除《' + book.title + '》');
    });

    $('confirm-cancel').addEventListener('click', () => settleConfirm(false));
    $('confirm-ok').addEventListener('click', () => settleConfirm(true));
    $('modal-confirm').addEventListener('click', (e) => {
      if (e.target.id === 'modal-confirm') settleConfirm(false);
    });

    bindSelectionMenu();
    bindSettings();

    window.addEventListener('beforeunload', () => {
      if (App.layer === 'reader') Reader.persistProgress();
      if (global.Journal) Journal.saveLayoutNow();
    });
  }

  function boot() {
    const settings = applySettings();
    if (!settings.joinDate) {
      Store.saveSettings({ joinDate: Store.dateKey() });
    }
    applyBackground();
    bindGlobal();
    if (typeof AudioEngine !== 'undefined') AudioEngine.init();

    showTab('home');

    const splash = $('splash');
    setTimeout(() => splash.classList.add('open'), 850);
    setTimeout(() => splash.classList.add('done'), 1280);
  }

  App.toast = toast;
  App.toastLong = (msg) => toast(msg, 5000);
  App.confirm = confirmDialog;
  App.showTab = showTab;
  App.openLayer = openLayer;
  App.closeLayer = closeLayer;
  App.refreshTab = refreshTab;
  App.openSheet = openSheet;
  App.openDrawer = openDrawer;
  App.closeSheets = closeSheets;
  App.renderShelf = renderShelf;
  App.fillSettings = fillSettings;
  App.hideSelectionMenu = hideSelectionMenu;
  App.showSelectionMenu = showSelectionMenu;
  App.applyTheme = applyTheme;
  App.applyFontScale = applyFontScale;
  App.applyBackground = applyBackground;
  App.setBackground = setBackground;
  App.removeBackground = removeBackground;
  App.setBackgroundOpacity = setBackgroundOpacity;
  App.formatDate = formatDate;
  App.errorText = errorText;
  App.bookProgressPercent = bookProgressPercent;
  App.coverTone = coverTone;
  App.setImportStatus = setImportStatus;

  global.App = App;

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', boot);
  } else {
    boot();
  }
})(window);
