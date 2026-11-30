/* 灯下 · 背景音乐
 * 曲库：可上传多首，存在 IndexedDB 的 assets（键名 bgm / bgm:xxx）。
 * 绝不自动播放；选中的曲子、音量、循环存在设置里。
 */
(function (global) {
  'use strict';

  const $ = (id) => document.getElementById(id);

  const state = {
    audio: null,
    url: '',
    tracks: [],
    current: '',
    listeners: []
  };

  function settings() {
    return Store.getSettings();
  }

  function isTrackKey(key) {
    return key === 'bgm' || String(key || '').indexOf('bgm:') === 0;
  }

  function ensureAudio() {
    if (state.audio) return state.audio;
    const s = settings();
    const audio = new Audio();
    audio.preload = 'auto';
    audio.volume = Math.min(1, Math.max(0, s.volume === undefined ? 0.6 : s.volume));
    audio.loop = s.loop !== false;
    audio.addEventListener('play', broadcast);
    audio.addEventListener('pause', broadcast);
    audio.addEventListener('ended', broadcast);
    audio.addEventListener('error', () => {
      App.toastLong('音乐播放失败：' + (audio.error ? 'code ' + audio.error.code : '未知错误'));
      broadcast();
    });
    state.audio = audio;
    return audio;
  }

  function broadcast() {
    const playing = isPlaying();
    const fab = $('btn-music');
    if (fab) {
      fab.classList.toggle('playing', playing);
      fab.textContent = playing ? '❚❚' : '♪';
    }
    const btn = $('btn-music-play');
    if (btn) btn.textContent = playing ? '暂停' : '播放';
    state.listeners.forEach((fn) => {
      try {
        fn(playing);
      } catch (err) {
        /* 监听者出错不影响播放 */
      }
    });
  }

  function onChange(fn) {
    if (typeof fn === 'function') state.listeners.push(fn);
  }

  function currentName() {
    const found = state.tracks.find((track) => track.key === state.current);
    return found ? found.name : '';
  }

  async function refresh() {
    let assets = [];
    try {
      assets = await Store.listAssets();
    } catch (err) {
      assets = [];
    }
    state.tracks = assets
      .filter((asset) => isTrackKey(asset.key))
      .sort((a, b) => (a.savedAt || 0) - (b.savedAt || 0))
      .map((asset, index) => ({
        key: asset.key,
        name: (asset.meta && asset.meta.name) || '音乐 ' + (index + 1),
        savedAt: asset.savedAt || 0
      }));
    return state.tracks;
  }

  async function load(key) {
    const asset = await Store.getAsset(key);
    if (!asset || !asset.blob) throw new Error('这首音乐找不到了：' + key);
    const audio = ensureAudio();
    const wasPlaying = !audio.paused;
    if (state.url) URL.revokeObjectURL(state.url);
    state.url = URL.createObjectURL(asset.blob);
    state.current = key;
    audio.src = state.url;
    audio.load();
    const name = (asset.meta && asset.meta.name) || currentName() || '背景音乐';
    Store.saveSettings({ bgmKey: key, bgmName: name });
    syncControls();
    if (wasPlaying) {
      try {
        await audio.play();
      } catch (err) {
        /* 浏览器拦截就等下次点击 */
      }
    }
    return key;
  }

  async function select(key) {
    await refresh();
    return load(key);
  }

  async function addFile(file) {
    if (!file) return '';
    if (!/^audio\//.test(file.type) && !/\.(mp3|m4a|wav|ogg|aac)$/i.test(file.name)) {
      throw new Error('这不是音频文件：' + (file.type || file.name));
    }
    const key = 'bgm:' + Date.now().toString(36);
    await Store.putAsset(key, file, { name: file.name, type: file.type });
    await refresh();
    await load(key);
    App.toast('已加入曲库：' + file.name);
    return key;
  }

  async function remove(key) {
    await Store.deleteAsset(key);
    if (state.current === key) {
      const audio = ensureAudio();
      audio.pause();
      audio.removeAttribute('src');
      audio.load();
      state.current = '';
      Store.saveSettings({ bgmKey: '', bgmName: '' });
    }
    await refresh();
    syncControls();
  }

  async function clear() {
    const audio = ensureAudio();
    audio.pause();
    audio.removeAttribute('src');
    audio.load();
    state.current = '';
    if (state.url) {
      URL.revokeObjectURL(state.url);
      state.url = '';
    }
    Store.saveSettings({ bgmKey: '', bgmName: '' });
    broadcast();
  }

  async function toggle() {
    const audio = ensureAudio();
    if (!audio.src) {
      await refresh();
      const s = settings();
      const key = (s.bgmKey && state.tracks.some((t) => t.key === s.bgmKey) ? s.bgmKey : '') ||
        (state.tracks[0] ? state.tracks[0].key : '');
      if (!key) {
        App.toast('曲库还是空的，点音符 → 加一首');
        openSheet();
        return;
      }
      await load(key);
    }
    if (audio.paused) {
      try {
        await audio.play();
      } catch (err) {
        App.toastLong('播放失败：' + ((err && err.message) || String(err)));
      }
    } else {
      audio.pause();
    }
  }

  function isPlaying() {
    return Boolean(state.audio && !state.audio.paused && state.audio.src);
  }

  function setVolume(value) {
    const volume = Math.min(1, Math.max(0, Number(value) || 0));
    ensureAudio().volume = volume;
    Store.saveSettings({ volume: volume });
    syncControls();
  }

  function setLoop(loop) {
    ensureAudio().loop = Boolean(loop);
    Store.saveSettings({ loop: Boolean(loop) });
    syncControls();
  }

  function syncControls() {
    const s = settings();
    const volume = Math.round((s.volume === undefined ? 0.6 : s.volume) * 100);
    ['set-volume', 'music-volume'].forEach((id) => {
      const el = $(id);
      if (el) el.value = String(volume);
    });
    ['volume-text', 'music-volume-text'].forEach((id) => {
      const el = $(id);
      if (el) el.textContent = volume + '%';
    });
    ['btn-loop', 'music-loop'].forEach((id) => {
      const el = $(id);
      if (el) el.textContent = s.loop === false ? '循环关' : '循环开';
    });
    const play = $('btn-music-play');
    if (play) play.textContent = isPlaying() ? '暂停' : '播放';
    const hint = $('music-hint');
    if (hint) {
      hint.textContent = state.tracks.length
        ? '共 ' + state.tracks.length + ' 首，点一首就开始放。不会自动播放。'
        : '曲库还是空的。点下面的「加一首」，挑个 mp3 / m4a 就行。';
    }
    const fab = $('btn-music');
    if (fab) {
      fab.classList.toggle('playing', isPlaying());
      fab.textContent = isPlaying() ? '❚❚' : '♪';
    }
  }

  function renderList() {
    const box = $('music-list');
    if (!box) return;
    box.innerHTML = '';
    if (!state.tracks.length) {
      const empty = document.createElement('p');
      empty.className = 'music-empty';
      empty.textContent = '还没有音乐。加一首试试。';
      box.appendChild(empty);
      return;
    }
    const s = settings();
    const currentKey = state.current || s.bgmKey || '';
    state.tracks.forEach((track) => {
      const row = document.createElement('div');
      row.className = 'music-row' + (track.key === currentKey ? ' on' : '');

      const btn = document.createElement('button');
      btn.className = 'music-pick';
      const name = document.createElement('span');
      name.className = 'music-name';
      name.textContent = track.name;
      const mark = document.createElement('i');
      mark.textContent = track.key === currentKey ? '当前' : '播放';
      btn.appendChild(name);
      btn.appendChild(mark);
      btn.addEventListener('click', async () => {
        try {
          await load(track.key);
          const audio = ensureAudio();
          await audio.play();
        } catch (err) {
          App.toastLong('播放失败：' + ((err && err.message) || String(err)));
        }
        renderList();
        syncControls();
      });

      const del = document.createElement('button');
      del.className = 'music-del';
      del.textContent = '删除';
      del.addEventListener('click', async () => {
        const ok = await App.confirm('从曲库删掉《' + track.name + '》？');
        if (!ok) return;
        await remove(track.key);
        renderList();
        syncControls();
      });

      row.appendChild(btn);
      row.appendChild(del);
      box.appendChild(row);
    });
  }

  async function openSheet() {
    await refresh();
    const s = settings();
    if (!state.current && s.bgmKey && state.tracks.some((t) => t.key === s.bgmKey)) {
      try {
        await load(s.bgmKey);
      } catch (err) {
        /* 加载失败就在列表里重选 */
      }
    }
    renderList();
    syncControls();
    App.openSheet('sheet-music');
  }

  function bind() {
    const fab = $('btn-music');
    if (fab) {
      fab.addEventListener('click', () => openSheet());
    }
    const play = $('btn-music-play');
    if (play) play.addEventListener('click', () => toggle());
    const add = $('file-music');
    if (add) {
      add.addEventListener('change', async (e) => {
        const file = e.target.files && e.target.files[0];
        e.target.value = '';
        if (!file) return;
        try {
          await addFile(file);
          renderList();
          syncControls();
        } catch (err) {
          App.toastLong('加入失败：' + ((err && err.message) || String(err)));
        }
      });
    }
    const musicVolume = $('music-volume');
    if (musicVolume) {
      musicVolume.addEventListener('input', () => setVolume(Number(musicVolume.value) / 100));
    }
    const musicLoop = $('music-loop');
    if (musicLoop) {
      musicLoop.addEventListener('click', () => setLoop(settings().loop === false));
    }
    const openFromSettings = $('btn-open-music');
    if (openFromSettings) openFromSettings.addEventListener('click', () => openSheet());
  }

  async function init() {
    ensureAudio();
    await refresh();
    syncControls();
  }

  global.AudioEngine = {
    init: init,
    refresh: refresh,
    listTracks: () => state.tracks,
    select: select,
    addFile: addFile,
    openSheet: openSheet,
    toggle: toggle,
    isPlaying: isPlaying,
    setVolume: setVolume,
    setLoop: setLoop,
    clear: clear,
    remove: remove,
    onChange: onChange,
    syncControls: syncControls,
    currentKey: () => state.current
  };

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', bind);
  } else {
    bind();
  }
})(window);
