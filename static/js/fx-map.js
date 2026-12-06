/* fx-map.js —— 音效库与宿主预设映射
 *
 * 宿主通过 player.applyAudioEffects 仅接受三类预设：
 *   equalizer: flat / rock / pop / jazz / classical / bassBoost / vocal
 *   reverb:    room / hall
 *   stereoWidth: subtle / wide
 * 每类可不启用。7 × 3 × 3 = 63 种组合，本表从中选取 40 种，互不重复。
 *
 * 限制（宿主原生 DSP 未提供，无法实现）：
 *   - 自定义 EQ 曲线：插件桥接无写频段的接口，只能选预设
 *   - 声像旋转：空间处理器为静态系数，无随时间调制的声像单元
 *   - 压缩 / 动态范围：无对应处理器
 *   - 黑胶失真 / 磁带饱和：无波形整形单元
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
    { id: 'enhance', name: '综合增强', sub: 'ENHANCE' },
  ];

  // 每项：{ name, desc, eq, reverb, width, hint, category }
  // eq/reverb/width 为 null 表示不启用该类效果。
  var EFFECTS = {
    // ---- 空间与环绕 ----
    d3:          { name: '3D丽音',     desc: '中高频补偿 · 宽声场', category: 'spatial', eq: 'jazz',      reverb: 'room', width: 'wide',   hint: '中高频补偿配合宽声场输出。' },
    surround51:  { name: '5.1全景',     desc: '多声道声场包裹',       category: 'spatial', eq: 'classical', reverb: 'hall', width: 'wide',   hint: '双声道条件下以大厅混响与宽展宽近似多声道包围感。' },
    space:       { name: '空间音效',   desc: '纵深声场 · 流行均衡',   category: 'spatial', eq: 'pop',       reverb: 'hall', width: 'wide',   hint: '大厅混响配合宽声场，强化空间纵深。' },
    stereo:      { name: '环绕立体声', desc: '均衡频段 · 宽展宽',     category: 'spatial', eq: 'flat',      reverb: 'hall', width: 'wide',   hint: '保持原始频段，仅扩展立体声宽度与空间残响。' },
    stage:       { name: '舞台现场',   desc: '舞台感 · 摇滚均衡',     category: 'spatial', eq: 'rock',      reverb: 'hall', width: 'wide',   hint: '摇滚频段配合大厅混响，模拟舞台纵深。' },
    virtual:     { name: '虚拟环境',   desc: '沉浸式厅堂 · 高纵深',   category: 'spatial', eq: 'jazz',      reverb: 'hall', width: 'wide',   hint: '爵士频段配合大厅强混响与宽声场，模拟沉浸式虚拟听音环境。' },
    rotate:      { name: '声像旋转',   desc: '360°声像环绕',          category: 'spatial', eq: 'flat',      reverb: 'room', width: 'wide',   rotation: { rateHz: 0.16, depth: 1 }, hint: '等功率声像以 0.16Hz 左右循环移动；宿主未开放旋转能力时回退为宽声场近似。' },

    // ---- 场景模拟 ----
    concert:     { name: '演唱会',     desc: '体育馆 · 大空间混响',   category: 'scene', eq: 'rock',      reverb: 'hall', width: 'subtle', hint: '大声场配合力度均衡，模拟体育馆演出。' },
    hifi:        { name: 'HiFi现场',   desc: '清澈通透 · 小厅感',     category: 'scene', eq: 'flat',      reverb: 'room', width: 'subtle', hint: '原色频段配合轻微厅堂残响。' },
    theater:     { name: '影院模式',   desc: '对白清晰 · 大厅残响',   category: 'scene', eq: 'vocal',     reverb: 'hall', width: 'subtle', hint: '人声频段配合大厅混响，突出对白。' },
    livehouse:   { name: '小型现场',   desc: '爵士频段 · 小厅感',     category: 'scene', eq: 'jazz',      reverb: 'room', width: 'subtle', hint: '爵士频段配合小房间残响，模拟小型演出场地。' },
    chamber:     { name: '室内乐',     desc: '古典均衡 · 厅堂感',     category: 'scene', eq: 'classical', reverb: 'room', width: 'subtle', hint: '古典频段配合房间残响，保留室内乐细节。' },
    bedroom:     { name: '卧室聆听',   desc: '柔和频段 · 轻空间',     category: 'scene', eq: 'pop',       reverb: 'room', width: null,     hint: '流行频段配合轻房间感，适合近距离聆听。' },

    // ---- 人声优化 ----
    vocal:       { name: '纯净人声',   desc: '人声突出 · 伴奏收敛',   category: 'vocal', eq: 'vocal',     reverb: 'room', width: null,     hint: '人声频段配合轻房间感，不加展宽。' },
    gufeng:      { name: '声乐古风',   desc: '古韵人声 · 温润厅堂',   category: 'vocal', eq: 'vocal',     reverb: 'hall', width: 'wide',   hint: '人声频段配合大厅混响与宽声场。' },
    podcast:     { name: '播客清晰',   desc: '语音频段 · 无残响',     category: 'vocal', eq: 'vocal',     reverb: null,  width: null,     hint: '仅启用人声频段，不加混响与展宽，保证语音清晰度。' },
    karaoke:     { name: '伴奏增强',   desc: '伴奏突出 · 轻混响',     category: 'vocal', eq: 'pop',       reverb: 'room', width: 'wide',   hint: '流行频段配合轻混响与宽声场，适合伴奏聆听。' },
    treble:      { name: '明亮高音',   desc: '高频延展 · 轻展宽',     category: 'vocal', eq: 'classical', reverb: null,  width: 'subtle', hint: '古典频段抬升高频细节，配合轻微展宽。' },

    // ---- 低频与力度 ----
    bass:        { name: '超重低音',   desc: '低频澎湃 · 谐波增强',   category: 'bass', eq: 'bassBoost', reverb: null,  width: null,     hint: '仅启用低频增强频段；额外的低频谐波生成宿主不支持。' },
    edm:         { name: '电子舞曲',   desc: '强低频 · 宽声场',       category: 'bass', eq: 'bassBoost', reverb: 'hall', width: 'wide',   hint: '低频增强配合大厅混响与宽声场。' },
    rock:        { name: '摇滚力度',   desc: '中频突出 · 舞台感',     category: 'bass', eq: 'rock',      reverb: 'room', width: 'wide',   hint: '摇滚频段配合房间残响与宽声场。' },
    metal:       { name: '金属冲击',   desc: '高强度 · 大厅残响',     category: 'bass', eq: 'rock',      reverb: 'hall', width: null,     hint: '摇滚频段配合大厅混响，不加展宽。' },
    hiphop:      { name: '嘻哈节奏',   desc: '低频强化 · 轻展宽',     category: 'bass', eq: 'bassBoost', reverb: 'room', width: 'subtle', hint: '低频增强配合轻房间感与轻微展宽。' },
    jazzbass:    { name: '爵士低音',   desc: '低频温暖 · 小厅感',     category: 'bass', eq: 'jazz',      reverb: 'hall', width: null,     hint: '爵士频段配合大厅混响，保留低频温暖感。' },

    // ---- 曲风均衡 ----
    pop:         { name: '流行',       desc: '均衡流行 · 无空间效果', category: 'style', eq: 'pop',       reverb: null,  width: null,     hint: '仅启用流行均衡预设，不使用空间效果。' },
    jazz:        { name: '爵士',       desc: '爵士频段 · 小厅感',     category: 'style', eq: 'jazz',      reverb: 'room', width: null,     hint: '爵士频段配合房间残响。' },
    classical:   { name: '古典',       desc: '古典频段 · 无展宽',     category: 'style', eq: 'classical', reverb: 'hall', width: null,     hint: '古典频段配合大厅混响，不加展宽。' },
    folk:        { name: '民谣',       desc: '自然音色 · 轻展宽',     category: 'style', eq: 'flat',      reverb: null,  width: 'subtle', hint: '原始频段配合轻微展宽，保留自然音色。' },
    blues:       { name: '蓝调',       desc: '中低频 · 房间感',       category: 'style', eq: 'rock',      reverb: 'room', width: 'subtle', hint: '摇滚频段配合房间感与轻微展宽。' },
    acoustic:    { name: '原声',       desc: '原始频段 · 无处理',     category: 'style', eq: 'flat',      reverb: null,  width: null,     hint: '启用平坦均衡，不添加任何空间效果。' },

    // ---- 复古质感 ----
    vinyl:       { name: '黑胶唱片',   desc: '温软质感 · 小厅感',     category: 'retro', eq: 'flat',      reverb: 'room', width: null,     hint: '高频衰减与黑胶失真宿主不支持，当前为温软近似。' },
    tape:        { name: '磁带录音',   desc: '磁带频响 · 轻展宽',     category: 'retro', eq: 'jazz',      reverb: null,  width: 'subtle', hint: '磁带饱和与抖晃宿主不支持，当前为频响近似。' },
    radio:       { name: '收音机',     desc: '中频集中 · 窄声场',     category: 'retro', eq: 'pop',       reverb: null,  width: 'subtle', hint: '中频集中配合轻微展宽，模拟收音机频响。' },
    lounge:      { name: '复古爵士',   desc: '慵懒中频 · 厅堂感',     category: 'retro', eq: 'jazz',      reverb: 'hall', width: 'subtle', hint: '爵士频段配合大厅混响，模拟复古爵士俱乐部。' },

    // ---- 综合增强 ----
    smart:       { name: '智能适配',   desc: '流行均衡 · 综合空间',   category: 'enhance', eq: 'pop',       reverb: 'hall', width: 'subtle', hint: '流行均衡配合大厅混响与轻微展宽，适配多数曲风。' },
    baidu:       { name: '音效增强',   desc: '响度均衡 · 动态提升',   category: 'enhance', eq: 'classical', reverb: 'room', width: 'wide',   hint: '通透均衡配合轻混响；动态压缩宿主不支持。' },
    clarity:     { name: '清晰解析',   desc: '细节突出 · 大厅残响',   category: 'enhance', eq: 'classical', reverb: 'hall', width: 'subtle', hint: '古典频段提升细节，配合大厅混响。' },
    warmth:      { name: '温暖听感',   desc: '中低频温润 · 轻展宽',   category: 'enhance', eq: 'pop',       reverb: 'room', width: 'subtle', hint: '流行频段配合轻房间感与轻微展宽。' },
    neutral:     { name: '原声增强',   desc: '平坦均衡 · 宽声场',     category: 'enhance', eq: 'flat',      reverb: null,  width: 'wide',   hint: '保持原始频段，仅扩展立体声宽度。' },
  };

  // 按分类生成顺序
  var ORDER = [];
  CATEGORIES.forEach(function (c) {
    Object.keys(EFFECTS).forEach(function (id) {
      if (EFFECTS[id].category === c.id) ORDER.push(id);
    });
  });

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

  // supported: 宿主 getAudioEffects().supported；能力不足时回退到预设近似
  function toEffects(id, supported) {
    var f = EFFECTS[id];
    if (!f) return null;
    var eff = {};
    var eqOk = supported && supported.equalizer;
    if (f.bands && eqOk && eqOk.bands) {
      eff.equalizer = { bands: f.bands };
    } else if (f.eq) {
      eff.equalizer = { preset: f.eq };
    }
    if (f.reverb) eff.reverb = { preset: f.reverb };
    if (f.width) eff.stereoWidth = { preset: f.width };
    if (f.rotation && supported && supported.rotation) {
      eff.rotation = f.rotation;
    }
    return eff;
  }

  function fromEffects(applied) {
    if (!applied) return null;
    var eq = applied.equalizer && applied.equalizer.preset || null;
    var rv = applied.reverb && applied.reverb.preset || null;
    var wd = applied.stereoWidth && applied.stereoWidth.preset || null;
    var rot = applied.rotation || null;
    for (var i = 0; i < ORDER.length; i++) {
      var f = EFFECTS[ORDER[i]];
      if ((f.eq || null) !== eq || (f.reverb || null) !== rv || (f.width || null) !== wd) continue;
      var wantRot = f.rotation || null;
      if (rot || wantRot) {
        if (!rot || !wantRot || rot.rateHz !== wantRot.rateHz || rot.depth !== wantRot.depth) continue;
      }
      return ORDER[i];
    }
    return null;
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

  var EQ_PRESET_CURVES = {
    flat: [0, 0, 0, 0, 0, 0, 0, 0, 0, 0],
    rock: [5, 4, 3, 1, -1, -1, 0, 2, 3, 4],
    pop: [-1, 1, 3, 4, 3, 0, -1, -1, 1, 2],
    jazz: [3, 2, 1, 2, -1, -1, 0, 1, 2, 3],
    classical: [4, 3, 2, 1, -1, -1, 0, 2, 3, 4],
    bassBoost: [6, 5, 4, 2, 0, 0, 0, 0, 0, 0],
    vocal: [-2, -1, 0, 2, 4, 4, 3, 1, 0, -1],
  };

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

  return {
    CATEGORIES: CATEGORIES, EFFECTS: EFFECTS, ORDER: ORDER,
    toEffects: toEffects, fromEffects: fromEffects,
    legacyToId: legacyToId, byCategory: byCategory,
    interpolateBands: interpolateBands, nearestPreset: nearestPreset,
    customId: customId, isCustom: isCustom, normalizeCustom: normalizeCustom,
    customToEffects: customToEffects,
  };
});
