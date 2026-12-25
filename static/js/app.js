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
    var url = API + path + (path.indexOf('?') < 0 ? '?' : '&') + 'access_token=' + encodeURIComponent(getToken());
    var init = { method: options.method || 'GET', headers: { 'Accept': 'application/json' } };
    if (options.body !== undefined) {
      init.headers['Content-Type'] = 'application/json';
      init.body = JSON.stringify(options.body);
    }
    return fetch(url, init).then(function (r) {
      if (!r.ok) return r.text().then(function (t) { throw new Error(t.slice(0, 120)); });
      return r.json();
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
  function refreshSession() {
    if (!state.cap) return Promise.resolve();
    return player.getAudioEffects().then(function (r) {
      r = r || {};
      state.playbackId = r.playbackId || null;
      state.supported = r.supported || {};
      var id = FxMap.fromEffects(r.applied, state.selected);
      var hadApplied = state.bootstrapped && state.selected !== null;
      if (id) {
        state.selected = id;
        state.pending = false;
      } else if ((r.applied === null || r.applied === undefined) && state.bootstrapped && hadApplied && !state.pending) {
        state.selected = null;
      }
      state.bootstrapped = true;
      updateUi();
      // 拿到播放会话、宿主未应用音效、本地有偏好：自动恢复
      if (state.playbackId && !id && state.selected) return applyFx(true);
    }).catch(function () { /* 未播放时可能报错，忽略 */ });
  }

  function waitSession(times) {
    times = times || 10;
    if (state.playbackId || times <= 0) return Promise.resolve();
    return delay(600).then(refreshSession).then(function () { return waitSession(times - 1); });
  }

  // ---------- 应用音效 ----------
  function applyFx(silent) {
    if (!state.playbackId) {
      // 未播放时只持久化偏好，拿到会话后由 refreshSession 自动应用
      state.pending = !!state.selected;
      savePrefs();
      if (!silent) toast('已保存设置，播放歌曲后自动生效');
      return Promise.resolve();
    }
    var eff = {};
    if (state.selected) {
      if (FxMap.isCustom(state.selected)) {
        var def = findCustom(state.selected.slice(2));
        eff = def ? FxMap.customToEffects(def, state.supported) || {} : {};
      } else {
        eff = FxMap.toEffects(state.selected, state.supported) || {};
      }
    }
    var keys = Object.keys(eff);
    var p;
    // persistent 标记让宿主把这次音效登记为开机任务；宿主只在原生写入成功后
    // 才登记，失败预设不会被记住。关闭开关时传 persistent:true 的 clear 以注销。
    var applyOpts = { playbackId: state.playbackId, effects: eff, persistent: state.persistent };
    if (!keys.length) {
      p = player.clearAudioEffects({ playbackId: state.playbackId, persistent: state.persistent }).then(function () {
        state.pending = false;
        if (!silent) toast('已恢复原始音效');
      });
    } else {
      p = player.applyAudioEffects(applyOpts).then(function () {
        state.pending = false;
        if (!silent) toast(state.selected ? ('已启用：' + effectName(state.selected)) : '已应用');
      });
    }
    return p.catch(function (e) {
      toast('应用失败：' + (e && e.message || String(e)));
      // 失败后撤销本次选择并回读宿主真实状态，避免 refreshSession 反复重试
      state.pending = false;
      state.selected = null;
      return refreshSession();
    }).then(savePrefs);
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
    api('/api/prefs', { method: 'POST', body: { prefs: { effect: state.selected, customs: state.customs } } })
      .catch(function () {});
  }

  function selectFx(id) {
    if (state.busy) return;
    if (!validId(id)) return;
    state.selected = state.selected === id ? null : id;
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

  function updateUi() {
    if (!state.cap) {
      $('fxGrid').innerHTML = '';
      $('btnClear').disabled = true;
      return;
    }
    renderGrid();
    $('btnClear').disabled = !state.selected;
    var chk = $('chkStartup');
    if (chk) {
      chk.checked = state.persistent;
      // 客户端未声明开机能力时禁用开关，防止误以为已登记。
      chk.disabled = !state.startupCap;
      var row = chk.closest('.startup-row');
      if (row) row.style.display = state.startupCap ? '' : 'none';
    }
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
    try { localStorage.setItem('audiofx_prefs', JSON.stringify({ effect: state.selected, persistent: state.persistent })); } catch (e) {}
    api('/api/prefs', { method: 'POST', body: { prefs: { effect: state.selected, customs: state.customs, persistent: state.persistent } } })
      .catch(function () {});
  }

  function loadPrefs() {
    var raw = null;
    try { raw = localStorage.getItem('audiofx_prefs'); } catch (e) {}
    var apply = function (p) {
      p = p || {};
      if (Array.isArray(p.customs)) {
        state.customs = p.customs.map(FxMap.normalizeCustom).filter(Boolean);
      }
      state.selected = FxMap.isCustom(p.effect) && findCustom(p.effect.slice(2))
        ? p.effect : FxMap.legacyToId(p);
      state.persistent = p.persistent === true;
      updateUi();
    };
    var local = null;
    if (raw) { try { local = JSON.parse(raw); } catch (e) {} }
    var localCustoms = null;
    try {
      var cr = localStorage.getItem('audiofx_customs');
      if (cr) localCustoms = JSON.parse(cr);
    } catch (e) {}
    if (localCustoms) state.customs = localCustoms.map(FxMap.normalizeCustom).filter(Boolean);
    if (local) { apply(local); return; }
    api('/api/prefs').then(function (d) {
      if (d && d.prefs) apply(d.prefs);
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
    if (state.selected === id) state.selected = null;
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
      state.persistent = chk.checked;
      savePrefs();
      if (!state.cap) return;
      // 立刻把登记状态同步给宿主：勾选时重新应用当前音效（带上 persistent），
      // 取消时同样重应用一次让宿主收到 persistent:false 的 clear 语义由下一次
      // 变更触发；最稳的是有会话就重新下发一次。
      if (state.playbackId) {
        applyFx(true).then(function () {
          toast(state.persistent ? '已开启开机自动生效' : '已关闭开机自动生效');
        });
      } else if (!state.persistent) {
        // 未在播放时关开关：宿主已把「注销开机任务」放在会话校验之前，
        // 这里发一次 clear 让宿主注销登记。无会话时该调用会返回错误，吞掉即可。
        player.clearAudioEffects({ playbackId: null, persistent: false }).catch(function () {});
        toast('已关闭开机自动生效');
      } else {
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
    loadPrefs();
    detect().then(function (ok) {
      if (!ok) return;
      bind();
      renderGrid();
      updateUi();
      return refreshSession().then(waitSession);
    });
  }

  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
