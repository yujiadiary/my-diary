/* 灯下 · AI 陪读与 OCR 接口层
 * 只走 OpenAI 兼容的 POST {base}/chat/completions。
 * 所有错误都带原始信息抛出（HTTP 状态码 + 返回体前 200 字），不允许吞掉。
 */
(function (global) {
  'use strict';

  function settings() {
    return Store.getSettings();
  }

  function endpoint(base) {
    const b = String(base || '').trim().replace(/\/+$/, '');
    if (!b) throw new Error('还没有填 Base URL（设置 → AI 接口）');
    if (/\/chat\/completions$/.test(b)) return b;
    return b + '/chat/completions';
  }

  function isConfigured() {
    const s = settings();
    return Boolean(s.apiKey && s.baseUrl && s.model);
  }

  function isVisionConfigured() {
    const s = settings();
    return Boolean(s.visionKey && s.visionBase && s.visionModel);
  }

  function shorten(text, max) {
    const t = String(text || '');
    return t.length > max ? t.slice(0, max) + '…' : t;
  }

  function wait(ms) {
    return new Promise((resolve) => setTimeout(resolve, ms));
  }

  function responseText(data) {
    const content = data && data.choices && data.choices[0] && data.choices[0].message
      ? data.choices[0].message.content
      : '';
    if (typeof content === 'string') return content.trim();
    if (Array.isArray(content)) {
      return content.map((part) => part && (part.text || part.content) || '')
        .filter(Boolean).join('\n').trim();
    }
    return '';
  }

  async function requestOnce(url, payload, creds) {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 90000);
    try {
      const res = await fetch(url, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: 'Bearer ' + creds.apiKey
        },
        body: JSON.stringify(payload),
        signal: controller.signal
      });
      const raw = await res.text();
      if (!res.ok) {
        const error = new Error('HTTP ' + res.status + ' ' + res.statusText + '\n' + raw.slice(0, 240));
        error.status = res.status;
        throw error;
      }
      let data;
      try {
        data = JSON.parse(raw);
      } catch (err) {
        throw new Error('返回的不是 JSON（HTTP ' + res.status + '）：\n' + raw.slice(0, 240));
      }
      const content = responseText(data);
      if (!content) throw new Error('返回里没有可读取的 assistant 内容：\n' + raw.slice(0, 240));
      return content;
    } catch (err) {
      if (err && err.name === 'AbortError') {
        const timeoutError = new Error('请求超时（90 秒）：' + url);
        timeoutError.retryable = true;
        throw timeoutError;
      }
      if (err && (err.status === 408 || err.status === 429 || err.status >= 500)) err.retryable = true;
      if (err && !err.status && !err.retryable && /Failed to fetch|NetworkError|网络|fetch/i.test(err.message || '')) {
        err.retryable = true;
      }
      throw err;
    } finally {
      clearTimeout(timer);
    }
  }

  async function request(payload, creds) {
    const url = endpoint(creds.baseUrl);
    let lastError;
    for (let attempt = 0; attempt < 3; attempt++) {
      try {
        return await requestOnce(url, payload, creds);
      } catch (err) {
        lastError = err;
        if (!err.retryable || attempt === 2) break;
        await wait(700 * Math.pow(2, attempt));
      }
    }
    throw lastError || new Error('请求失败，请稍后重试');
  }

  /* ---------- 记忆检索 ---------- */

  // 中文 2–4 字滑窗 + 英文单词，去掉常见虚词
  const STOP_WORDS = new Set(['的', '了', '是', '我', '你', '他', '她', '在', '有', '和', '就']);

  function extractKeywords(text) {
    const raw = String(text || '');
    const out = new Set();
    const english = raw.toLowerCase().match(/[a-z][a-z0-9'-]{1,}/g) || [];
    english.forEach((w) => {
      if (w.length > 1) out.add(w);
    });
    const runs = raw.match(/[\u4e00-\u9fff]+/g) || [];
    runs.forEach((run) => {
      for (let n = 2; n <= 4; n++) {
        for (let i = 0; i + n <= run.length; i++) {
          const word = run.slice(i, i + n);
          // 整词都是虚词（如「的了」「我你」）就扔掉，含实词的保留
          if (Array.from(word).every((ch) => STOP_WORDS.has(ch))) continue;
          out.add(word);
        }
      }
    });
    return Array.from(out).slice(-80);
  }

  function scoreMemory(memory, keywords, bookId, query, now) {
    const tags = Array.isArray(memory.tags) ? memory.tags : [];
    const quote = String(memory.quote || '').toLowerCase();
    const thought = String(memory.thought || '').toLowerCase();
    const title = String(memory.bookTitle || '').toLowerCase();
    const tagText = tags.join(' ').toLowerCase();
    const hay = [quote, thought, title, tagText].join(' ');
    let score = 0;
    let hits = 0;
    keywords.forEach((word) => {
      if (!word || hay.indexOf(word) < 0) return;
      hits++;
      if (tagText.indexOf(word) >= 0) score += 2.5;
      else if (quote.indexOf(word) >= 0 || thought.indexOf(word) >= 0) score += 1.5;
      else score += 0.75;
    });
    if (!hits) return 0;
    if (memory.bookId && memory.bookId === bookId) score += 2.5;
    if (tags.some((tag) => tag && String(query || '').indexOf(String(tag).trim()) >= 0)) score += 1.5;
    const age = Math.max(0, now - (memory.createdAt || 0));
    if (age < 30 * 24 * 3600 * 1000) score += 0.5;
    return score;
  }

  // 固定记忆优先进入上下文；其余按相关度取前 4 条，最多 6 条。
  // 已排除的记忆永远不参与 AI 检索。
  function pickMemories(list, opts) {
    const keywords = extractKeywords(opts.query || '');
    const now = opts.now || Date.now();
    const candidates = (list || []).filter((memory) => !memory.aiExcluded);
    const pinned = candidates.filter((memory) => memory.aiPinned)
      .sort((a, b) => (b.updatedAt || b.createdAt || 0) - (a.updatedAt || a.createdAt || 0))
      .slice(0, 2);
    const pinnedIds = new Set(pinned.map((memory) => memory.id));
    const matched = candidates
      .filter((memory) => !pinnedIds.has(memory.id))
      .map((memory) => ({ memory: memory, score: scoreMemory(memory, keywords, opts.bookId, opts.query, now) }))
      .filter((item) => item.score > 0)
      .sort((a, b) => b.score - a.score)
      .slice(0, 4)
      .map((item) => item.memory);
    return pinned.concat(matched).slice(0, 6);
  }

  function memoryReason(memory, opts) {
    if (memory.aiPinned) return '你置顶的重要记忆';
    const keywords = extractKeywords(opts.query || '');
    const tags = Array.isArray(memory.tags) ? memory.tags : [];
    if (tags.some((tag) => tag && String(opts.query || '').indexOf(String(tag).trim()) >= 0)) return '问题提到了记忆标签';
    const hay = [memory.quote || '', memory.thought || '', memory.bookTitle || ''].join('');
    if (keywords.some((word) => hay.toLowerCase().indexOf(word) >= 0)) return '与当前问题内容相关';
    if (memory.bookId && memory.bookId === opts.bookId) return '与正在阅读的书有关';
    return '与最近的对话相关';
  }

  function buildMemoryBlock(memories) {
    if (!memories.length) return '';
    const lines = ['===== 我记得 =====', '这是你和读者之前留下的记忆，需要时自然接上，不要生硬复述。'];
    memories.forEach((memory, index) => {
      const quote = shorten(memory.quote || '', 120);
      const thought = shorten(memory.thought || '', 120);
      const title = memory.bookTitle ? '《' + memory.bookTitle + '》' : '（这本书）';
      lines.push(index + 1 + '. ' + (memory.aiPinned ? '[重要记忆] ' : '') + title + (quote ? '「' + quote + '」' : '') + (thought ? ' 想法：' + thought : ''));
    });
    return lines.join('\n');
  }

  /* ---------- 陪读对话 ---------- */

  /**
   * @param {object} opts
   * @param {string} opts.bookId
   * @param {string} opts.bookTitle
   * @param {string} opts.pageText   当前页正文（最多 1500 字）
   * @param {Array}  opts.history    历史消息（[{role, content}]，已按时间正序）
   * @param {string} opts.input      用户输入
   * @returns {Promise<{text: string, memories: Array}>}
   */
  async function chat(opts) {
    const s = settings();
    const SYSTEM_BUDGET = 2800;
    const HISTORY_BUDGET = 18000;
    const historyLimit = Math.min(100, Math.max(2, Number.parseInt(s.aiHistoryLimit, 10) || 50));

    // 用当前问题加上最近一轮上下文检索，避免只记住单句关键词。
    const recentContext = (opts.history || []).slice(-4)
      .map((m) => String(m.content || '').slice(0, 240)).join('\n');
    const memoryQuery = [recentContext, opts.input || ''].join('\n').slice(-1200);
    let used = [];
    try {
      const all = await Store.listMemories();
      used = pickMemories(all, { bookId: opts.bookId, query: memoryQuery, now: Date.now() });
    } catch (err) {
      used = [];
    }

    const persona = shorten(String(s.persona || ''), 1200);
    const memoryBlock = buildMemoryBlock(used);
    let pageLimit = 1200;
    let pageText = shorten(opts.pageText, pageLimit);
    const pageMessage = () =>
      '读者正在读《' + (opts.bookTitle || '这本书') + '》。当前这一页的内容（节选）：\n"""\n' + pageText + '\n"""';

    // 系统提示词有总预算，先保留人设，再压缩当前页和记忆，避免提示词无限增长。
    while (persona.length + pageMessage().length + memoryBlock.length > SYSTEM_BUDGET && pageLimit > 300) {
      pageLimit -= 150;
      pageText = shorten(opts.pageText, pageLimit);
    }
    const remainingForMemory = Math.max(0, SYSTEM_BUDGET - persona.length - pageMessage().length - 2);
    const memoryText = memoryBlock.slice(0, remainingForMemory);

    const messages = [{ role: 'system', content: persona + (memoryText ? '\n\n' + memoryText : '') }];
    messages.push({ role: 'system', content: pageMessage() });

    // 历史按字符预算裁剪，优先保留最新对话，过滤异常角色和空消息。
    const history = (opts.history || []).filter((m) =>
      m && (m.role === 'user' || m.role === 'assistant') && String(m.content || '').trim()
    ).slice(-historyLimit);
    const picked = [];
    let historyChars = 0;
    for (let i = history.length - 1; i >= 0; i--) {
      const item = history[i];
      const content = shorten(String(item.content || ''), 1800);
      const remaining = HISTORY_BUDGET - historyChars;
      if (remaining <= 0) break;
      if (content.length > remaining) {
        // 预算不足时保留最新消息的尾部，而不是整条丢弃。
        picked.unshift({ role: item.role, content: content.slice(-remaining) });
        historyChars += remaining;
        break;
      }
      picked.unshift({ role: item.role, content: content });
      historyChars += content.length;
    }
    picked.forEach((m) => messages.push(m));
    messages.push({ role: 'user', content: shorten(opts.input, 3000) });

    const text = await request({ model: s.model, messages: messages, temperature: 0.8 }, s);
    return {
      text: text,
      memories: used.map((m) => ({
        id: m.id,
        bookTitle: m.bookTitle,
        quote: shorten(m.quote || '', 120),
        thought: shorten(m.thought || '', 120),
        reason: memoryReason(m, { bookId: opts.bookId, query: memoryQuery }),
        pinned: !!m.aiPinned
      }))
    };
  }

  /* ---------- 记忆库：自动整理 ---------- */

  const ORGANIZE_MAX_CHATS = 30;
  const ORGANIZE_CHAT_CHARS = 240;
  const ORGANIZE_SOURCE_BUDGET = 2600;
  const ORGANIZE_MAX_CARDS = 6;

  // 把聊天压成有上限的文本：从最新往前取，超出预算就停，保证一次只花一份小 token
  function buildOrganizeSource(chats) {
    const picked = [];
    let budget = ORGANIZE_SOURCE_BUDGET;
    const list = Array.isArray(chats) ? chats.slice(-ORGANIZE_MAX_CHATS) : [];
    for (let i = list.length - 1; i >= 0; i--) {
      const chat = list[i];
      const who = chat.role === 'assistant' ? 'AI' : '读者';
      const title = chat.bookTitle ? '《' + chat.bookTitle + '》' : '';
      const line = who + title + '：' + shorten(chat.content, ORGANIZE_CHAT_CHARS);
      if (line.length > budget) break;
      budget -= line.length;
      picked.unshift(line);
    }
    return picked.join('\n');
  }

  function parseOrganized(raw) {
    let text = String(raw || '').trim();
    text = text.replace(/^```(?:json)?\s*/i, '').replace(/\s*```$/, '').trim();
    const start = text.indexOf('[');
    const end = text.lastIndexOf(']');
    if (start < 0 || end <= start) {
      throw new Error('AI 没有返回 JSON 数组，原文：' + shorten(text, 160));
    }
    let list;
    try {
      list = JSON.parse(text.slice(start, end + 1));
    } catch (err) {
      throw new Error('整理结果不是合法 JSON：' + shorten(text.slice(start, end + 1), 160));
    }
    if (!Array.isArray(list)) return [];
    return list
      .filter((item) => item && typeof item === 'object')
      .map((item) => ({
        quote: shorten(String(item.quote || '').trim(), 60),
        thought: shorten(String(item.thought || '').trim(), 80),
        tags: Array.isArray(item.tags)
          ? item.tags.slice(0, 4).map((tag) => String(tag).trim()).filter(Boolean)
          : [],
        book: String(item.book || '').trim()
      }))
      .filter((item) => item.quote || item.thought)
      .slice(0, ORGANIZE_MAX_CARDS);
  }

  /**
   * 自动整理：只读取传入的新聊天（调用方已按上次整理时间过滤），
   * 输出最多 6 张记忆卡，避免重复消耗历史对话的 token。
   * @param {object} opts
   * @param {Array} opts.chats    新聊天（[{role, content, bookTitle, createdAt}]）
   * @param {Array} opts.existing 已有记忆，仅用于让模型避免重复（会截短）
   * @returns {Promise<Array<{quote,thought,tags,book}>>}
   */
  async function organizeMemories(opts) {
    const s = settings();
    const source = buildOrganizeSource(opts.chats);
    if (!source.trim()) return [];
    const existing = (opts.existing || [])
      .slice(0, 12)
      .map((memory) => shorten(memory.quote || memory.thought || '', 40))
      .filter(Boolean);
    const messages = [
      {
        role: 'system',
        content:
          '你把读者和 AI 陪读的聊天，压缩成可以长期复用的记忆卡片。只输出 JSON 数组，不要解释，不要代码块。' +
          '每项格式：{"quote":"书里的句子或读者说过的话","thought":"这条记忆值得留下的原因或结论","tags":["标签"],"book":"书名或空字符串"}。' +
          '最多 ' + ORGANIZE_MAX_CARDS + ' 条；quote 不超过 60 字，thought 不超过 80 字，tags 最多 4 个。' +
          '只记聊天里真实出现过的内容，不要编造；没有值得记的就输出 []。'
      },
      {
        role: 'user',
        content:
          '已有记忆（避免重复，仅供比对，不要照抄）：\n' +
          (existing.length ? existing.join(' / ') : '（无）') +
          '\n\n最近的聊天：\n' +
          source
      }
    ];
    const raw = await request({
      model: s.model,
      messages: messages,
      temperature: 0.2,
      max_tokens: 700
    }, s);
    return parseOrganized(raw);
  }

  /* ---------- 批注 ---------- */

  async function annotate(quote, pageText) {
    const s = settings();
    const messages = [
      {
        role: 'system',
        content:
          '你是读者的 AI 陪读。请为读者选中的文字写一条简洁的批注（含义解释、背景补充、人物关系、金句点评等），控制在 150 字以内。直接输出批注内容，不要加前后缀。'
      },
      {
        role: 'user',
        content: '选中的文字：\n' + quote + '\n\n所在页面（节选）：\n' + shorten(pageText, 1200)
      }
    ];
    return request({ model: s.model, messages: messages, temperature: 0.7 }, s);
  }

  /* ---------- 选词查义 ---------- */

  async function define(term, pageText) {
    const s = settings();
    const messages = [
      {
        role: 'system',
        content:
          '你是读者的中文词语讲解搭子。读者读书时选中了一个词或一句话，请结合上下文讲清楚：先用一句话给出直白释义，再补一句用法、来历或语境里的意思。控制在 180 字以内，直接输出正文，不要客套。'
      },
      {
        role: 'user',
        content: '选中的文字：\n' + term + '\n\n所在段落（节选）：\n' + shorten(pageText, 800)
      }
    ];
    return request({ model: s.model, messages: messages, temperature: 0.4 }, s);
  }

  /* ---------- 阅读器翻译 ---------- */

  async function translate(text, pageText) {
    const s = settings();
    const source = String(text || '').trim();
    if (!source) throw new Error('请先选择要翻译的文字');
    const kind = /[\s。！？!?；;，,]/.test(source) || source.length > 24 ? '句子或短段落' : '单词或短语';
    const messages = [
      {
        role: 'system',
        content: '你是专业、自然的中英双向阅读翻译助手。判断所选文字的原文语言，并翻译成中文；如果原文是中文，则翻译成英文。' +
          '这是' + kind + '。优先忠实、通顺地翻译，保留语气、时态、专有名词和文学表达。' +
          '如果是单词，可在译文后用括号给出最贴合上下文的词义；如果有歧义，只简短列出最相关的两个义项。' +
          '只输出译文及必要的极简词义说明，不要寒暄、不要复述原文、不要擅自总结。'
      },
      {
        role: 'user',
        content: '请翻译以下选中文字：\n' + source + '\n\n阅读上下文（仅用于判断词义）：\n' + shorten(pageText, 900)
      }
    ];
    return request({ model: s.model, messages: messages, temperature: 0.2 }, s);
  }

  /* ---------- OCR ---------- */

  async function blobToDataUrl(blob) {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result);
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(blob);
    });
  }

  // 视觉模型 OCR。用户填了视觉接口就优先走这里。
  async function ocrByApi(imageBlob) {
    const s = settings();
    if (!isVisionConfigured()) throw new Error('视觉模型没有配置（设置 → 图片识别）');
    const dataUrl = await blobToDataUrl(imageBlob);
    const payload = {
      model: s.visionModel,
      messages: [
        {
          role: 'user',
          content: [
            { type: 'text', text: '请提取这张图片里的全部文字，保留段落换行，不要翻译、不要总结，只输出文字本身。' },
            { type: 'image_url', image_url: { url: dataUrl } }
          ]
        }
      ],
      temperature: 0
    };
    return request(payload, { apiKey: s.visionKey, baseUrl: s.visionBase });
  }

  function loadTesseractSource(source) {
    return new Promise((resolve, reject) => {
      if (global.Tesseract) {
        resolve(global.Tesseract);
        return;
      }
      const script = document.createElement('script');
      script.src = source.base + '/tesseract.min.js';
      script.async = true;
      script.onload = () => {
        if (global.Tesseract) resolve(global.Tesseract);
        else reject(new Error('tesseract.js 下载完成但没找到 Tesseract 对象：' + script.src));
      };
      script.onerror = () => reject(new Error('tesseract.js 下载失败：' + script.src));
      document.head.appendChild(script);
    });
  }

  function describeError(err) {
    if (!err) return '未知错误（错误对象为空）';
    if (typeof err === 'string') return err;
    if (err.message) return err.message;
    try {
      return JSON.stringify(err);
    } catch (e) {
      return String(err);
    }
  }

  // 本地 OCR：tesseract.js + chi_sim
  // CDN 依次尝试：npmmirror（国内可达）→ jsdelivr → unpkg
  const TESSERACT_SOURCES = [
    {
      base: 'https://registry.npmmirror.com/tesseract.js/5.1.1/files/dist',
      core: 'https://registry.npmmirror.com/tesseract.js-core/5.1.1/files',
      label: 'npmmirror'
    },
    {
      base: 'https://cdn.jsdelivr.net/npm/tesseract.js@5.1.1/dist',
      core: 'https://cdn.jsdelivr.net/npm/tesseract.js-core@5.1.1',
      label: 'jsdelivr'
    },
    {
      base: 'https://unpkg.com/tesseract.js@5.1.1/dist',
      core: 'https://unpkg.com/tesseract.js-core@5.1.1',
      label: 'unpkg'
    }
  ];

  async function createOcrWorker(source, onProgress) {
    const Tesseract = await loadTesseractSource(source);
    return Tesseract.createWorker('chi_sim', 1, {
      workerPath: source.base + '/worker.min.js',
      corePath: source.core,
      langPath: 'https://tessdata.projectnaptha.com/4.0.0',
      logger: (m) => {
        if (!m) return;
        if (m.status === 'recognizing text') {
          onProgress('识别中 ' + Math.round((m.progress || 0) * 100) + '%');
        } else if (m.status === 'downloading language traineddata' || /traineddata/.test(m.status || '')) {
          onProgress('下载中文语言包 ' + Math.round((m.progress || 0) * 100) + '%');
        } else if (m.status) {
          onProgress(m.status);
        }
      }
    });
  }

  function cleanOcrText(text) {
    return String(text || '')
      .replace(/\r/g, '')
      // tesseract 的中文结果常在字之间插空格，这里去掉同一行内汉字之间的空格（保留换行）
      .replace(/([\u4e00-\u9fff])[ \t]+(?=[\u4e00-\u9fff])/g, '$1')
      .replace(/([\u4e00-\u9fff])[ \t]+([，。；：！？、）」』》])/g, '$1$2')
      .replace(/[ \t]+\n/g, '\n')
      .replace(/\n{3,}/g, '\n\n')
      .trim();
  }

  async function ocrLocal(imageBlob, onProgress) {
    const notify = (m) => typeof onProgress === 'function' && onProgress(m);
    notify('第一次用会下载识别模型（约 15MB），等一会儿…');
    // 先在主线程把图片画到 canvas，再交给识别器，避免 worker 读 blob 失败
    let canvas;
    try {
      canvas = await blobToCanvas(imageBlob);
    } catch (err) {
      throw new Error('图片解码失败：' + describeError(err));
    }
    const failures = [];
    for (let i = 0; i < TESSERACT_SOURCES.length; i++) {
      const source = TESSERACT_SOURCES[i];
      let worker = null;
      try {
        worker = await createOcrWorker(source, notify);
        const result = await worker.recognize(canvas);
        const text = result && result.data && result.data.text ? result.data.text : '';
        return text.replace(/\n{3,}/g, '\n\n').trim();
      } catch (err) {
        failures.push('[' + source.label + '] ' + describeError(err));
      } finally {
        if (worker) {
          try {
            await worker.terminate();
          } catch (err) {
            /* 忽略 */
          }
        }
      }
    }
    throw new Error('本地 OCR 失败（三个 CDN 都试过了）：\n' + failures.join('\n'));
  }

  async function blobToCanvas(blob) {
    const bitmap = await createImageBitmap(blob);
    const canvas = document.createElement('canvas');
    canvas.width = bitmap.width;
    canvas.height = bitmap.height;
    const ctx = canvas.getContext('2d');
    ctx.fillStyle = '#ffffff';
    ctx.fillRect(0, 0, canvas.width, canvas.height);
    ctx.drawImage(bitmap, 0, 0);
    if (bitmap.close) bitmap.close();
    return canvas;
  }

  // 统一入口：配了视觉模型走 API，否则本地 tesseract
  async function ocrImage(imageBlob, onProgress) {
    let text;
    if (isVisionConfigured()) {
      if (typeof onProgress === 'function') onProgress('用视觉模型识别…');
      text = await ocrByApi(imageBlob);
    } else {
      text = await ocrLocal(imageBlob, onProgress);
    }
    return cleanOcrText(text);
  }

  global.AI = {
    isConfigured: isConfigured,
    isVisionConfigured: isVisionConfigured,
    chat: chat,
    annotate: annotate,
    define: define,
    translate: translate,
    ocrByApi: ocrByApi,
    ocrLocal: ocrLocal,
    ocrImage: ocrImage,
    extractKeywords: extractKeywords,
    pickMemories: pickMemories,
    organizeMemories: organizeMemories,
    parseOrganized: parseOrganized,
    buildOrganizeSource: buildOrganizeSource
  };
})(window);
