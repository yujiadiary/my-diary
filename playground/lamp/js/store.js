/* 灯下 · 数据层
 * 唯一的数据出口。其它模块一律不允许直接使用 indexedDB / localStorage。
 * IndexedDB: readingApp v2
 *   books     keyPath: id
 *   notes     keyPath: id      index: bookId
 *   memories  keyPath: id      index: bookId
 *   chats     keyPath: id      index: bookId
 *   assets    keyPath: key     （封面图、背景音乐、头像、手帐布局等二进制）
 *   logs      keyPath: date    （每天读了几页，用于首页统计和连续阅读）
 * 设置：localStorage key = "readingApp.settings"
 */
(function (global) {
  'use strict';

  const DB_NAME = 'readingApp';
  const DB_VERSION = 2;
  const SETTINGS_KEY = 'readingApp.settings';

  const DEFAULT_SETTINGS = {
    name: '加加',
    joinDate: '',
    avatarName: '',
    apiKey: '',
    baseUrl: '',
    model: '',
    visionKey: '',
    visionBase: '',
    visionModel: '',
    persona: '你是读者的 AI 陪读搭子。你和读者一起看书，记得住读过的内容。语气自然不生硬，像朋友聊天。遇到书中的伏笔、人物、金句，会主动点出来和读者讨论。',
    fontScale: 1,
    theme: 'day',
    bgOpacity: 0.4,
    bgName: '',
    volume: 0.6,
    loop: true,
    bgmName: '',
    memoryOrganizedAt: 0,
    aiHistoryLimit: 50
  };

  let dbPromise = null;

  function openDB() {
    if (dbPromise) return dbPromise;
    dbPromise = new Promise((resolve, reject) => {
      const req = indexedDB.open(DB_NAME, DB_VERSION);
      req.onupgradeneeded = () => {
        const db = req.result;
        if (!db.objectStoreNames.contains('books')) {
          db.createObjectStore('books', { keyPath: 'id' });
        }
        if (!db.objectStoreNames.contains('notes')) {
          const s = db.createObjectStore('notes', { keyPath: 'id' });
          s.createIndex('bookId', 'bookId', { unique: false });
        }
        if (!db.objectStoreNames.contains('memories')) {
          const s = db.createObjectStore('memories', { keyPath: 'id' });
          s.createIndex('bookId', 'bookId', { unique: false });
        }
        if (!db.objectStoreNames.contains('chats')) {
          const s = db.createObjectStore('chats', { keyPath: 'id' });
          s.createIndex('bookId', 'bookId', { unique: false });
        }
        if (!db.objectStoreNames.contains('assets')) {
          db.createObjectStore('assets', { keyPath: 'key' });
        }
        if (!db.objectStoreNames.contains('logs')) {
          db.createObjectStore('logs', { keyPath: 'date' });
        }
      };
      req.onsuccess = () => resolve(req.result);
      req.onerror = () => reject(req.error);
      // 另一个标签页占着旧版本时会一直卡住，这里转成明确错误，界面能提示刷新
      req.onblocked = () => {
        dbPromise = null;
        reject(new Error('数据库被其他标签页占用，请关掉灯下的其他标签页后刷新'));
      };
    });
    return dbPromise;
  }

  function reqToPromise(request) {
    return new Promise((resolve, reject) => {
      request.onsuccess = () => resolve(request.result);
      request.onerror = () => reject(request.error);
    });
  }

  async function withStore(name, mode, fn) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction(name, mode);
      const store = tx.objectStore(name);
      let result;
      try {
        result = fn(store);
      } catch (err) {
        reject(err);
        return;
      }
      tx.oncomplete = () => resolve(result && result.__value !== undefined ? result.__value : result);
      tx.onerror = () => reject(tx.error);
      tx.onabort = () => reject(tx.error);
    });
  }

  /* ---------- 基础工具 ---------- */

  function uid(prefix) {
    const rnd = Math.random().toString(36).slice(2, 8);
    return (prefix || 'id') + '_' + Date.now().toString(36) + rnd;
  }

  // 旧版思路：title + 正文前 80 字 → 简单哈希，得到稳定 id
  function makeBookId(title, text) {
    const seed = String(title || '') + '|' + String(text || '').slice(0, 80);
    let h1 = 0x811c9dc5;
    let h2 = 0x1000193;
    for (let i = 0; i < seed.length; i++) {
      const c = seed.charCodeAt(i);
      h1 = (h1 ^ c) * 16777619;
      h2 = (h2 * 31 + c) >>> 0;
      h1 = h1 >>> 0;
    }
    return 'bk_' + h1.toString(36) + h2.toString(36);
  }

  /* ---------- 书籍 ---------- */

  async function listBooks() {
    const list = await withStore('books', 'readonly', (s) => reqToPromise(s.getAll()));
    return (list || []).sort((a, b) => (b.lastReadAt || b.addedAt || 0) - (a.lastReadAt || a.addedAt || 0));
  }

  async function getBook(id) {
    return withStore('books', 'readonly', (s) => reqToPromise(s.get(id)));
  }

  async function saveBook(book) {
    await withStore('books', 'readwrite', (s) => reqToPromise(s.put(book)));
    return book;
  }

  async function deleteBook(id) {
    // 级联删除本书的批注、记忆、对话
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction(['books', 'notes', 'memories', 'chats'], 'readwrite');
      tx.objectStore('books').delete(id);
      ['notes', 'memories', 'chats'].forEach((name) => {
        const idx = tx.objectStore(name).index('bookId');
        const cursorReq = idx.openKeyCursor(IDBKeyRange.only(id));
        cursorReq.onsuccess = () => {
          const cursor = cursorReq.result;
          if (cursor) {
            tx.objectStore(name).delete(cursor.primaryKey);
            cursor.continue();
          }
        };
      });
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function updateBook(id, patch) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('books', 'readwrite');
      const store = tx.objectStore('books');
      const getReq = store.get(id);
      getReq.onsuccess = () => {
        const book = getReq.result;
        if (!book) {
          reject(new Error('书不存在: ' + id));
          return;
        }
        Object.assign(book, patch);
        store.put(book);
      };
      getReq.onerror = () => reject(getReq.error);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  /* ---------- 批注 ---------- */

  async function listNotes(bookId) {
    const list = await withStore('notes', 'readonly', (s) =>
      bookId ? reqToPromise(s.index('bookId').getAll(IDBKeyRange.only(bookId))) : reqToPromise(s.getAll())
    );
    return (list || []).sort((a, b) => b.createdAt - a.createdAt);
  }

  async function addNote(note) {
    const record = Object.assign(
      {
        id: uid('nt'),
        bookId: '',
        chapterIdx: 0,
        pageIdx: 0,
        quote: '',
        body: '',
        createdAt: Date.now(),
        type: 'manual',
        style: 'thought'
      },
      note
    );
    await withStore('notes', 'readwrite', (s) => reqToPromise(s.put(record)));
    return record;
  }

  async function deleteNote(id) {
    await withStore('notes', 'readwrite', (s) => reqToPromise(s.delete(id)));
  }

  async function updateNote(id, patch) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('notes', 'readwrite');
      const store = tx.objectStore('notes');
      const getReq = store.get(id);
      getReq.onsuccess = () => {
        const record = getReq.result;
        if (!record) {
          reject(new Error('批注不存在: ' + id));
          return;
        }
        Object.assign(record, patch || {});
        store.put(record);
      };
      getReq.onerror = () => reject(getReq.error);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  /* ---------- 记忆 / 金句 ---------- */

  async function listMemories(bookId) {
    const list = await withStore('memories', 'readonly', (s) =>
      bookId ? reqToPromise(s.index('bookId').getAll(IDBKeyRange.only(bookId))) : reqToPromise(s.getAll())
    );
    return (list || []).sort((a, b) => b.createdAt - a.createdAt);
  }

  async function addMemory(memory) {
    const now = Date.now();
    const record = Object.assign(
      {
        id: uid('mm'),
        bookId: '',
        bookTitle: '',
        chapterIdx: 0,
        pageIdx: 0,
        quote: '',
        thought: '',
        tags: [],
        createdAt: now,
        updatedAt: now,
        source: 'manual'
      },
      memory
    );
    if (!Array.isArray(record.tags)) record.tags = [];
    if (!record.updatedAt) record.updatedAt = record.createdAt || now;
    await withStore('memories', 'readwrite', (s) => reqToPromise(s.put(record)));
    return record;
  }

  async function updateMemory(id, patch) {
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('memories', 'readwrite');
      const store = tx.objectStore('memories');
      const getReq = store.get(id);
      getReq.onsuccess = () => {
        const record = getReq.result;
        if (!record) {
          reject(new Error('记忆不存在: ' + id));
          return;
        }
        Object.assign(record, patch || {});
        record.updatedAt = Date.now();
        store.put(record);
      };
      getReq.onerror = () => reject(getReq.error);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function deleteMemory(id) {
    await withStore('memories', 'readwrite', (s) => reqToPromise(s.delete(id)));
  }

  // 在同一个 IndexedDB 事务内合并记忆并删除来源，避免出现只删不存的半成品。
  async function mergeMemories(ids) {
    const uniqueIds = Array.from(new Set((ids || []).filter(Boolean)));
    if (uniqueIds.length < 2 || uniqueIds.length > 20) {
      throw new Error('请选择 2–20 条记忆进行合并');
    }
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('memories', 'readwrite');
      const store = tx.objectStore('memories');
      const records = [];
      let pending = uniqueIds.length;
      let failed = false;
      let mergedResult = null;
      uniqueIds.forEach((id) => {
        const req = store.get(id);
        req.onsuccess = () => {
          if (failed) return;
          if (!req.result) {
            failed = true;
            try { tx.abort(); } catch (e) { /* transaction may already be inactive */ }
            reject(new Error('有一条记忆已不存在，请刷新后重试'));
            return;
          }
          records.push(req.result);
          pending -= 1;
          if (pending !== 0) return;
          const bookIds = new Set(records.map((item) => item.bookId || ''));
          if (bookIds.size !== 1) {
            failed = true;
            try { tx.abort(); } catch (e) { /* transaction may already be inactive */ }
            reject(new Error('只能合并同一本书（或同为通用记忆）的内容'));
            return;
          }
          const uniqueText = (values) => {
            const seen = new Set();
            return values.map((value) => String(value || '').trim()).filter((value) => {
              if (!value) return false;
              const key = value.replace(/\s+/g, ' ').toLowerCase();
              if (seen.has(key)) return false;
              seen.add(key);
              return true;
            });
          };
          const merged = {
            id: uid('mm'),
            bookId: records[0].bookId || '',
            bookTitle: records.find((item) => item.bookTitle)?.bookTitle || '',
            chapterIdx: records[0].chapterIdx || 0,
            pageIdx: records[0].pageIdx || 0,
            quote: uniqueText(records.map((item) => item.quote)).join('\n\n'),
            thought: uniqueText(records.map((item) => item.thought)).join('\n\n'),
            tags: Array.from(new Set(records.flatMap((item) => Array.isArray(item.tags) ? item.tags : []).map((tag) => String(tag).trim()).filter(Boolean))),
            createdAt: Math.min(...records.map((item) => item.createdAt || Date.now())),
            updatedAt: Date.now(),
            source: 'merged',
            aiExcluded: records.some((item) => item.aiExcluded),
            aiPinned: !records.some((item) => item.aiExcluded) && records.some((item) => item.aiPinned),
            mergedFrom: uniqueIds.slice()
          };
          store.put(merged);
          uniqueIds.forEach((id) => store.delete(id));
          mergedResult = merged;
        };
        req.onerror = () => {
          failed = true;
          try { tx.abort(); } catch (e) { /* transaction may already be inactive */ }
          reject(req.error || new Error('读取待合并记忆失败'));
        };
      });
      tx.oncomplete = () => resolve(mergedResult);
      tx.onerror = () => { if (!failed) reject(tx.error || new Error('合并记忆失败')); };
      tx.onabort = () => { if (!failed) reject(tx.error || new Error('合并事务已取消')); };
    });
  }

  /* ---------- AI 对话 ---------- */

  async function listChats(bookId) {
    const list = await withStore('chats', 'readonly', (s) =>
      bookId ? reqToPromise(s.index('bookId').getAll(IDBKeyRange.only(bookId))) : reqToPromise(s.getAll())
    );
    return (list || []).sort((a, b) => a.createdAt - b.createdAt);
  }

  async function addChat(chat) {
    const record = Object.assign(
      {
        id: uid('ch'),
        bookId: '',
        role: 'user',
        content: '',
        createdAt: Date.now()
      },
      chat
    );
    await withStore('chats', 'readwrite', (s) => reqToPromise(s.put(record)));
    return record;
  }

  async function clearChats(bookId) {
    const db = await openDB();
    await new Promise((resolve, reject) => {
      const tx = db.transaction('chats', 'readwrite');
      const idx = tx.objectStore('chats').index('bookId');
      const cursorReq = idx.openKeyCursor(IDBKeyRange.only(bookId));
      cursorReq.onsuccess = () => {
        const cursor = cursorReq.result;
        if (cursor) {
          tx.objectStore('chats').delete(cursor.primaryKey);
          cursor.continue();
        }
      };
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  /* ---------- 阅读记录（每天读了几页） ---------- */

  function dateKey(ts) {
    const d = ts ? new Date(ts) : new Date();
    const pad = (n) => String(n).padStart(2, '0');
    return d.getFullYear() + '-' + pad(d.getMonth() + 1) + '-' + pad(d.getDate());
  }

  async function bumpReadPages(count) {
    const key = dateKey();
    const db = await openDB();
    return new Promise((resolve, reject) => {
      const tx = db.transaction('logs', 'readwrite');
      const store = tx.objectStore('logs');
      const getReq = store.get(key);
      getReq.onsuccess = () => {
        const record = getReq.result || { date: key, pages: 0 };
        record.pages = (record.pages || 0) + (count || 1);
        record.updatedAt = Date.now();
        store.put(record);
      };
      getReq.onerror = () => reject(getReq.error);
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
  }

  async function listLogs() {
    const list = await withStore('logs', 'readonly', (s) => reqToPromise(s.getAll()));
    return (list || []).sort((a, b) => (a.date < b.date ? 1 : -1));
  }

  async function getTodayPages() {
    const record = await withStore('logs', 'readonly', (s) => reqToPromise(s.get(dateKey())));
    return record ? record.pages || 0 : 0;
  }

  /* ---------- 清空 / 导出 ---------- */

  async function clearAll() {
    const db = await openDB();
    const names = ['books', 'notes', 'memories', 'chats', 'assets', 'logs'];
    await new Promise((resolve, reject) => {
      const tx = db.transaction(names, 'readwrite');
      names.forEach((name) => tx.objectStore(name).clear());
      tx.oncomplete = () => resolve();
      tx.onerror = () => reject(tx.error);
    });
    localStorage.removeItem(SETTINGS_KEY);
  }

  async function listAssets() {
    const list = await withStore('assets', 'readonly', (s) => reqToPromise(s.getAll()));
    return list || [];
  }

  // 原子替换全部业务数据。IndexedDB 事务失败时，清空和写入会整体回滚。
  async function replaceAllData(data) {
    const payload = data || {};
    const names = ['books', 'notes', 'memories', 'chats', 'assets', 'logs'];
    const rows = {
      books: payload.books || [],
      notes: payload.notes || [],
      memories: payload.memories || [],
      chats: payload.chats || [],
      assets: payload.assets || [],
      logs: payload.logs || []
    };
    const oldSettings = getSettings();
    const nextSettings = Object.assign({}, oldSettings, payload.settings || {});
    // 密钥只保留本机现有值，不允许备份文件覆盖或清空。
    nextSettings.apiKey = oldSettings.apiKey || '';
    nextSettings.visionKey = oldSettings.visionKey || '';
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(nextSettings));

    try {
      const db = await openDB();
      await new Promise((resolve, reject) => {
        const tx = db.transaction(names, 'readwrite');
        try {
          names.forEach((name) => {
            const store = tx.objectStore(name);
            store.clear();
            rows[name].forEach((record) => store.put(record));
          });
        } catch (err) {
          try { tx.abort(); } catch (abortErr) { /* transaction may already be inactive */ }
          reject(err);
          return;
        }
        tx.oncomplete = () => resolve();
        tx.onerror = () => reject(tx.error || new Error('恢复数据事务失败'));
        tx.onabort = () => reject(tx.error || new Error('恢复数据事务已取消'));
      });
    } catch (err) {
      // IndexedDB 写入失败时恢复旧设置；事务本身会回滚所有仓库。
      localStorage.setItem(SETTINGS_KEY, JSON.stringify(oldSettings));
      throw err;
    }
  }

  /* ---------- 二进制资源 ---------- */

  async function putAsset(key, blob, meta) {
    await withStore('assets', 'readwrite', (s) =>
      reqToPromise(s.put({ key: key, blob: blob, meta: meta || {}, savedAt: Date.now() }))
    );
  }

  async function getAsset(key) {
    const rec = await withStore('assets', 'readonly', (s) => reqToPromise(s.get(key)));
    return rec || null;
  }

  async function deleteAsset(key) {
    await withStore('assets', 'readwrite', (s) => reqToPromise(s.delete(key)));
  }

  /* ---------- 设置 ---------- */

  function getSettings() {
    let saved = {};
    try {
      saved = JSON.parse(localStorage.getItem(SETTINGS_KEY) || '{}') || {};
    } catch (err) {
      saved = {};
    }
    return Object.assign({}, DEFAULT_SETTINGS, saved);
  }

  function saveSettings(patch) {
    const next = Object.assign({}, getSettings(), patch || {});
    localStorage.setItem(SETTINGS_KEY, JSON.stringify(next));
    return next;
  }

  global.Store = {
    openDB: openDB,
    uid: uid,
    makeBookId: makeBookId,
    listBooks: listBooks,
    getBook: getBook,
    saveBook: saveBook,
    updateBook: updateBook,
    deleteBook: deleteBook,
    listNotes: listNotes,
    addNote: addNote,
    updateNote: updateNote,
    deleteNote: deleteNote,
    listMemories: listMemories,
    addMemory: addMemory,
    updateMemory: updateMemory,
    deleteMemory: deleteMemory,
    mergeMemories: mergeMemories,
    listChats: listChats,
    addChat: addChat,
    clearChats: clearChats,
    bumpReadPages: bumpReadPages,
    listLogs: listLogs,
    getTodayPages: getTodayPages,
    dateKey: dateKey,
    putAsset: putAsset,
    getAsset: getAsset,
    deleteAsset: deleteAsset,
    listAssets: listAssets,
    replaceAllData: replaceAllData,
    clearAll: clearAll,
    getSettings: getSettings,
    saveSettings: saveSettings,
    DEFAULT_SETTINGS: DEFAULT_SETTINGS
  };
})(window);
