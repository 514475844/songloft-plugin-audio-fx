(function () {
  'use strict';

  var FxMap = require('./fx-map.js');

  var $ = function (id) { return document.getElementById(id); };
  var sp = window.SongloftPlugin || {};
  var player = sp.player || null;
  var host = sp.host || null;

  var state = {
    cap: false,
    startupCap: false,   // 客户端是否声明 player.audioEffectsStartup
    playbackId: null,
    selected: null,      // 音效 id，null = 原声；'c:xxx' = 自定义音效
    persistent: false,   // 开机自动生效：把当前音效登记到客户端开机任务
    supported: {},       // 宿主 getAudioEffects().supported
    customs: [],         // 自定义音效定义列表
    busy: false,
    bootstrapped: false,
    pending: false,      // 未播放时先选好、等会话出现再应用
    autoBlocked: false,  // 同一会话自动应用失败后不再轮询重试
    hostAppliedId: null, // 最近一次从宿主读回的实际生效音效
    updatedAt: 0,        // 本地偏好修改时间（用于和服务端合并）
  };

  // ---------- 工具 ----------
  var toastTimer = null;
  function toast(msg) {
    var t = $('toast');
    t.textContent = msg;
    t.classList.add('show');
    clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.classList.remove('show'); }, 2400);
  }

  function setStatus(kind, text) {
    $('stDot').className = 'dot ' + kind;
    $('stText').textContent = text;
  }

  var API = location.origin + '/api/v1/jsplugin/audio-fx';
  function getToken() {
    if (sp.getAuthToken) { try { var t = sp.getAuthToken(); if (t) return t; } catch (e) {} }
    try {
      var a = JSON.parse(localStorage.getItem('songloft-auth') || '{}');
      if (a.accessToken) return a.accessToken;
    } catch (e) {}
    return '';
  }
  function api(path, options) {
    options = options || {};
    var method = (options.method || 'GET').toUpperCase();
    var bridge = method === 'GET' ? sp.apiGet : (method === 'POST' ? sp.apiPost : null);
    var p;
    if (typeof bridge === 'function') {
      try {
        p = Promise.resolve(method === 'GET' ? bridge.call(sp, path) : bridge.call(sp, path, options.body));
      } catch (e) {
        return Promise.reject(e);
      }
    } else {
      // 不把令牌拼进 URL，避免进入访问日志；走标准 Authorization 头。
      var url = API + path;
      var token = getToken();
      var headers = { 'Accept': 'application/json' };
      if (token) headers['Authorization'] = 'Bearer ' + token;
      var init = { method: method, headers: headers };
      if (options.body !== undefined) {
        headers['Content-Type'] = 'application/json';
        init.body = JSON.stringify(options.body);
      }
      p = fetch(url, init);
    }
    return p.then(function (r) {
      if (r && r.ok === false) {
        return Promise.reject(new Error((r.text && String(r.text).slice(0, 120)) || '请求失败'));
      }
      if (r && typeof r.json === 'function' && r.ok !== undefined) {
        if (!r.ok) return r.text().then(function (t) { throw new Error(String(t).slice(0, 120)); });
        return r.json();
      }
      if (typeof r === 'string') {
        try { return JSON.parse(r); } catch (e) { return r; }
      }
      return r;
    });
  }

  function delay(ms) { return new Promise(function (r) { setTimeout(r, ms); }); }

  // ---------- 能力检测 ----------
  function detect() {
    if (!player || !player.getAudioEffects || !host || !host.getInfo) {
      setStatus('err', '当前客户端不支持宿主音效接口');
      return Promise.resolve(false);
    }
    return host.getInfo().then(function (info) {
      var caps = (info && info.capabilities) || [];
      state.cap = caps.indexOf('player.audioEffects') >= 0;
      // 开机任务取决于客户端是否声明该能力；旧客户端不声明就隐藏开关，
      // 避免用户勾了却没有任何效果。
      state.startupCap = caps.indexOf('player.audioEffectsStartup') >= 0;
      if (state.cap) {
        setStatus('ok', '已连接 ' + (info.platform || '') + ' ' + (info.version || ''));
        return true;
      }
      setStatus('err', '客户端版本较低，未开放音效接口');
      return false;
    }).catch(function () {
      setStatus('err', '宿主接口暂不可用');
      return false;
    });
  }

  // ---------- 会话 ----------
  function refreshSession(skipAutoApply) {
    if (!state.cap) return Promise.resolve();
    return player.getAudioEffects().then(function (r) {
      r = r || {};
      var prevPlaybackId = state.playbackId;
      state.playbackId = r.playbackId || null;
      state.supported = r.supported || {};
      if (state.playbackId !== prevPlaybackId) state.autoBlocked = false;
      var id = FxMap.fromEffects(r.applied, state.selected);
      state.hostAppliedId = id;
      if (id) {
        state.selected = id;
        state.pending = false;
      }
      // 无播放会话时 applied 必然为 null，不能据此清掉用户已保存的选择。
      // 有会话且宿主确实生效了别的音效时，上面 fromEffects 已经同步过来。
      state.bootstrapped = true;
      updateUi();
      // 拿到播放会话、宿主未应用音效、本地有偏好：自动恢复（失败后不循环重试）
      if (!skipAutoApply && state.playbackId && !id && state.selected && !state.autoBlocked) {
        return applyFx(true);
      }
    }).catch(function () { /* 未播放时可能报错，忽略 */ });
  }

  function waitSession(times) {
    times = times || 10;
    if (state.playbackId || times <= 0) return Promise.resolve();
    return delay(600).then(refreshSession).then(function () { return waitSession(times - 1); });
  }

  // ---------- 应用音效 ----------
  function buildEffects() {
    if (!state.selected) return {};
    if (FxMap.isCustom(state.selected)) {
      var def = findCustom(state.selected.slice(2));
      return def ? FxMap.customToEffects(def, state.supported) || {} : {};
    }
    return FxMap.toEffects(state.selected, state.supported) || {};
  }

  function applyFx(silent) {
    if (!state.playbackId) {
      // 未播放时只持久化偏好，拿到会话后由 refreshSession 自动应用
      state.pending = !!state.selected;
      if (!state.selected) state.persistent = false;
      savePrefs();
      if (!state.selected && player && player.clearAudioEffects) {
        // 没有会话也必须注销宿主的开机任务，否则下次启动还会套旧音效
        player.clearAudioEffects({ playbackId: null, persistent: false }).catch(function () {});
      }
      if (!silent) toast(state.selected ? '已保存设置，播放歌曲后自动生效' : '已恢复原始音效');
      updateUi();
      return Promise.resolve({ ok: true, deferred: true });
    }
    var eff = buildEffects();
    var keys = Object.keys(eff);
    var p;
    // persistent 标记让宿主把这次音效登记为开机任务；宿主只在原生写入成功后
    // 才登记，失败预设不会被记住。关闭开关时传 persistent:false 以注销。
    if (!keys.length) {
      p = player.clearAudioEffects({ playbackId: state.playbackId, persistent: state.persistent }).then(function () {
        state.pending = false;
        if (!silent) toast('已恢复原始音效');
        return { ok: true };
      });
    } else {
      p = player.applyAudioEffects({
        playbackId: state.playbackId, effects: eff, persistent: state.persistent,
      }).then(function () {
        state.pending = false;
        if (!silent) toast(state.selected ? ('已启用：' + effectName(state.selected)) : '已应用');
        return { ok: true };
      });
    }
    return p.catch(function (e) {
      toast('应用失败：' + (e && e.message || String(e)));
      // 失败只提示并回读宿主真实状态，不覆盖用户已保存的偏好
      state.pending = false;
      state.autoBlocked = true;
      return refreshSession(true).then(function () {
        state.selected = state.hostAppliedId;
        updateUi();
        return { ok: false, error: e };
      });
    }).then(function (res) {
      if (res && res.ok) savePrefs();
      return res;
    });
  }

  // ---------- 自定义音效 ----------
  function findCustom(id) {
    for (var i = 0; i < state.customs.length; i++) {
      if (state.customs[i].id === id) return state.customs[i];
    }
    return null;
  }
  function effectName(id) {
    if (!id) return '';
    if (FxMap.isCustom(id)) {
      var def = findCustom(id.slice(2));
      return def ? def.name : '自定义';
    }
    return FxMap.EFFECTS[id] ? FxMap.EFFECTS[id].name : '';
  }
  function validId(id) {
    return id === null || !!FxMap.EFFECTS[id] ||
      (FxMap.isCustom(id) && !!findCustom(id.slice(2)));
  }

  function loadCustoms() {
    var raw = null;
    try { raw = localStorage.getItem('audiofx_customs'); } catch (e) {}
    if (!raw) return;
    try {
      var arr = JSON.parse(raw);
      if (Array.isArray(arr)) state.customs = arr.map(FxMap.normalizeCustom).filter(Boolean);
    } catch (e) {}
  }
  function saveCustoms() {
    try { localStorage.setItem('audiofx_customs', JSON.stringify(state.customs)); } catch (e) {}
    // 统一走 savePrefs，保证 effect / customs / persistent 三个字段一起上报
    savePrefs();
  }

  function selectFx(id) {
    if (state.busy) return;
    if (!validId(id)) return;
    state.selected = state.selected === id ? null : id;
    if (!state.selected) state.persistent = false;
    state.autoBlocked = false;
    state.pending = !!state.selected;
    updateUi();
    applyFx();
  }

  // ---------- 渲染 ----------
  function renderGrid() {
    var box = $('fxGrid');
    box.innerHTML = '';
    FxMap.CATEGORIES.forEach(function (cat) {
      var ids = FxMap.byCategory(cat.id);
      if (!ids.length) return;
      var section = document.createElement('div');
      section.className = 'fx-section';
      var head = document.createElement('div');
      head.className = 'fx-section-head';
      var title = document.createElement('span');
      title.className = 'fx-section-title';
      title.textContent = cat.name;
      var sub = document.createElement('span');
      sub.className = 'fx-section-sub';
      sub.textContent = cat.sub;
      head.appendChild(title);
      head.appendChild(sub);
      section.appendChild(head);
      var grid = document.createElement('div');
      grid.className = 'fx-grid';
      ids.forEach(function (id) {
        var f = FxMap.EFFECTS[id];
        var b = document.createElement('button');
        b.className = 'fx' + (state.selected === id ? ' on' : '');
        b.setAttribute('data-id', id);
        var name = document.createElement('span');
        name.className = 'fx-name';
        name.textContent = f.name;
        var desc = document.createElement('span');
        desc.className = 'fx-desc';
        desc.textContent = f.desc;
        b.appendChild(name);
        b.appendChild(desc);
        b.onclick = function () { selectFx(id); };
        grid.appendChild(b);
      });
      section.appendChild(grid);
      box.appendChild(section);
    });
    // 自定义音效分组
    if (state.customs.length) {
      var customSection = document.createElement('div');
      customSection.className = 'fx-section';
      var customHead = document.createElement('div');
      customHead.className = 'fx-section-head';
      var ct = document.createElement('span');
      ct.className = 'fx-section-title';
      ct.textContent = '自定义音效';
      var cs = document.createElement('span');
      cs.className = 'fx-section-sub';
      cs.textContent = 'CUSTOM';
      customHead.appendChild(ct);
      customHead.appendChild(cs);
      customSection.appendChild(customHead);
      var customGrid = document.createElement('div');
      customGrid.className = 'fx-grid';
      state.customs.forEach(function (def) {
        var id = FxMap.customId(def.id);
        var b = document.createElement('button');
        b.className = 'fx custom' + (state.selected === id ? ' on' : '');
        b.setAttribute('data-id', id);
        var name = document.createElement('span');
        name.className = 'fx-name';
        name.textContent = def.name;
        var desc = document.createElement('span');
        desc.className = 'fx-desc';
        desc.textContent = '自定义曲线 · 可编辑';
        b.appendChild(name);
        b.appendChild(desc);
        b.onclick = function () { selectFx(id); };
        customGrid.appendChild(b);
      });
      customSection.appendChild(customGrid);
      box.appendChild(customSection);
    }
  }

  function syncStartupRow() {
    var chk = $('chkStartup');
    if (!chk) return;
    var visible = state.startupCap && state.cap;
    chk.checked = state.persistent;
    chk.disabled = !visible || !state.selected;
    var row = chk.closest ? chk.closest('.startup-row') : null;
    if (row) row.style.display = visible ? '' : 'none';
  }

  function updateUi() {
    // 不支持音效能力时也要把开机开关行藏起来，不能留死复选框
    syncStartupRow();
    if (!state.cap) {
      $('fxGrid').innerHTML = '';
      $('btnClear').disabled = true;
      return;
    }
    if (!state.selected) state.persistent = false;
    renderGrid();
    syncStartupRow();
    $('btnClear').disabled = !state.selected;
    if (!state.selected) {
      $('fxHint').textContent = '选择音效后立即作用于当前播放；未播放时先保存设置，播放后自动生效。';
    } else if (FxMap.isCustom(state.selected)) {
      var def = findCustom(state.selected.slice(2));
      $('fxHint').textContent = def
        ? '自定义音效：' + def.name + (state.supported.equalizer && state.supported.equalizer.bands
          ? '（精确十段曲线已启用）' : '（宿主暂不支持自定义曲线，已按最接近的预设生效）')
        : '';
    } else {
      $('fxHint').textContent = FxMap.EFFECTS[state.selected].hint;
    }
  }

  // ---------- 偏好 ----------
  function savePrefs() {
    state.updatedAt = Date.now();
    try {
      localStorage.setItem('audiofx_prefs', JSON.stringify({
        effect: state.selected, persistent: state.persistent, updatedAt: state.updatedAt,
      }));
      localStorage.setItem('audiofx_customs', JSON.stringify(state.customs));
    } catch (e) {}
    api('/api/prefs', {
      method: 'POST',
      body: { prefs: { effect: state.selected, customs: state.customs, persistent: state.persistent } },
    }).catch(function () {});
  }

  function applyPrefs(p) {
    p = p || {};
    if (Array.isArray(p.customs)) {
      state.customs = p.customs.map(FxMap.normalizeCustom).filter(Boolean);
      try { localStorage.setItem('audiofx_customs', JSON.stringify(state.customs)); } catch (e) {}
    }
    state.selected = FxMap.isCustom(p.effect) && findCustom(p.effect.slice(2))
      ? p.effect : FxMap.legacyToId(p);
    state.persistent = p.persistent === true && !!state.selected;
    if (typeof p.updatedAt === 'number' && isFinite(p.updatedAt)) state.updatedAt = p.updatedAt;
    updateUi();
  }

  function readLocalPrefs() {
    var raw = null;
    try { raw = localStorage.getItem('audiofx_prefs'); } catch (e) {}
    var local = null;
    if (raw) { try { local = JSON.parse(raw); } catch (e) {} }
    var localCustoms = null;
    try {
      var cr = localStorage.getItem('audiofx_customs');
      if (cr) localCustoms = JSON.parse(cr);
    } catch (e) {}
    if (Array.isArray(localCustoms)) state.customs = localCustoms.map(FxMap.normalizeCustom).filter(Boolean);
    if (local) applyPrefs(local);
    return local;
  }

  function loadPrefs() {
    var local = readLocalPrefs();
    return api('/api/prefs').then(function (d) {
      var remote = d && d.prefs;
      if (!remote) return;
      var localTs = local && typeof local.updatedAt === 'number' && isFinite(local.updatedAt) ? local.updatedAt : 0;
      var remoteTs = typeof remote.updatedAt === 'number' && isFinite(remote.updatedAt) ? remote.updatedAt : 0;
      // 本地有记录也要和服务端按修改时间合并，跨设备修改才能同步过来
      if (!local || remoteTs > localTs) {
        applyPrefs(remote);
        state.updatedAt = remoteTs || Date.now();
        try {
          localStorage.setItem('audiofx_prefs', JSON.stringify({
            effect: state.selected, persistent: state.persistent, updatedAt: state.updatedAt,
          }));
        } catch (e) {}
        if (state.cap && state.playbackId && state.selected) applyFx(true);
      }
    }).catch(function () {});
  }

  // ---------- 自定义音效编辑器 ----------
  var editing = null; // 正在编辑的自定义 id（空 = 新建）

  function openEditor(id) {
    var def = id ? findCustom(id) : null;
    editing = def ? def.id : null;
    var bands = def ? def.bands.slice() : [0, 0, 0, 0, 0, 0, 0, 0, 0, 0];
    var nameInput = $('custName');
    nameInput.value = def ? def.name : '';
    var hostFreqs = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
    var wrap = $('custBands');
    wrap.innerHTML = '';
    bands.forEach(function (gain, i) {
      var row = document.createElement('div');
      row.className = 'band-row';
      var label = document.createElement('span');
      label.className = 'band-label';
      label.textContent = hostFreqs[i] >= 1000 ? (hostFreqs[i] / 1000) + 'k' : String(hostFreqs[i]);
      var slider = document.createElement('input');
      slider.type = 'range';
      slider.min = '-12';
      slider.max = '12';
      slider.step = '0.5';
      slider.value = String(gain);
      slider.className = 'band-slider';
      slider.oninput = function () {
        bands[i] = Number(slider.value);
        val.textContent = (bands[i] > 0 ? '+' : '') + bands[i];
      };
      var val = document.createElement('span');
      val.className = 'band-val';
      val.textContent = (gain > 0 ? '+' : '') + gain;
      row.appendChild(label);
      row.appendChild(slider);
      row.appendChild(val);
      wrap.appendChild(row);
    });
    $('custReverb').value = def && def.reverb || '';
    $('custWidth').value = def && def.width || '';
    var hasRot = !!(state.supported && state.supported.rotation);
    $('custRotRate').value = def && def.rotation ? String(def.rotation.rateHz) : '0.16';
    $('custRotDepth').value = def && def.rotation ? String(def.rotation.depth) : '0.9';
    $('custRotRow').style.display = hasRot ? '' : 'none';
    $('custEditor').classList.add('show');
    $('custBandsRef').textContent = hasRot
      ? '宿主支持自定义十段均衡与声像旋转，参数将精确下发。'
      : '当前客户端仅支持均衡预设，保存后按最接近的预设生效；升级客户端后可精确还原。';
  }

  function closeEditor() {
    $('custEditor').classList.remove('show');
    editing = null;
  }

  function saveEditor() {
    var name = ($('custName').value || '').trim().slice(0, 20) || '自定义音效';
    var bands = [];
    var rows = $('custBands').children;
    for (var i = 0; i < rows.length; i++) {
      var slider = rows[i].children[1];
      bands.push(Number(slider.value));
    }
    var def = {
      id: editing || ('u' + Date.now().toString(36)),
      name: name, bands: bands,
      reverb: $('custReverb').value || null,
      width: $('custWidth').value || null,
      rotation: state.supported && state.supported.rotation
        ? { rateHz: Number($('custRotRate').value), depth: Number($('custRotDepth').value) }
        : null,
    };
    def = FxMap.normalizeCustom(def);
    if (!def) { toast('参数无效，请检查均衡数值'); return; }
    var idx = -1;
    for (var j = 0; j < state.customs.length; j++) {
      if (state.customs[j].id === def.id) { idx = j; break; }
    }
    if (idx >= 0) state.customs[idx] = def;
    else state.customs.push(def);
    state.selected = FxMap.customId(def.id);
    state.autoBlocked = false;
    saveCustoms();
    closeEditor();
    updateUi();
    applyFx();
    toast('已保存自定义音效：' + def.name);
  }

  function deleteCustom() {
    if (!editing) { closeEditor(); return; }
    var id = FxMap.customId(editing);
    state.customs = state.customs.filter(function (d) { return d.id !== editing; });
    if (state.selected === id) {
      state.selected = null;
      state.persistent = false;
      state.autoBlocked = false;
    }
    saveCustoms();
    closeEditor();
    updateUi();
    if (state.selected === null) applyFx();
    toast('已删除自定义音效');
  }

  // ---------- 事件 ----------
  function bind() {
    $('btnClear').onclick = function () { selectFx(null); };
    var chk = $('chkStartup');
    if (chk) chk.onchange = function () {
      if (!state.selected) {
        chk.checked = false;
        toast('请先选择音效再开启开机自动生效');
        return;
      }
      var desired = chk.checked;
      state.persistent = desired;
      updateUi();
      if (!state.cap) { savePrefs(); return; }
      if (state.playbackId) {
        applyFx(true).then(function (res) {
          if (res && res.ok) {
            toast(state.persistent ? '已开启开机自动生效' : '已关闭开机自动生效');
          } else {
            // 写入失败时开关状态要跟宿主实际登记保持一致
            state.persistent = !desired;
            updateUi();
            savePrefs();
          }
        });
      } else if (!desired) {
        // 未在播放时关开关：宿主已把「注销开机任务」放在会话校验之前
        if (player && player.clearAudioEffects) {
          player.clearAudioEffects({ playbackId: null, persistent: false }).catch(function () {});
        }
        savePrefs();
        toast('已关闭开机自动生效');
      } else {
        savePrefs();
        toast('已开启，下次播放后生效');
      }
    };
    $('btnNewCustom').onclick = function () { openEditor(null); };
    $('custClose').onclick = closeEditor;
    $('custSave').onclick = saveEditor;
    $('custDelete').onclick = deleteCustom;
    // 编辑已有自定义音效：双击卡片
    $('fxGrid').ondblclick = function (e) {
      var target = e && e.target;
      while (target && target.getAttribute && !target.getAttribute('data-id')) target = target.parentNode;
      var id = target && target.getAttribute && target.getAttribute('data-id');
      if (id && FxMap.isCustom(id)) openEditor(id.slice(2));
    };
    if (player.onStateChange) {
      player.onStateChange(function (s) {
        s = s || {};
        if (s.is_playing && !state.playbackId) refreshSession().then(waitSession);
      });
    }
  }

  // ---------- 启动 ----------
  function boot() {
    var started = false;
    function start() {
      if (started) return;
      started = true;
      detect().then(function (ok) {
        if (!ok) { updateUi(); return; }
        bind();
        renderGrid();
        updateUi();
        return refreshSession().then(waitSession);
      });
    }
    var prefsReady = loadPrefs();
    prefsReady.then(start, start);
    // 服务端偏好拉取慢了也不让页面卡住，本地偏好已先应用
    delay(800).then(start);
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
