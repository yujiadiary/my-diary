/* 灯下 · 导入与解析
 * TXT / EPUB / 粘贴 / 图片(OCR) → book 对象（含分页结果）
 * EPUB 解析：自己读 zip 中央目录 + DecompressionStream 解 deflate，不依赖任何库。
 */
(function (global) {
  'use strict';

  const PAGE_SIZE = 500;

  const BLOCK_TAGS = new Set([
    'P', 'DIV', 'SECTION', 'ARTICLE', 'MAIN', 'HEADER', 'FOOTER', 'ASIDE',
    'H1', 'H2', 'H3', 'H4', 'H5', 'H6', 'LI', 'UL', 'OL', 'BLOCKQUOTE',
    'PRE', 'TABLE', 'TR', 'TD', 'TH', 'FIGURE', 'FIGCAPTION', 'HR'
  ]);

  /* ---------- 文本解码 ---------- */

  function decodeBuffer(buffer) {
    const bytes = new Uint8Array(buffer);
    try {
      return new TextDecoder('utf-8', { fatal: true }).decode(bytes);
    } catch (err) {
      try {
        return new TextDecoder('gbk').decode(bytes);
      } catch (err2) {
        return new TextDecoder('utf-8').decode(bytes);
      }
    }
  }

  function normalizeText(text) {
    return String(text || '')
      .replace(/\r\n?/g, '\n')
      .replace(/\u00a0/g, ' ')
      .replace(/[ \t]+/g, ' ')
      .split('\n')
      .map((line) => line.trim())
      .join('\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  function htmlToText(html) {
    const doc = new DOMParser().parseFromString(html, 'text/html');
    doc.querySelectorAll('script,style,noscript,svg,head').forEach((n) => n.remove());
    const out = [];
    (function walk(node) {
      if (node.nodeType === 3) {
        out.push(node.nodeValue);
        return;
      }
      if (node.nodeType !== 1) return;
      if (node.tagName === 'BR') {
        out.push('\n');
        return;
      }
      const isBlock = BLOCK_TAGS.has(node.tagName);
      if (isBlock) out.push('\n');
      for (let i = 0; i < node.childNodes.length; i++) walk(node.childNodes[i]);
      if (isBlock) out.push('\n');
    })(doc.body || doc.documentElement);
    return normalizeText(out.join(''));
  }

  /* ---------- 分页 ---------- */

  const BREAK_CHARS = '。！？；…”』」.!?;:';

  // 按当前屏幕与字号估算一页能放多少字（导入时算一次）
  // 旧版固定 500 字，在手机上会溢出被裁掉，所以这里按实际版心估算。
  function measurePageCapacity() {
    let el = null;
    try {
      el = document.getElementById('page-text');
    } catch (err) {
      el = null;
    }
    if (!el) return PAGE_SIZE;
    const rect = el.getBoundingClientRect();
    if (!rect || rect.width < 120 || rect.height < 120) return PAGE_SIZE;
    const style = window.getComputedStyle(el);
    const fontPx = parseFloat(style.fontSize) || 17;
    const lh = parseFloat(style.lineHeight);
    const lineHeight = Number.isFinite(lh) ? lh : fontPx * 1.92;
    const usableWidth = rect.width - 44;
    const usableHeight = rect.height - 34;
    const perLine = Math.max(8, Math.floor(usableWidth / fontPx));
    const lines = Math.max(4, Math.floor(usableHeight / lineHeight));
    const capacity = Math.floor(perLine * lines * 0.92);
    return Math.max(300, Math.min(760, capacity));
  }

  function splitIntoPages(text, size) {
    const source = String(text || '').trim();
    const PAGE = size || PAGE_SIZE;
    if (!source) return [];
    const pages = [];
    let start = 0;
    while (start < source.length) {
      let end = Math.min(start + PAGE, source.length);
      if (end < source.length) {
        const floor = Math.max(start + Math.floor(PAGE * 0.75), end - 120);
        for (let i = end - 1; i >= floor; i--) {
          if (BREAK_CHARS.indexOf(source[i]) >= 0) {
            end = i + 1;
            break;
          }
        }
      }
      const chunk = source.slice(start, end).trim();
      if (chunk) pages.push(chunk);
      start = end;
      while (start < source.length && source[start] === '\n') start++;
    }
    return pages;
  }

  // chapters: [{title, text}] → {pages: [string], chapterStart: [number]}
  function paginate(chapters, size) {
    const pages = [];
    const chapterStart = [];
    chapters.forEach((chapter) => {
      chapterStart.push(pages.length);
      const chapterPages = splitIntoPages(chapter.text, size);
      chapterPages.forEach((p) => pages.push(p));
    });
    return { pages: pages, chapterStart: chapterStart };
  }

  /* ---------- 章节切分（TXT / 粘贴） ---------- */

  const HEADING_RE = new RegExp(
    '^\\s{0,3}(' +
      '第[零一二三四五六七八九十百千万两〇0-9]{1,10}[章节回卷篇部集]' +
      '|序[章言]?|自序|前言|后记|尾声|楔子|引子' +
      '|Chapter\\s+[0-9IVXLC]+' +
      ')\\s*[^\\n]{0,40}$'
  );

  function splitChapters(text, fallbackTitle) {
    const lines = normalizeText(text).split('\n');
    const chapters = [];
    let current = { title: fallbackTitle || '正文', lines: [] };
    let hasHeading = false;

    lines.forEach((line) => {
      const trimmed = line.trim();
      if (trimmed && trimmed.length <= 44 && HEADING_RE.test(trimmed)) {
        if (current.lines.join('').trim()) chapters.push(current);
        current = { title: trimmed, lines: [] };
        hasHeading = true;
        return;
      }
      current.lines.push(line);
    });
    if (current.lines.join('').trim() || chapters.length === 0) chapters.push(current);

    const cleaned = chapters
      .map((c, i) => ({
        title: (c.title || '第 ' + (i + 1) + ' 章').trim(),
        text: normalizeText(c.lines.join('\n'))
      }))
      .filter((c) => c.text.length > 0);

    if (!hasHeading && cleaned.length === 1) cleaned[0].title = fallbackTitle || '正文';
    return cleaned.length ? cleaned : [{ title: fallbackTitle || '正文', text: normalizeText(text) }];
  }

  /* ---------- ZIP ---------- */

  async function inflateRaw(bytes) {
    if (typeof DecompressionStream === 'undefined') {
      throw new Error('当前浏览器不支持 DecompressionStream，无法解压 EPUB。请用较新的 Chrome / Safari。');
    }
    const stream = new Blob([bytes]).stream().pipeThrough(new DecompressionStream('deflate-raw'));
    return new Uint8Array(await new Response(stream).arrayBuffer());
  }

  async function unzip(buffer) {
    const dv = new DataView(buffer);
    let eocd = -1;
    const minPos = Math.max(0, buffer.byteLength - 66000);
    for (let i = buffer.byteLength - 22; i >= minPos; i--) {
      if (dv.getUint32(i, true) === 0x06054b50) {
        eocd = i;
        break;
      }
    }
    if (eocd < 0) throw new Error('不是有效的 EPUB：zip 里找不到中央目录（EOCD）');

    const total = dv.getUint16(eocd + 10, true);
    let offset = dv.getUint32(eocd + 16, true);
    const entries = new Map();

    for (let i = 0; i < total; i++) {
      if (offset + 46 > buffer.byteLength) break;
      if (dv.getUint32(offset, true) !== 0x02014b50) break;
      const method = dv.getUint16(offset + 10, true);
      const compSize = dv.getUint32(offset + 20, true);
      const nameLen = dv.getUint16(offset + 28, true);
      const extraLen = dv.getUint16(offset + 30, true);
      const commentLen = dv.getUint16(offset + 32, true);
      const localOffset = dv.getUint32(offset + 42, true);
      const name = new TextDecoder('utf-8').decode(new Uint8Array(buffer, offset + 46, nameLen));
      const localNameLen = dv.getUint16(localOffset + 26, true);
      const localExtraLen = dv.getUint16(localOffset + 28, true);
      const dataStart = localOffset + 30 + localNameLen + localExtraLen;
      entries.set(name, { method: method, compSize: compSize, dataStart: dataStart });
      offset += 46 + nameLen + extraLen + commentLen;
    }
    if (!entries.size) throw new Error('EPUB 里没有读到任何文件条目');

    async function readBytes(name) {
      const entry = entries.get(name);
      if (!entry) return null;
      const raw = new Uint8Array(buffer, entry.dataStart, entry.compSize);
      if (entry.method === 0) return raw;
      if (entry.method === 8) return inflateRaw(raw);
      throw new Error('不支持的 zip 压缩方式: ' + entry.method + '（文件 ' + name + '）');
    }

    async function readText(name) {
      const bytes = await readBytes(name);
      if (!bytes) return null;
      return decodeBuffer(bytes.buffer);
    }

    return { names: Array.from(entries.keys()), readBytes: readBytes, readText: readText };
  }

  function resolvePath(base, relative) {
    const stack = base ? base.split('/').slice(0, -1) : [];
    relative.split('/').forEach((part) => {
      if (!part || part === '.') return;
      if (part === '..') stack.pop();
      else stack.push(part);
    });
    return stack.join('/');
  }

  function stripHash(path) {
    return String(path || '').split('#')[0];
  }

  /* ---------- EPUB ---------- */

  async function parseEpub(buffer, onProgress) {
    const notify = (msg) => {
      if (typeof onProgress === 'function') onProgress(msg);
    };
    notify('解压 EPUB…');
    const zip = await unzip(buffer);

    notify('读取 OPF…');
    const containerXml = await zip.readText('META-INF/container.xml');
    if (!containerXml) throw new Error('EPUB 缺少 META-INF/container.xml');
    const containerDoc = new DOMParser().parseFromString(containerXml, 'application/xml');
    const rootfile = containerDoc.querySelector('rootfile');
    const opfPath = rootfile && rootfile.getAttribute('full-path');
    if (!opfPath) throw new Error('container.xml 里没有 rootfile 的 full-path');

    const opfXml = await zip.readText(opfPath);
    if (!opfXml) throw new Error('读不到 OPF 文件: ' + opfPath);
    const opf = new DOMParser().parseFromString(opfXml, 'application/xml');
    const opfDir = opfPath.split('/').slice(0, -1).join('/');

    const titleEl = opf.querySelector('metadata > title') || opf.querySelector('title');
    const creatorEl = opf.querySelector('metadata > creator') || opf.querySelector('creator');
    let title = titleEl ? titleEl.textContent.trim() : '';
    let author = creatorEl ? creatorEl.textContent.trim() : '';

    const manifest = new Map();
    Array.from(opf.querySelectorAll('manifest > item')).forEach((item) => {
      const id = item.getAttribute('id');
      const href = item.getAttribute('href');
      if (!id || !href) return;
      manifest.set(id, {
        id: id,
        href: resolvePath(opfDir + '/x', href),
        type: item.getAttribute('media-type') || '',
        properties: item.getAttribute('properties') || ''
      });
    });

    // 目录：优先 nav，其次 ncx
    const tocMap = new Map();
    const navItem = Array.from(manifest.values()).find((m) => /nav/.test(m.properties));
    const ncxItem = Array.from(manifest.values()).find((m) => m.type === 'application/x-dtbncx+xml');
    const spineEl = opf.querySelector('spine');
    const tocId = spineEl ? spineEl.getAttribute('toc') : null;
    const ncx = tocId && manifest.get(tocId) ? manifest.get(tocId) : ncxItem;

    if (navItem) {
      try {
        const navText = await zip.readText(navItem.href);
        if (navText) {
          const navDoc = new DOMParser().parseFromString(navText, 'text/html');
          const navLists = Array.from(navDoc.querySelectorAll('nav'));
          const tocNav =
            navLists.find((n) => /toc/.test(n.getAttribute('epub:type') || n.getAttribute('type') || '')) ||
            navLists[0];
          if (tocNav) {
            Array.from(tocNav.querySelectorAll('a[href]')).forEach((a) => {
              const label = a.textContent.trim();
              const target = resolvePath(navItem.href, a.getAttribute('href').split('#')[0]);
              if (label && target && !tocMap.has(target)) tocMap.set(target, label);
            });
          }
        }
      } catch (err) {
        /* 目录解析失败不影响正文 */
      }
    }
    if (!tocMap.size && ncx) {
      try {
        const ncxText = await zip.readText(ncx.href);
        if (ncxText) {
          const ncxDoc = new DOMParser().parseFromString(ncxText, 'application/xml');
          Array.from(ncxDoc.querySelectorAll('navPoint')).forEach((point) => {
            const labelEl = point.querySelector('navLabel > text');
            const contentEl = point.querySelector('content');
            if (!labelEl || !contentEl) return;
            const label = labelEl.textContent.trim();
            const target = resolvePath(ncx.href, stripHash(contentEl.getAttribute('src')));
            if (label && target && !tocMap.has(target)) tocMap.set(target, label);
          });
        }
      } catch (err) {
        /* 忽略 */
      }
    }

    const spineItems = spineEl ? Array.from(spineEl.querySelectorAll('itemref')) : [];
    const contentItems = spineItems
      .map((ref) => manifest.get(ref.getAttribute('idref')))
      .filter((item) => item && /html|xml/.test(item.type));

    if (!contentItems.length) throw new Error('EPUB 的 spine 里没有可读的正文条目');

    const chapters = [];
    let seq = 0;
    for (let i = 0; i < contentItems.length; i++) {
      const item = contentItems[i];
      notify('提取文字 ' + (i + 1) + '/' + contentItems.length);
      let html = null;
      try {
        html = await zip.readText(item.href);
      } catch (err) {
        html = null;
      }
      if (!html) continue;
      const text = htmlToText(html);
      if (!text || text.replace(/\s/g, '').length < 2) continue;
      seq++;
      let chapterTitle = tocMap.get(item.href);
      if (!chapterTitle) {
        const doc = new DOMParser().parseFromString(html, 'text/html');
        const h = doc.querySelector('h1,h2,h3,title');
        chapterTitle = h ? h.textContent.trim() : '';
      }
      chapters.push({ title: chapterTitle || '第 ' + seq + ' 节', text: text, href: item.href });
    }
    if (!chapters.length) throw new Error('EPUB 解析完成，但正文是空的（可能全是图片页面）');

    // 封面
    let coverDataUrl = '';
    const coverItem =
      Array.from(manifest.values()).find((m) => /cover-image/.test(m.properties)) ||
      Array.from(manifest.values()).find((m) => m.id === 'cover' && /image/.test(m.type));
    if (coverItem) {
      try {
        const bytes = await zip.readBytes(coverItem.href);
        if (bytes) coverDataUrl = await bytesToDataUrl(bytes, coverItem.type || 'image/jpeg');
      } catch (err) {
        coverDataUrl = '';
      }
    }

    if (!title) title = chapters[0].title || '未命名书籍';
    return {
      title: title,
      author: author,
      coverDataUrl: coverDataUrl,
      chapters: chapters.map((c) => ({ title: c.title, text: c.text }))
    };
  }

  function bytesToDataUrl(bytes, mime) {
    return new Promise((resolve, reject) => {
      const blob = new Blob([bytes], { type: mime || 'application/octet-stream' });
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  /* ---------- 建书 ---------- */

  function buildBook(options) {
    const chapters = (options.chapters || []).filter((c) => c && String(c.text || '').trim());
    if (!chapters.length) throw new Error('没有可用的正文内容');
    const pageSize = options.pageSize || measurePageCapacity();
    const { pages, chapterStart } = paginate(chapters, pageSize);
    const firstText = chapters[0].text || '';
    const book = {
      id: Store.makeBookId(options.title, firstText),
      title: (options.title || '未命名书籍').trim(),
      author: (options.author || '').trim(),
      coverDataUrl: options.coverDataUrl || '',
      chapters: chapters.map((c) => ({ title: c.title || '正文', text: c.text })),
      pages: pages,
      chapterStart: chapterStart,
      pageSize: pageSize,
      addedAt: Date.now(),
      lastReadAt: 0,
      lastPageIdx: 0,
      sourceType: options.sourceType || 'txt'
    };
    return book;
  }

  async function saveNewBook(book) {
    const existing = await Store.getBook(book.id);
    if (existing) {
      // 同一本书再导入一次：保留阅读进度，覆盖正文
      book.addedAt = existing.addedAt;
      book.lastReadAt = existing.lastReadAt || 0;
      book.lastPageIdx = Math.min(existing.lastPageIdx || 0, Math.max(book.pages.length - 1, 0));
    }
    await Store.saveBook(book);
    return book;
  }

  /* ---------- 对外入口 ---------- */

  async function importTxt(file, onProgress) {
    const notify = (m) => typeof onProgress === 'function' && onProgress(m);
    notify('读取文件…');
    const buffer = await file.arrayBuffer();
    notify('识别编码…');
    const text = normalizeText(decodeBuffer(buffer));
    if (!text) throw new Error('文件里没有文字（可能是空文件或二进制文件）');
    const title = file.name.replace(/\.[^.]+$/, '') || '未命名书籍';
    notify('切分章节与分页…');
    const chapters = splitChapters(text, title);
    return buildBook({ title: title, chapters: chapters, sourceType: 'txt' });
  }

  async function importPaste(title, text, onProgress) {
    const notify = (m) => typeof onProgress === 'function' && onProgress(m);
    const normalized = normalizeText(text);
    if (!normalized) throw new Error('粘贴的内容是空的');
    notify('切分章节与分页…');
    const chapters = splitChapters(normalized, title || '粘贴的书');
    return buildBook({ title: title || '粘贴的书', chapters: chapters, sourceType: 'paste' });
  }

  async function importEpub(file, onProgress) {
    const notify = (m) => typeof onProgress === 'function' && onProgress(m);
    notify('读取文件…');
    const buffer = await file.arrayBuffer();
    const parsed = await parseEpub(buffer, notify);
    notify('分页中…');
    const book = buildBook({
      title: parsed.title,
      author: parsed.author,
      coverDataUrl: parsed.coverDataUrl,
      chapters: parsed.chapters,
      sourceType: 'epub'
    });
    return book;
  }

  // 图片导入：逐张 OCR → 每张图一章 → 先把文字带回校对页
  async function ocrImages(files, onProgress) {
    const notify = (m) => typeof onProgress === 'function' && onProgress(m);
    const results = [];
    for (let i = 0; i < files.length; i++) {
      const file = files[i];
      notify('识别图片 ' + (i + 1) + '/' + files.length + '…');
      const text = await AI.ocrImage(file, (msg) => notify('图片 ' + (i + 1) + '/' + files.length + ' · ' + msg));
      results.push({ name: file.name, text: text, dataUrl: await fileToDataUrl(file), type: file.type });
    }
    return results;
  }

  async function buildBookFromOcr(results, title) {
    const chapters = results
      .map((r, i) => ({ title: results.length === 1 ? '正文' : '第 ' + (i + 1) + ' 页', text: normalizeText(r.text) }))
      .filter((c) => c.text);
    if (!chapters.length) throw new Error('OCR 没有识别出文字');
    return buildBook({
      title: title || (results[0] && results[0].name ? results[0].name.replace(/\.[^.]+$/, '') : '图片书'),
      chapters: chapters,
      sourceType: 'image'
    });
  }

  function fileToDataUrl(file) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  global.Library = {
    PAGE_SIZE: PAGE_SIZE,
    decodeBuffer: decodeBuffer,
    normalizeText: normalizeText,
    htmlToText: htmlToText,
    splitIntoPages: splitIntoPages,
    paginate: paginate,
    splitChapters: splitChapters,
    unzip: unzip,
    parseEpub: parseEpub,
    buildBook: buildBook,
    saveNewBook: saveNewBook,
    importTxt: importTxt,
    importPaste: importPaste,
    importEpub: importEpub,
    ocrImages: ocrImages,
    buildBookFromOcr: buildBookFromOcr,
    fileToDataUrl: fileToDataUrl
  };
})(window);
