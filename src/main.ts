/// <reference types="@songloft/plugin-sdk" />

// 音效工坊后端：只干一件事——存/取用户音效偏好（换设备后记忆上次音效）。
// 插件不再发起播放：直接借用宿主当前播放会话。
// 真正的音效应用在插件前端页面里调 window.SongloftPlugin.player 完成
//（宿主音效是客户端能力，服务端不参与）。

import { jsonResponse, createRouter } from '@songloft/plugin-sdk';

const router = createRouter();

async function callHostAPI<T = unknown>(method: string, path: string, body?: unknown): Promise<T> {
  const host = await songloft.plugin.getHostUrl();
  const token = await songloft.plugin.getToken();
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    'Content-Type': 'application/json',
  };
  const payload = body === undefined ? undefined : JSON.stringify(body);
  const resp = await fetch(host + path, { method, headers, body: payload });
  if (!resp.ok) {
    const t = await resp.text().catch(() => '');
    throw new Error(`宿主接口错误 ${resp.status}: ${t.slice(0, 200)}`);
  }
  return (await resp.json()) as T;
}

router.get('/api/prefs', async () => {
  const raw = await songloft.storage.get('prefs');
  let prefs = null;
  if (raw) { try { prefs = JSON.parse(String(raw)); } catch {} }
  return jsonResponse({ ok: true, prefs });
});

router.post('/api/prefs', async (req: any) => {
  try {
    const body = JSON.parse(req.body || '{}');
    await songloft.storage.set('prefs', JSON.stringify(body.prefs ?? {}));
    return jsonResponse({ ok: true });
  } catch (e: any) {
    return jsonResponse({ ok: false, error: e?.message || String(e) }, 400);
  }
});

// 宿主通过全局 onHTTPRequest 分发请求
globalThis.onHTTPRequest = (req: any) => router.handle(req);
globalThis.onInit = async () => {};
globalThis.onDeinit = async () => {};
