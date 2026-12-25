const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

const APP = fs.readFileSync(path.join(__dirname, '..', 'static', 'js', 'app.js'), 'utf8');
const FX_MAP_PATH = require.resolve('../static/js/fx-map.js');

// 极简 DOM：只实现 app.js 用到的节点操作
function makeEl(id) {
  const el = {
    id, textContent: '', className: '', disabled: false,
    children: [], onclick: null,
    _innerHTML: '',
    get innerHTML() { return this._innerHTML; },
    set innerHTML(v) { this._innerHTML = v; if (v === '') this.children = []; },
    classList: {
      add(c) { if (!el.className.split(' ').includes(c)) el.className = (el.className + ' ' + c).trim(); },
      remove(c) { el.className = el.className.split(' ').filter((x) => x !== c).join(' '); },
      toggle(c, on) { on ? el.classList.add(c) : el.classList.remove(c); },
      contains(c) { return el.className.split(' ').includes(c); },
    },
    appendChild(child) { el.children.push(child); },
    setAttribute(k, v) { el['attr_' + k] = v; },
    getAttribute(k) { return el['attr_' + k] ?? null; },
    // 浏览器原生方法，假 DOM 补上以支持 app.js 的 chk.closest('.startup-row') 能力探测
    closest(sel) {
      let cur = el;
      while (cur) {
        if (sel.startsWith('.') && (cur.className || '').split(' ').includes(sel.slice(1))) return cur;
        cur = cur._parent || null;
      }
      return null;
    },
  };
  return el;
}

function findFx(els, id) {
  const walk = (node) => {
    if (!node || !node.children) return null;
    for (const c of node.children) {
      if (c.getAttribute && c.getAttribute('data-id') === id) return c;
      const deep = walk(c);
      if (deep) return deep;
    }
    return null;
  };
  return walk(els.fxGrid);
}
function allFx(els) {
  const out = [];
  const walk = (node) => {
    if (!node || !node.children) return;
    for (const c of node.children) {
      if (c.getAttribute && c.getAttribute('data-id')) out.push(c);
      else walk(c);
    }
  };
  walk(els.fxGrid);
  return out;
}

function setup({ playing = true, applied = null, applyFail = false, hostCaps = ['player.audioEffects'], prefs = null, supported = {}, customs = null, serverPrefs = null, token = '' } = {}) {
  let currentPlaying = playing;
  const els = {};
  ['toast', 'stDot', 'stText', 'fxCard', 'fxGrid', 'fxHint', 'btnClear', 'nowPlaying',
    'chkStartup', 'startupRow',
    'btnNewCustom', 'custEditor', 'custName', 'custBands', 'custReverb', 'custWidth',
    'custRotRate', 'custRotDepth', 'custRotRow', 'custBandsRef', 'custClose', 'custSave', 'custDelete'].forEach((id) => {
    els[id] = makeEl(id);
  });
  els.custReverb.value = '';
  els.custWidth.value = '';
  els.custRotRate.value = '0.16';
  els.custRotDepth.value = '0.9';
  els.custEditor.style = {};
  els.startupRow.className = 'startup-row';
  els.startupRow.style = {};
  els.chkStartup._parent = els.startupRow;
  const calls = { apply: [], clear: [], prefPost: [], fetch: [] };

  const player = {
    getAudioEffects: () => Promise.resolve({ playbackId: currentPlaying ? 'p1' : null, supported, applied }),
    applyAudioEffects: (arg) => {
      calls.apply.push(arg);
      if (applyFail) return Promise.reject(new Error('native rejected'));
      applied = arg.effects;
      return Promise.resolve({ ok: true });
    },
    clearAudioEffects: (arg) => {
      calls.clear.push(arg);
      applied = null;
      return Promise.resolve({ ok: true });
    },
    getState: () => Promise.resolve({ current_song: { title: '测试曲', artist: '歌手' }, is_playing: currentPlaying }),
    onStateChange: (cb) => { player._cb = cb; },
  };
  const host = { getInfo: () => Promise.resolve({ capabilities: hostCaps, platform: 'android', version: '1' }) };
  const localStorageData = { audiofx_prefs: prefs, audiofx_customs: customs };
  const localStorage = {
    getItem: (k) => (k in localStorageData ? localStorageData[k] : null),
    setItem: (k, v) => { localStorageData[k] = v; },
  };
  const fetch = (url, init) => {
    calls.fetch.push({ url, init });
    const body = init && init.body ? JSON.parse(init.body) : null;
    if (body && body.prefs) calls.prefPost.push(body.prefs);
    return Promise.resolve({ ok: true, json: () => Promise.resolve({ ok: true, prefs: serverPrefs }) });
  };
  // 受控定时器：记录所有 timer，测试后可一次性清空，避免 node 进程挂住
  const timers = new Map();
  let timerSeq = 0;
  const fakeSetTimeout = (fn, ms) => {
    const id = ++timerSeq;
    timers.set(id, { fn, ms });
    return id;
  };
  const fakeClearTimeout = (id) => { timers.delete(id); };

  const sandbox = {
    console, setTimeout: fakeSetTimeout, clearTimeout: fakeClearTimeout, Promise, JSON, Object, Array, Set, Error, String, Number,
    require: (id) => (id === './fx-map.js' ? require(FX_MAP_PATH) : require(id)),
    document: {
      readyState: 'complete',
      getElementById: (id) => els[id] || makeEl(id),
      createElement: () => makeEl(''),
      addEventListener: () => {},
    },
    location: { origin: 'http://localhost' },
    localStorage,
    fetch,
    window: { SongloftPlugin: { player, host, ...(token ? { getAuthToken: () => token } : {}) } },
  };
  sandbox.globalThis = sandbox;
  vm.createContext(sandbox);
  vm.runInContext(APP, sandbox, { filename: 'app.js' });

  const flush = async () => {
    for (let i = 0; i < 12; i++) {
      // 触发所有已到期的假定时器（这里统一按 0ms 处理，轮询会自动收敛到 playbackId 或次数用尽）
      const due = [...timers.entries()];
      for (const [id, t] of due) {
        if (!timers.has(id)) continue;
        timers.delete(id);
        try { t.fn(); } catch (e) { /* ignore */ }
      }
      await new Promise((r) => setImmediate(r));
    }
  };
  const cleanup = () => { timers.clear(); };

  return { els, calls, player, sandbox, localStorageData, flush, cleanup,
    setPlaying: (v) => { currentPlaying = v; }, getApplied: () => applied };
}

test('启动后渲染 29 个音效按钮，按 6 个分类分组', async () => {
  const ctx = setup();
  await ctx.flush();
  assert.equal(allFx(ctx.els).length, 29);
  assert.equal(ctx.els.fxGrid.children.length, 6, '应有 6 个分类分组');
  assert.ok(!ctx.els.fxCard.classList.contains('disabled'), '有播放会话时卡片应可用');
});

test('点 3D丽音：老客户端发送 jazz+subtle 近似，再点一次恢复原声', async () => {
  const ctx = setup();
  await ctx.flush();
  const btn = findFx(ctx.els, 'd3');
  assert.ok(btn, '缺少 3D丽音 按钮');
  btn.onclick();
  await ctx.flush();
  assert.equal(ctx.calls.apply.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.calls.apply[0])), {
    playbackId: 'p1', persistent: false,
    effects: { equalizer: { preset: 'jazz' }, stereoWidth: { preset: 'subtle' } },
  });
  assert.ok(findFx(ctx.els, 'd3').classList.contains('on'));
  findFx(ctx.els, 'd3').onclick();
  await ctx.flush();
  assert.equal(ctx.calls.clear.length, 1);
  assert.ok(!findFx(ctx.els, 'd3').classList.contains('on'));
});

test('切音效互斥：不会同时选中两个', async () => {
  const ctx = setup();
  await ctx.flush();
  const a = findFx(ctx.els, 'd3');
  const b = findFx(ctx.els, 'bass');
  a.onclick();
  await ctx.flush();
  findFx(ctx.els, 'bass').onclick();
  await ctx.flush();
  assert.ok(!findFx(ctx.els, 'd3').classList.contains('on'));
  assert.ok(findFx(ctx.els, 'bass').classList.contains('on'));
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.calls.apply[1].effects)), { equalizer: { preset: 'bassBoost' } });
});

test('应用失败时回读宿主状态，不让 UI 说谎', async () => {
  const ctx = setup({ applyFail: true, applied: { equalizer: { preset: 'bassBoost' } } });
  await ctx.flush();
  const btn = findFx(ctx.els, 'd3');
  btn.onclick();
  await ctx.flush();
  assert.ok(!btn.classList.contains('on'), '失败后不该保持选中');
  const bassBtn = findFx(ctx.els, 'bass');
  assert.ok(bassBtn.classList.contains('on'), '应回读到宿主真实状态');
  assert.equal(ctx.calls.prefPost.length, 0, '失败不应覆盖已保存偏好');
  assert.equal(ctx.localStorageData.audiofx_prefs, null);
});

test('老偏好三段式自动迁移为音效 id 并真正应用到宿主', async () => {
  const ctx = setup({ prefs: JSON.stringify({ equalizer: 'bassBoost', reverb: null, stereoWidth: null }) });
  await ctx.flush();
  const bassBtn = findFx(ctx.els, 'bass');
  assert.ok(bassBtn.classList.contains('on'), '老偏好应迁移为超重低音');
  assert.equal(ctx.calls.apply.length, 1, '偏好应真正应用到宿主，不只是 UI 显示');
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.calls.apply[0].effects)), { equalizer: { preset: 'bassBoost' } });
});

test('偏好写入服务端与本地，包含 effect 与自定义列表', async () => {
  const ctx = setup();
  await ctx.flush();
  const btn = findFx(ctx.els, 'space');
  btn.onclick();
  await ctx.flush();
  assert.deepEqual(ctx.calls.prefPost[0], { effect: 'space', customs: [], persistent: false });
  const saved = JSON.parse(ctx.localStorageData.audiofx_prefs);
  assert.equal(saved.effect, 'space');
  assert.equal(saved.persistent, false);
  assert.equal(typeof saved.updatedAt, 'number');
});

test('未在播放时点音效：卡片可用，只保存偏好不发宿主请求', async () => {
  const ctx = setup({ playing: false });
  await ctx.flush();
  assert.ok(!ctx.els.fxCard.classList.contains('disabled'), '未播放时卡片也应可用');
  const btn = findFx(ctx.els, 'd3');
  btn.onclick();
  await ctx.flush();
  assert.equal(ctx.calls.apply.length, 0, '无会话时不应调用宿主应用接口');
  assert.deepEqual(ctx.calls.prefPost[0], { effect: 'd3', customs: [], persistent: false }, '偏好应保存');
  assert.ok(ctx.els.toast.textContent.includes('播放歌曲后自动生效'));
  assert.equal(ctx.els.stDot.className, 'dot ok', '能力与桥接正常');
});

test('客户端不支持音效能力时：提示错误且不发起宿主请求', async () => {
  const ctx = setup({ hostCaps: [] });
  await ctx.flush();
  assert.equal(ctx.els.stDot.className, 'dot err');
  assert.equal(ctx.els.stText.textContent.includes('未开放音效接口'), true);
  assert.equal(findFx(ctx.els, 'd3'), null, '不支持时不应渲染音效按钮');
  assert.equal(ctx.calls.apply.length, 0);
});

test('自定义音效：展示按钮并下发精确十段曲线与旋转', async () => {
  const def = {
    id: 'my1', name: '我的低音', bands: [5, 4, 3, 1, -1, -1, 0, 2, 3, 4],
    reverb: 'hall', width: null, rotation: { rateHz: 0.2, depth: 0.8 },
  };
  const supported = { equalizer: { bands: { count: 10 } }, rotation: {} };
  const ctx = setup({
    customs: JSON.stringify([def]),
    supported,
    prefs: JSON.stringify({ effect: 'c:my1' }),
  });
  await ctx.flush();
  const btn = findFx(ctx.els, 'c:my1');
  assert.ok(btn, '应渲染自定义音效按钮');
  assert.ok(btn.classList.contains('on'), '偏好选中自定义音效');
  // 启动自动恢复偏好时会应用一次
  assert.equal(ctx.calls.apply.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.calls.apply[0].effects)), {
    equalizer: { bands: def.bands }, reverb: { preset: 'hall' },
    rotation: { rateHz: 0.2, depth: 0.8 },
  });
  assert.ok(ctx.els.fxHint.textContent.includes('精确十段曲线已启用'));
});

test('自定义音效：旧客户端不支持曲线时回退最接近预设', async () => {
  const def = {
    id: 'my2', name: '摇滚自定义', bands: [5, 4, 3, 1, -1, -1, 0, 2, 3, 4],
    reverb: null, width: null, rotation: null,
  };
  const ctx = setup({
    customs: JSON.stringify([def]),
    supported: { equalizer: { presets: ['flat', 'rock', 'pop', 'jazz', 'classical', 'bassBoost', 'vocal'] } },
    prefs: JSON.stringify({ effect: 'c:my2' }),
  });
  await ctx.flush();
  assert.equal(ctx.calls.apply.length, 1);
  assert.deepEqual(JSON.parse(JSON.stringify(ctx.calls.apply[0].effects)), {
    equalizer: { preset: 'rock' },
  });
  assert.ok(ctx.els.fxHint.textContent.includes('最接近的预设生效'));
});

test('旋转音效：宿主支持时下发真实旋转参数，并写入偏好带 customs', async () => {
  const supported = { rotation: { rate: [0.05, 2], depth: [0, 1] } };
  const ctx = setup({ supported });
  await ctx.flush();
  findFx(ctx.els, 'rotate').onclick();
  await ctx.flush();
  assert.equal(ctx.calls.apply.length, 1);
  const eff = JSON.parse(JSON.stringify(ctx.calls.apply[0].effects));
  assert.deepEqual(eff.rotation, { rateHz: 0.16, depth: 1 }, '应下发真实声像旋转');
  assert.deepEqual(ctx.calls.prefPost[0], { effect: 'rotate', customs: [], persistent: false });
});

test('未播放时选音效，之后开始播放应自动应用', async () => {
  const ctx = setup({ playing: false });
  await ctx.flush();
  findFx(ctx.els, 'd3').onclick();
  await ctx.flush();
  assert.equal(ctx.calls.apply.length, 0, '未播放不该下发');
  ctx.setPlaying(true);
  ctx.player._cb({ is_playing: true });
  await ctx.flush();
  assert.equal(ctx.calls.apply.length, 1, '开始播放后应自动应用已选音效');
  assert.ok(findFx(ctx.els, 'd3').classList.contains('on'));
});

test('应用失败后不应无限重试', async () => {
  const ctx = setup({ applyFail: true });
  await ctx.flush();
  findFx(ctx.els, 'd3').onclick();
  await ctx.flush();
  assert.equal(ctx.calls.apply.length, 1, '失败一次就停，不能再自动循环重试');
});

test('客户端不支持能力但有旧偏好时，也不渲染音效按钮', async () => {
  const ctx = setup({ hostCaps: [], prefs: JSON.stringify({ effect: 'bass' }) });
  await ctx.flush();
  assert.equal(findFx(ctx.els, 'bass'), null, '不支持能力时不应渲染任何音效按钮');
  assert.equal(ctx.els.stDot.className, 'dot err');
});


test('未播放时已有本地偏好，轮询不会把选中态清空', async () => {
  const ctx = setup({ playing: false, prefs: JSON.stringify({ effect: 'd3', persistent: false }) });
  await ctx.flush();
  assert.ok(findFx(ctx.els, 'd3').classList.contains('on'), '本地偏好应保持选中');
  assert.equal(ctx.calls.apply.length, 0, '未播放不应下发宿主');
});

test('未播放时恢复原声：注销宿主开机任务并关闭开机开关', async () => {
  const ctx = setup({
    playing: false,
    hostCaps: ['player.audioEffects', 'player.audioEffectsStartup'],
    prefs: JSON.stringify({ effect: 'd3', persistent: true }),
  });
  await ctx.flush();
  const chk = ctx.els.chkStartup;
  assert.equal(chk.checked, true);
  findFx(ctx.els, 'd3').onclick();
  await ctx.flush();
  assert.equal(chk.checked, false, '恢复原声后开机开关应同步关闭');
  const clear = ctx.calls.clear.at(-1);
  assert.deepEqual(JSON.parse(JSON.stringify(clear)), { playbackId: null, persistent: false });
  assert.equal(JSON.parse(ctx.localStorageData.audiofx_prefs).persistent, false);
});

test('未选音效时开机开关禁用；不支持开机能力时整行隐藏', async () => {
  const a = setup({ playing: false, hostCaps: ['player.audioEffects', 'player.audioEffectsStartup'] });
  await a.flush();
  assert.equal(a.els.chkStartup.disabled, true, '没有选中音效时不能开启开机自动生效');
  assert.equal(a.els.startupRow.style.display, '');

  const b = setup({ hostCaps: ['player.audioEffects'] });
  await b.flush();
  assert.equal(b.els.startupRow.style.display, 'none', '旧客户端应隐藏开机开关行');
  assert.equal(b.els.chkStartup.disabled, true);

  const c = setup({ hostCaps: [] });
  await c.flush();
  assert.equal(c.els.startupRow.style.display, 'none');
});

test('本地偏好存在时仍按时间合并服务端较新的偏好', async () => {
  const ctx = setup({
    playing: false,
    prefs: JSON.stringify({ effect: 'bass', persistent: false, updatedAt: 1000 }),
    serverPrefs: { effect: 'd3', customs: [], persistent: true, updatedAt: 2000 },
  });
  await ctx.flush();
  assert.ok(findFx(ctx.els, 'd3').classList.contains('on'), '应采用服务端更新的选择');
  assert.equal(ctx.els.chkStartup.checked, true);
  assert.equal(JSON.parse(ctx.localStorageData.audiofx_prefs).effect, 'd3');
});

test('请求令牌不进 URL，走 Authorization 头', async () => {
  const ctx = setup({ token: 'secret-token' });
  await ctx.flush();
  assert.ok(ctx.calls.fetch.length > 0);
  const first = ctx.calls.fetch[0];
  assert.equal(first.url.includes('access_token'), false);
  assert.equal(first.url.includes('secret-token'), false);
  assert.equal(first.init.headers.Authorization, 'Bearer secret-token');
});

test('开机开关勾选会随偏好写入 persistent', async () => {
  const ctx = setup({ playing: false, hostCaps: ['player.audioEffects', 'player.audioEffectsStartup'] });
  await ctx.flush();
  findFx(ctx.els, 'd3').onclick();
  await ctx.flush();
  ctx.els.chkStartup.checked = true;
  ctx.els.chkStartup.onchange();
  await ctx.flush();
  const last = ctx.calls.prefPost.at(-1);
  assert.deepEqual(last, { effect: 'd3', customs: [], persistent: true });
  assert.equal(JSON.parse(ctx.localStorageData.audiofx_prefs).persistent, true);
});
