/* fx-map.js —— 音效库与宿主预设映射
 *
 * 宿主通过 player.applyAudioEffects 接受：
 *   equalizer: 预设 flat / rock / pop / jazz / classical / bassBoost / vocal，或十段自定义 bands
 *   reverb:    room / hall
 *   stereoWidth: subtle / wide
 *   rotation:  { rateHz, depth }
 *   dynamics:  light / medium / heavy（压缩）
 *   texture:   vinyl / tube / tape（黑胶 / 电子管 / 磁带质感）
 *   surround:  virtual51 / cinema（虚拟 5.1 / 影院环绕）
 * 能力不足时由 supported 降级（缺哪个就省略哪个）。
 *
 * 响度对齐（2026-12-25）：
 * 宿主会给带空间/材质类效果的音效按 EQ 正增益与混响、展宽、压缩、质感、环绕系数
 * 预留输出余量，而「仅 EQ、无空间效果」的预设完全不压 —— 旧映射里两者相差 20 dB 以上
 * （电子舞曲 -22 dB vs 原声 0 dB）。本表做法：
 *   1. 所有音效一律用显式十段曲线下发，曲线整体压到 ≤ 0 dB（只衰减不提升），
 *      宿主余量计算不再触发；
 *   2. 按每条音效自带的空间系数（混响/展宽/压缩/质感/环绕）统一校准，使全部音效
 *      的加权响度都落在 LOUD_TARGET_DB（-8 dB），切换音效不再忽大忽小。
 * 旧客户端不支持自定义 bands 时退回预设名，维持原有行为。
 */
(function (root, factory) {
  var api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  if (root) root.FxMap = api;
})(typeof window !== 'undefined' ? window : globalThis, function () {
  'use strict';

  // 分类：顺序即页面分组顺序
  var CATEGORIES = [
    { id: 'spatial', name: '空间与环绕', sub: 'SPATIAL' },
    { id: 'scene', name: '场景模拟', sub: 'SCENE' },
    { id: 'vocal', name: '人声优化', sub: 'VOCAL' },
    { id: 'bass', name: '低频与力度', sub: 'BASS' },
    { id: 'style', name: '曲风均衡', sub: 'GENRE' },
    { id: 'retro', name: '复古质感', sub: 'RETRO' },
  ];

  // 每项：{ name, desc, eq, reverb, width, dynamics, texture, surround, rotation, hint, category }
  // eq/reverb/width/dynamics/texture/surround 为 null/缺省表示不启用该类效果。
  var EFFECTS = {
    // ---- 空间与环绕 ----
    d3:          { name: '3D丽音',     desc: '虚拟环绕 · 中高频补偿', category: 'spatial', eq: 'jazz',      reverb: null,   width: 'subtle', dynamics: null,   texture: null,    surround: 'virtual51', hint: '爵士均衡提亮中高频，虚拟 5.1 环绕配合轻微展宽，声场更有包裹感。' },
    surround51:  { name: '5.1全景',     desc: '虚拟影院 · 多声道包围', category: 'spatial', eq: 'classical', reverb: null,   width: 'subtle', dynamics: null,   texture: null,    surround: 'cinema',    hint: '古典均衡配合虚拟影院环绕与轻微展宽，双声道下近似多声道包围感。' },
    space:       { name: '空间音效',   desc: '大厅纵深 · 流行均衡',   category: 'spatial', eq: 'pop',       reverb: 'hall', width: 'wide',   dynamics: null,   texture: null,    surround: null,        hint: '流行均衡配合大厅混响与宽声场，强化空间纵深。' },
    rotate:      { name: '声像旋转',   desc: '360°声像环绕',          category: 'spatial', eq: 'flat',      reverb: 'room', width: 'wide',   dynamics: null,   texture: null,    surround: null,        rotation: { rateHz: 0.16, depth: 1 }, hint: '等功率声像以 0.16Hz 左右循环移动；宿主未开放旋转能力时回退为宽声场近似。' },

    // ---- 场景模拟 ----
    concert:     { name: '演唱会',     desc: '体育馆 · 大空间混响',   category: 'scene', eq: 'rock',      reverb: 'hall', width: 'subtle', dynamics: 'light', texture: null,   surround: null,        hint: '摇滚均衡、轻度压缩与大厅混响，模拟现场演出的密度。' },
    livehouse:   { name: '小型现场',   desc: '爵士频段 · 小厅感',     category: 'scene', eq: 'jazz',      reverb: 'room', width: 'subtle', dynamics: null,   texture: null,    surround: null,        hint: '爵士频段配合小房间残响与轻微展宽，模拟小型演出场地。' },
    chamber:     { name: '室内乐',     desc: '古典均衡 · 音乐厅感',   category: 'scene', eq: 'classical', reverb: 'hall', width: 'subtle', dynamics: null,   texture: null,    surround: null,        hint: '古典均衡配合大厅混响与轻微展宽，保留室内乐细节。' },
    theater:     { name: '影院模式',   desc: '对白清晰 · 影院环绕',   category: 'scene', eq: 'vocal',     reverb: null,   width: 'subtle', dynamics: null,   texture: null,    surround: 'cinema',    hint: '人声均衡配合虚拟影院环绕，对白更清晰、有包围感。' },
    bedroom:     { name: '卧室聆听',   desc: '柔和频段 · 轻房间感',   category: 'scene', eq: 'pop',       reverb: 'room', width: null,     dynamics: null,   texture: null,    surround: null,        hint: '流行频段配合轻房间感，适合近距离聆听。' },

    // ---- 人声优化 ----
    vocal:       { name: '纯净人声',   desc: '人声突出 · 伴奏收敛',   category: 'vocal', eq: 'vocal',     reverb: 'room', width: null,     dynamics: null,   texture: null,    surround: null,        hint: '人声频段配合轻房间感，不加展宽。' },
    gufeng:      { name: '声乐古风',   desc: '古韵人声 · 温润厅堂',   category: 'vocal', eq: 'vocal',     reverb: 'hall', width: 'subtle', dynamics: null,   texture: null,    surround: null,        hint: '人声频段配合大厅混响与轻微展宽，温润古风听感。' },
    podcast:     { name: '播客清晰',   desc: '语音频段 · 轻压缩',     category: 'vocal', eq: 'vocal',     reverb: null,   width: null,     dynamics: 'light', texture: null,   surround: null,        hint: '人声频段加轻度动态压缩，语音更清晰稳定。' },
    karaoke:     { name: '伴奏增强',   desc: '伴奏突出 · 轻混响',     category: 'vocal', eq: 'pop',       reverb: 'room', width: 'wide',   dynamics: null,   texture: null,    surround: null,        hint: '流行频段配合轻混响与宽声场，适合伴奏聆听。' },
    treble:      { name: '明亮高音',   desc: '高频提亮 · 纯均衡',     category: 'vocal', eq: 'classical', reverb: null,   width: null,     dynamics: null,   texture: null,    surround: null,        hint: '古典均衡抬升高频细节，不添加空间效果。' },

    // ---- 低频与力度 ----
    bass:        { name: '超重低音',   desc: '低频澎湃 · 纯均衡',     category: 'bass', eq: 'bassBoost', reverb: null,   width: null,     dynamics: null,   texture: null,    surround: null,        hint: '低频增强频段；额外的低频谐波生成宿主不支持。' },
    edm:         { name: '电子舞曲',   desc: '强低频 · 压缩弹性',     category: 'bass', eq: 'bassBoost', reverb: 'room', width: 'subtle', dynamics: 'medium', texture: null,  surround: null,        hint: '低音增强配合小房间混响、轻微展宽与中度压缩，低频更有弹性。' },
    hiphop:      { name: '嘻哈节奏',   desc: '低频强化 · 紧致轻压缩', category: 'bass', eq: 'bassBoost', reverb: null,   width: 'subtle', dynamics: 'light', texture: null,   surround: null,        hint: '低频增强配合轻微展宽与轻度压缩，收紧节奏不拖尾。' },
    rock:        { name: '摇滚力度',   desc: '中频突出 · 轻压缩',     category: 'bass', eq: 'rock',      reverb: null,   width: 'subtle', dynamics: 'light', texture: null,   surround: null,        hint: '摇滚频段配合轻微展宽与轻度压缩，力度更足。' },
    metal:       { name: '金属冲击',   desc: '高强度 · 重压缩大厅',   category: 'bass', eq: 'rock',      reverb: 'hall', width: null,     dynamics: 'heavy', texture: null,   surround: null,        hint: '摇滚频段配合重度压缩与大厅残响，冲击更硬更猛。' },

    // ---- 曲风均衡 ----
    pop:         { name: '流行',       desc: '均衡流行 · 无空间效果', category: 'style', eq: 'pop',       reverb: null,   width: null,     dynamics: null,   texture: null,    surround: null,        hint: '仅启用流行均衡预设，不使用空间效果。' },
    jazz:        { name: '爵士',       desc: '爵士频段 · 小厅感',     category: 'style', eq: 'jazz',      reverb: 'room', width: null,     dynamics: null,   texture: null,    surround: null,        hint: '爵士频段配合房间残响。' },
    classical:   { name: '古典',       desc: '古典频段 · 大厅混响',   category: 'style', eq: 'classical', reverb: 'hall', width: null,     dynamics: null,   texture: null,    surround: null,        hint: '古典频段配合大厅混响，不加展宽。' },
    folk:        { name: '民谣',       desc: '自然音色 · 轻展宽',     category: 'style', eq: 'flat',      reverb: null,   width: 'subtle', dynamics: null,   texture: null,    surround: null,        hint: '原始频段配合轻微展宽，保留自然音色。' },
    blues:       { name: '蓝调',       desc: '中低频 · 房间感',       category: 'style', eq: 'rock',      reverb: 'room', width: 'subtle', dynamics: null,   texture: null,    surround: null,        hint: '摇滚频段配合房间感与轻微展宽。' },
    acoustic:    { name: '原声',       desc: '原始频段 · 无处理',     category: 'style', eq: 'flat',      reverb: null,   width: null,     dynamics: null,   texture: null,    surround: null,        hint: '平坦均衡，不添加任何空间效果。' },

    // ---- 复古质感 ----
    vinyl:       { name: '黑胶唱片',   desc: '温软质感 · 小厅感',     category: 'retro', eq: 'flat',      reverb: 'room', width: null,     dynamics: null,   texture: 'vinyl', surround: null,        hint: '平坦均衡配合黑胶质感与小房间混响，带轻微底噪与温软失真。' },
    tape:        { name: '磁带录音',   desc: '磁带频响 · 轻展宽',     category: 'retro', eq: 'jazz',      reverb: null,   width: 'subtle', dynamics: null,   texture: 'tape',  surround: null,        hint: '爵士均衡配合磁带质感与轻微展宽，模拟磁带饱和与高频衰减。' },
    radio:       { name: '收音机',     desc: '中频集中 · 电台压缩',   category: 'retro', eq: 'pop',       reverb: null,   width: null,     dynamics: 'heavy', texture: null,   surround: null,        hint: '流行频段配合重度动态压缩，模拟电台广播的响亮平整听感。' },
    lounge:      { name: '复古爵士',   desc: '慵懒中频 · 厅堂感',     category: 'retro', eq: 'jazz',      reverb: 'room', width: null,     dynamics: null,   texture: 'tube',  surround: null,        hint: '爵士均衡配合电子管质感与房间混响，复古俱乐部氛围。' },
  };

  // 按分类生成顺序
  var ORDER = [];
  CATEGORIES.forEach(function (c) {
    Object.keys(EFFECTS).forEach(function (id) {
      if (EFFECTS[id].category === c.id) ORDER.push(id);
    });
  });

  // ---------- 宿主预设曲线（与宿主 eq-presets 保持一致） ----------
  var EQ_PRESET_CURVES = {
    flat:      [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    rock:      [5, 4, 3, 1, -1, -1, 0, 2, 3, 4],
    pop:       [-1, 1, 3, 4, 3, 0, -1, -1, 1, 2],
    jazz:      [3, 2, 1, 2, -1, -1, 0, 1, 2, 3],
    classical: [4, 3, 2, 1, -1, -1, 0, 2, 3, 4],
    bassBoost: [6, 5, 4, 2, 0, 0, 0, 0, 0, 0],
    vocal:     [-2, -1, 0, 2, 4, 4, 3, 1, 0, -1],
  };

  // ---------- 响度对齐 ----------
  // 宿主 spatialProfile 的固定系数（与 songloft-player-lynx plugin-spatial-effects.ts 对齐）
  var PEAK = { room: 1.28, hall: 1.48 };          // 干声 0.9 + 混响反射总幅值 0.38 / 0.58
  var SIDE = { subtle: 1.2, wide: 1.5 };
  var MAKEUP = { light: 1, medium: 2, heavy: 3 }; // dB（编译进 makeup 系数，等效衰减 1/2/3 dB）
  var TEX_GAIN = { vinyl: 1.03, tube: 1.54, tape: 1.184 };
  var SUR_GAIN = { virtual51: 1.5, cinema: 1.69 };

  // 简易响度权重（31..16k 十段）
  var LOUD_W = [0.5, 0.7, 1, 1.2, 1.2, 1.2, 1.1, 1, 0.9, 0.8];
  var LOUD_W_SUM = LOUD_W.reduce(function (a, b) { return a + b; }, 0);
  var LOUD_TARGET_DB = -8;

  // 该音效自带的宿主衰减（dB，正数 = 会变小）
  function hostLossDb(id) {
    var f = EFFECTS[id];
    if (!f) return 0;
    var p = 1;
    if (f.reverb) p *= PEAK[f.reverb];
    if (f.width) p *= SIDE[f.width];
    if (f.dynamics) p *= Math.pow(10, MAKEUP[f.dynamics] / 20);
    if (f.texture) p *= TEX_GAIN[f.texture];
    if (f.surround) p *= SUR_GAIN[f.surround];
    return 20 * Math.log10(p);
  }

  function weightedMean(arr) {
    var s = 0;
    for (var i = 0; i < arr.length; i++) s += arr[i] * LOUD_W[i];
    return s / LOUD_W_SUM;
  }

  // 生成某音效最终下发的十段曲线（全部 ≤ 0 dB，且响度已对齐）
  var bandsCache = {};
  function bandsOf(id) {
    var f = EFFECTS[id];
    if (!f) return null;
    if (bandsCache[id]) return bandsCache[id];
    var base = EQ_PRESET_CURVES[f.eq || 'flat'];
    var mx = Math.max.apply(null, base);
    var depth = mx - weightedMean(base);
    var loss = hostLossDb(id);
    // 曲线幅度按剩余余量缩放：确保「空间衰减 + 曲线深度」不超过对齐目标，
    // 这样最终曲线的最大段 ≤ 0 dB，宿主不再按正增益预留额外余量。
    var scale = depth > 0
      ? Math.max(0, Math.min(1, (Math.abs(LOUD_TARGET_DB) - loss) / depth))
      : 0;
    var shape = base.map(function (v) { return v * scale; });
    var smx = Math.max.apply(null, shape);
    var norm = shape.map(function (v) { return v - smx; });
    var nmean = weightedMean(norm);
    var shift = LOUD_TARGET_DB - (nmean - loss);
    if (shift > 0) shift = 0;
    var out = norm.map(function (v) {
      var b = Math.round((v + shift) * 10) / 10;
      return b > 0 ? 0 : b;
    });
    bandsCache[id] = out;
    return out;
  }

  // 酷狗六段均衡插值到宿主十段频点（31/62/125/250/500/1k/2k/4k/8k/16k）
  var KUGOU_FREQS = [120, 320, 1000, 3000, 8000, 12000];
  var HOST_FREQS = [31, 62, 125, 250, 500, 1000, 2000, 4000, 8000, 16000];
  function interpolateBands(six) {
    if (!Array.isArray(six) || six.length !== 6) return null;
    var out = [];
    for (var i = 0; i < HOST_FREQS.length; i++) {
      var hz = HOST_FREQS[i];
      if (hz <= KUGOU_FREQS[0]) { out.push(six[0]); continue; }
      if (hz >= KUGOU_FREQS[5]) { out.push(six[5]); continue; }
      for (var j = 0; j < 5; j++) {
        if (hz >= KUGOU_FREQS[j] && hz <= KUGOU_FREQS[j + 1]) {
          var t = (Math.log(hz) - Math.log(KUGOU_FREQS[j])) /
            (Math.log(KUGOU_FREQS[j + 1]) - Math.log(KUGOU_FREQS[j]));
          out.push(six[j] + t * (six[j + 1] - six[j]));
          break;
        }
      }
    }
    return out.map(function (g) { return Math.round(Math.max(-12, Math.min(12, g)) * 10) / 10; });
  }

  function presetSupported(supported, key, value) {
    if (!supported) return false;
    var s = supported[key];
    if (!s) return false;
    if (Array.isArray(s.presets)) return s.presets.indexOf(value) >= 0;
    return true;
  }

  // supported: 宿主 getAudioEffects().supported；能力不足时回退到预设近似
  function toEffects(id, supported) {
    var f = EFFECTS[id];
    if (!f) return null;
    var eff = {};
    var bandsOk = !!(supported && supported.equalizer && supported.equalizer.bands);
    if (bandsOk) eff.equalizer = { bands: bandsOf(id).slice() };
    else if (f.eq) eff.equalizer = { preset: f.eq };
    if (f.reverb) eff.reverb = { preset: f.reverb };
    if (f.width) eff.stereoWidth = { preset: f.width };
    if (f.dynamics && presetSupported(supported, 'dynamics', f.dynamics)) eff.dynamics = { preset: f.dynamics };
    if (f.texture && presetSupported(supported, 'texture', f.texture)) eff.texture = { preset: f.texture };
    if (f.surround && presetSupported(supported, 'surround', f.surround)) eff.surround = { preset: f.surround };
    if (f.rotation && supported && supported.rotation) {
      eff.rotation = { rateHz: f.rotation.rateHz, depth: f.rotation.depth };
    }
    return eff;
  }

  function eqMatches(id, appliedEq) {
    var f = EFFECTS[id];
    if (!appliedEq) return false;
    if (appliedEq.preset) return (f.eq || null) === appliedEq.preset;
    if (Array.isArray(appliedEq.bands)) {
      var want = bandsOf(id);
      if (!want || appliedEq.bands.length !== want.length) return false;
      for (var i = 0; i < want.length; i++) {
        if (Math.abs(Number(appliedEq.bands[i]) - want[i]) > 0.11) return false;
      }
      return true;
    }
    return false;
  }

  // 比较某类可选效果（reverb / stereoWidth / dynamics / texture / surround）。
  // 客户端不支持该类能力时会省掉字段：仅软匹配（第二遍）允许音效有值但回读缺失。
  function optionalMatch(wantPreset, appliedField, soft) {
    var got = appliedField && appliedField.preset;
    if (wantPreset) {
      if (got === wantPreset) return true;
      return !!(soft && got === undefined);
    }
    return got === undefined;
  }

  function effectMatches(id, applied, soft) {
    var f = EFFECTS[id];
    if (!f) return false;
    if (!eqMatches(id, applied.equalizer || null)) return false;
    if (!optionalMatch(f.reverb, applied.reverb, soft)) return false;
    if (!optionalMatch(f.width, applied.stereoWidth, soft)) return false;
    if (!optionalMatch(f.dynamics, applied.dynamics, soft)) return false;
    if (!optionalMatch(f.texture, applied.texture, soft)) return false;
    if (!optionalMatch(f.surround, applied.surround, soft)) return false;
    var rot = applied.rotation || null, wantRot = f.rotation || null;
    if (rot || wantRot) {
      if (wantRot && !rot) { if (!soft) return false; }
      else if (!wantRot || rot.rateHz !== wantRot.rateHz || rot.depth !== wantRot.depth) return false;
    }
    return true;
  }

  // 回读宿主 applied → 反推音效 id。
  // preferred：当前已选中的音效 id。旧客户端不支持新能力时，几种音效可能塌成同一组
  // 基础参数；若当前选中的就能对上，优先保留它，避免界面跳到同名效果的另一个。
  function fromEffects(applied, preferred) {
    if (!applied) return null;
    var list = ORDER;
    if (preferred && EFFECTS[preferred]) {
      // 先试当前选中的（严格 → 宽松），再试其余全部
      if (effectMatches(preferred, applied, false) || effectMatches(preferred, applied, true)) return preferred;
      list = ORDER.filter(function (x) { return x !== preferred; });
    }
    for (var pass = 0; pass < 2; pass++) {
      for (var i = 0; i < list.length; i++) {
        if (effectMatches(list[i], applied, pass === 1)) return list[i];
      }
    }
    return null;
  }

  // ---------- 自定义音效 ----------
  // 偏好格式：{ effect: 'c:customId' | 预设id }
  // 自定义定义：{ id, name, bands:[10], reverb, width, rotation }
  function customId(id) { return 'c:' + id; }
  function isCustom(id) { return typeof id === 'string' && id.indexOf('c:') === 0; }

  function normalizeCustom(raw) {
    if (!raw || typeof raw !== 'object') return null;
    var bands = raw.bands;
    if (!Array.isArray(bands) || bands.length !== 10 ||
        bands.some(function (g) { return typeof g !== 'number' || !isFinite(g) || g < -12 || g > 12; }))
      return null;
    var reverb = raw.reverb === 'room' || raw.reverb === 'hall' ? raw.reverb : null;
    var width = raw.width === 'subtle' || raw.width === 'wide' ? raw.width : null;
    var rotation = null;
    if (raw.rotation && typeof raw.rotation === 'object' &&
        typeof raw.rotation.rateHz === 'number' && isFinite(raw.rotation.rateHz) &&
        raw.rotation.rateHz >= 0.05 && raw.rotation.rateHz <= 2 &&
        typeof raw.rotation.depth === 'number' && isFinite(raw.rotation.depth) &&
        raw.rotation.depth >= 0 && raw.rotation.depth <= 1) {
      rotation = { rateHz: raw.rotation.rateHz, depth: raw.rotation.depth };
    }
    var name = typeof raw.name === 'string' ? raw.name.slice(0, 20) : '';
    return {
      id: typeof raw.id === 'string' && raw.id ? raw.id.slice(0, 40) : '',
      name: name || '自定义', bands: bands, reverb: reverb, width: width, rotation: rotation,
    };
  }

  // 自定义音效下发：bands 需要宿主支持，否则按曲线最近预设回退
  function nearestPreset(bands) {
    var best = 'flat', bestDist = Infinity;
    Object.keys(EQ_PRESET_CURVES).forEach(function (name) {
      var curve = EQ_PRESET_CURVES[name];
      var dist = 0;
      for (var i = 0; i < 10; i++) dist += (bands[i] - curve[i]) * (bands[i] - curve[i]);
      if (dist < bestDist) { bestDist = dist; best = name; }
    });
    return best;
  }

  function customToEffects(def, supported) {
    def = normalizeCustom(def);
    if (!def) return null;
    var eff = {};
    var eqOk = supported && supported.equalizer && supported.equalizer.bands;
    if (eqOk) eff.equalizer = { bands: def.bands };
    else eff.equalizer = { preset: nearestPreset(def.bands) };
    if (def.reverb) eff.reverb = { preset: def.reverb };
    if (def.width) eff.stereoWidth = { preset: def.width };
    if (def.rotation && supported && supported.rotation) eff.rotation = def.rotation;
    return eff;
  }

  function legacyToId(prefs) {
    if (!prefs) return null;
    if (typeof prefs.effect === 'string') return EFFECTS[prefs.effect] ? prefs.effect : null;
    var eq = prefs.equalizer || null;
    var rv = prefs.reverb || null;
    var wd = prefs.stereoWidth || null;
    if (!eq && !rv && !wd) return null;
    for (var i = 0; i < ORDER.length; i++) {
      var f = EFFECTS[ORDER[i]];
      if ((f.eq || null) === eq && (f.reverb || null) === rv && (f.width || null) === wd) return ORDER[i];
    }
    return null;
  }

  // 按分类返回音效 id 列表
  function byCategory(categoryId) {
    return ORDER.filter(function (id) { return EFFECTS[id].category === categoryId; });
  }

  return {
    CATEGORIES: CATEGORIES, EFFECTS: EFFECTS, ORDER: ORDER,
    toEffects: toEffects, fromEffects: fromEffects,
    legacyToId: legacyToId, byCategory: byCategory,
    interpolateBands: interpolateBands, nearestPreset: nearestPreset,
    customId: customId, isCustom: isCustom, normalizeCustom: normalizeCustom,
    customToEffects: customToEffects,
    bandsOf: bandsOf, hostLossDb: hostLossDb, LOUD_TARGET_DB: LOUD_TARGET_DB,
  };
});
