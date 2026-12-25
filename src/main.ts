/// <reference types="@songloft/plugin-sdk" />

// 音效工坊后端：只干一件事——存/取用户音效偏好（换设备后记忆上次音效）。
// 插件不再发起播放：直接借用宿主当前播放会话。
// 真正的音效应用在插件前端页面里调 window.SongloftPlugin.player 完成
//（宿主音效是客户端能力，服务端不参与）。

import { jsonResponse, createRouter } from '@songloft/plugin-sdk';

const router = createRouter();

const MAX_BODY = 64 * 1024;
const REVERBS = ['room', 'hall'];
const WIDTHS = ['subtle', 'wide'];

type Json = Record<string, unknown>;

function isObj(v: unknown): v is Json {
  return !!v && typeof v === 'object' && !Array.isArray(v);
}

/** 只保留结构合法的自定义音效，避免把垃圾/超大对象写进偏好存储。 */
function sanitizeCustom(raw: unknown): Json | null {
  if (!isObj(raw)) return null;
  const bands = raw.bands;
  if (!Array.isArray(bands) || bands.length !== 10) return null;
  const cleanBands: number[] = [];
  for (const g of bands) {
    if (typeof g !== 'number' || !Number.isFinite(g) || g < -12 || g > 12) return null;
    cleanBands.push(Math.round(g * 10) / 10);
  }
  const id = typeof raw.id === 'string' ? raw.id.trim().slice(0, 40) : '';
  if (!id || !/^[A-Za-z0-9_-]+$/.test(id)) return null;
  const name = typeof raw.name === 'string' ? raw.name.trim().slice(0, 20) : '';
  const item: Json = {
    id,
    name: name || '自定义',
    bands: cleanBands,
    reverb: typeof raw.reverb === 'string' && REVERBS.includes(raw.reverb) ? raw.reverb : null,
    width: typeof raw.width === 'string' && WIDTHS.includes(raw.width) ? raw.width : null,
    rotation: null,
  };
  if (isObj(raw.rotation)) {
    const rateHz = raw.rotation.rateHz;
    const depth = raw.rotation.depth;
    if (typeof rateHz === 'number' && Number.isFinite(rateHz) && rateHz >= 0.05 && rateHz <= 2 &&
        typeof depth === 'number' && Number.isFinite(depth) && depth >= 0 && depth <= 1) {
      item.rotation = { rateHz, depth };
    }
  }
  return item;
}

function sanitizePrefs(raw: unknown): Json {
  const prefs = isObj(raw) ? raw : {};
  let effect: string | null = null;
  if (typeof prefs.effect === 'string') {
    const e = prefs.effect.trim();
    // 内置音效 id（d3 / space …）或自定义音效 c:<id>
    if (e.length > 0 && e.length <= 40 && /^[A-Za-z0-9_:-]+$/.test(e)) effect = e;
  }
  const customs: Json[] = [];
  if (Array.isArray(prefs.customs)) {
    const seen = new Set<string>();
    for (const item of prefs.customs.slice(0, 50)) {
      const clean = sanitizeCustom(item);
      const cid = clean && String(clean.id);
      if (!clean || !cid || seen.has(cid)) continue;
      seen.add(cid);
      customs.push(clean);
    }
  }
  // 偏好指向的自定义音效不存在时回落为原声，避免前端保留悬空引用
  if (effect && effect.startsWith('c:')) {
    const cid = effect.slice(2);
    if (!customs.some((c) => c.id === cid)) effect = null;
  }
  if (!effect) {
    // 原声状态不存在开机任务
    return { effect: null, customs, persistent: false, updatedAt: Date.now() };
  }
  return { effect, customs, persistent: prefs.persistent === true, updatedAt: Date.now() };
}

router.get('/api/prefs', async () => {
  const raw = await songloft.storage.get('prefs');
  let prefs = null;
  if (raw) { try { prefs = JSON.parse(String(raw)); } catch {} }
  return jsonResponse({ ok: true, prefs });
});

router.post('/api/prefs', async (req: any) => {
  try {
    const text = String(req.body || '');
    if (text.length > MAX_BODY) return jsonResponse({ ok: false, error: '偏好数据过大' }, 413);
    const body = JSON.parse(text || '{}');
    const prefs = sanitizePrefs(body && body.prefs);
    await songloft.storage.set('prefs', JSON.stringify(prefs));
    return jsonResponse({ ok: true, prefs });
  } catch (e: any) {
    return jsonResponse({ ok: false, error: e?.message || String(e) }, 400);
  }
});

// 宿主通过全局 onHTTPRequest 分发请求
globalThis.onHTTPRequest = (req: any) => router.handle(req);
globalThis.onInit = async () => {};
globalThis.onDeinit = async () => {};
