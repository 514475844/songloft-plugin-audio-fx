const test = require('node:test');
const assert = require('node:assert/strict');
const FxMap = require('../static/js/fx-map.js');

const EQ_PRESETS = ['flat', 'rock', 'pop', 'jazz', 'classical', 'bassBoost', 'vocal'];
const REVERB = ['room', 'hall'];
const WIDTH = ['subtle', 'wide'];

test('39 种音效齐全且元数据完整', () => {
  assert.equal(FxMap.ORDER.length, 39);
  assert.equal(new Set(FxMap.ORDER).size, 39);
  for (const id of FxMap.ORDER) {
    const f = FxMap.EFFECTS[id];
    assert.ok(f && f.name && f.desc && f.hint, `${id} 元数据缺失`);
    assert.ok(f.category, `${id} 缺少分类`);
  }
});

test('每种音效映射的预设都是宿主支持的值，且至少有一种效果', () => {
  for (const id of FxMap.ORDER) {
    const f = FxMap.EFFECTS[id];
    if (f.eq) assert.ok(EQ_PRESETS.includes(f.eq), `${id} EQ 非法: ${f.eq}`);
    if (f.reverb) assert.ok(REVERB.includes(f.reverb), `${id} 混响非法: ${f.reverb}`);
    if (f.width) assert.ok(WIDTH.includes(f.width), `${id} 展宽非法: ${f.width}`);
    assert.ok(f.eq || f.reverb || f.width, `${id} 没有任何效果`);
  }
});

test('音效组合区分度：39 种组合互不重复', () => {
  const combos = FxMap.ORDER.map((id) => {
    const f = FxMap.EFFECTS[id];
    return `${f.eq || '-'}|${f.reverb || '-'}|${f.width || '-'}`;
  });
  assert.equal(new Set(combos).size, combos.length, '存在重复的三元组组合');
});

test('分类完整：7 个分类覆盖全部音效', () => {
  assert.equal(FxMap.CATEGORIES.length, 7);
  const grouped = FxMap.CATEGORIES.flatMap((c) => FxMap.byCategory(c.id));
  assert.equal(grouped.length, FxMap.ORDER.length);
  assert.equal(new Set(grouped).size, FxMap.ORDER.length);
  for (const c of FxMap.CATEGORIES) {
    assert.ok(c.name && c.sub, `${c.id} 分类元数据缺失`);
    assert.ok(FxMap.byCategory(c.id).length > 0, `${c.id} 分类为空`);
  }
});

test('关键音效映射到预期预设', () => {
  assert.equal(FxMap.EFFECTS.d3.name, '3D丽音');
  assert.equal(FxMap.EFFECTS.d3.eq, 'jazz');
  assert.equal(FxMap.EFFECTS.d3.reverb, 'room');
  assert.equal(FxMap.EFFECTS.d3.width, 'wide');
  assert.equal(FxMap.EFFECTS.bass.eq, 'bassBoost');
  assert.equal(FxMap.EFFECTS.bass.reverb, null);
  assert.equal(FxMap.EFFECTS.vocal.eq, 'vocal');
  assert.equal(FxMap.EFFECTS.vinyl.width, null);
  assert.equal(FxMap.EFFECTS.podcast.reverb, null);
  assert.equal(FxMap.EFFECTS.podcast.width, null);
});

test('toEffects 只发送宿主支持的字段，空/未知 id 返回 null', () => {
  assert.deepEqual(FxMap.toEffects('d3'), {
    equalizer: { preset: 'jazz' },
    reverb: { preset: 'room' },
    stereoWidth: { preset: 'wide' },
  });
  assert.deepEqual(FxMap.toEffects('bass'), { equalizer: { preset: 'bassBoost' } });
  assert.equal(FxMap.toEffects(null), null);
  assert.equal(FxMap.toEffects('nope'), null);
});

test('fromEffects 能从宿主回读反推音效 id', () => {
  const fullSupport = {
    equalizer: { bands: { count: 10 } },
    reverb: { presets: REVERB }, stereoWidth: { presets: WIDTH }, rotation: {},
  };
  for (const id of FxMap.ORDER) {
    assert.equal(FxMap.fromEffects(FxMap.toEffects(id, fullSupport)), id, `${id} 回读失败`);
  }
  assert.equal(FxMap.fromEffects(null), null);
  assert.equal(FxMap.fromEffects({}), null); // 全空 effects 不是任何音效；原声靠 applied===null 判断
});

test('legacyToId 迁移老偏好，非法值返回 null', () => {
  assert.equal(FxMap.legacyToId({ effect: 'd3' }), 'd3');
  assert.equal(FxMap.legacyToId({ effect: 'unknown' }), null);
  assert.equal(FxMap.legacyToId({ equalizer: 'bassBoost', reverb: null, stereoWidth: null }), 'bass');
  assert.equal(FxMap.legacyToId({ equalizer: null, reverb: null, stereoWidth: null }), null);
  assert.equal(FxMap.legacyToId(null), null);
});

test('旋转音效在宿主支持时下发真实 rateHz/depth，不支持时回退预设', () => {
  const supported = { rotation: { rate: [0.05, 2], depth: [0, 1] } };
  assert.deepEqual(FxMap.toEffects('rotate', supported), {
    equalizer: { preset: 'flat' }, reverb: { preset: 'room' }, stereoWidth: { preset: 'wide' },
    rotation: { rateHz: 0.16, depth: 1 },
  });
  const noRotation = { equalizer: { presets: EQ_PRESETS } };
  assert.deepEqual(FxMap.toEffects('rotate', noRotation), {
    equalizer: { preset: 'flat' }, reverb: { preset: 'room' }, stereoWidth: { preset: 'wide' },
  });
  // 回读带 rotation 的 applied 应识别为旋转音效而非其它 flat|room|wide 音效
  assert.equal(FxMap.fromEffects(FxMap.toEffects('rotate', supported)), 'rotate');
});

test('酷狗六段曲线插值到宿主十段，端点与范围正确', () => {
  const bands = FxMap.interpolateBands([1, -1, 0.5, 2.5, 3, 2]);
  assert.equal(bands.length, 10);
  assert.equal(bands[0], 1);        // 31Hz 低于首段，取 120Hz 值
  assert.equal(bands[9], 2);        // 16kHz 高于末段，取 12kHz 值
  assert.ok(bands.every((g) => g >= -12 && g <= 12));
  assert.equal(FxMap.interpolateBands([1, 2, 3]), null);
});

test('自定义音效校验、编解码与能力回退', () => {
  const def = {
    id: 'my1', name: '我的低音', bands: [5, 4, 3, 1, -1, -1, 0, 2, 3, 4],
    reverb: 'hall', width: null, rotation: { rateHz: 0.2, depth: 0.8 },
  };
  assert.equal(FxMap.isCustom(FxMap.customId('my1')), true);
  assert.equal(FxMap.isCustom('d3'), false);
  assert.deepEqual(FxMap.normalizeCustom(def), def);

  // 全能力：bands + rotation 精确下发
  const full = { equalizer: { bands: { count: 10 } }, rotation: {} };
  assert.deepEqual(FxMap.customToEffects(def, full), {
    equalizer: { bands: def.bands }, reverb: { preset: 'hall' },
    rotation: { rateHz: 0.2, depth: 0.8 },
  });
  // 旧客户端：曲线按最近预设回退，rotation 丢弃
  const legacy = { equalizer: { presets: EQ_PRESETS } };
  const fallback = FxMap.customToEffects(def, legacy);
  assert.deepEqual(fallback.equalizer, { preset: 'rock' });
  assert.equal(fallback.rotation, undefined);

  // 非法定义拒绝
  assert.equal(FxMap.normalizeCustom({ ...def, bands: [1, 2, 3] }), null);
  assert.equal(FxMap.normalizeCustom({ ...def, bands: def.bands.map(() => 99) }), null);
  assert.equal(FxMap.normalizeCustom({ ...def, rotation: { rateHz: 9, depth: 0.5 } }).rotation, null);
  assert.equal(FxMap.customToEffects(null, full), null);
});
