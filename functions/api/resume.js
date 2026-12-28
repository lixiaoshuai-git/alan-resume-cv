// Cloudflare Pages Function: /api/resume
// D1 is the single source of truth for resume content.
// GitHub repo holds code/templates + static fallback snapshot only.

const MAX_BYTES = 256 * 1024;

export function json(obj, status = 200, extra = {}) {
  return new Response(JSON.stringify(obj), {
    status,
    headers: {
      'Content-Type': 'application/json; charset=utf-8',
      'Cache-Control': 'no-store',
      'Access-Control-Allow-Origin': '*',
      ...extra,
    },
  });
}

async function sha256Hex(str) {
  const buf = await crypto.subtle.digest('SHA-256', new TextEncoder().encode(str));
  return Array.from(new Uint8Array(buf), (b) => b.toString(16).padStart(2, '0')).join('');
}

export async function checkAuth(request, env) {
  const expected = env.EDIT_PASSWORD;
  if (!expected) return { ok: false, resp: json({ ok: false, error: 'server_not_configured', message: '服务端尚未配置编辑密码。' }, 500) };
  const given = request.headers.get('x-edit-password') || '';
  if (!given || given.length > 256) {
    return { ok: false, resp: json({ ok: false, error: 'unauthorized', message: '未提供密码或密码无效。' }, 401) };
  }
  const [h1, h2] = await Promise.all([sha256Hex(given), sha256Hex(expected)]);
  if (h1 !== h2) {
    return { ok: false, resp: json({ ok: false, error: 'unauthorized', message: '编辑密码不正确。' }, 401) };
  }
  return { ok: true };
}

function validateResume(data) {
  if (!data || typeof data !== 'object') return '数据不是有效对象';
  if (!data.common || typeof data.common !== 'object') return '缺少 common 字段';
  for (const lang of ['zh', 'en']) {
    const L = data[lang];
    if (!L || typeof L !== 'object') return `缺少 ${lang} 语言数据`;
    if (typeof L.name !== 'string') return `${lang}.name 必须是字符串`;
    if (!Array.isArray(L.sections)) return `${lang}.sections 必须是数组`;
    for (const s of L.sections) {
      if (!s || typeof s.title !== 'string' || typeof s.type !== 'string') return `${lang} 存在不合法的 section`;
      if (s.type === 'skills') {
        if (!Array.isArray(s.rows)) return `${lang} skills.rows 必须是数组`;
      } else {
        if (!Array.isArray(s.items)) return `${lang} ${s.type}.items 必须是数组`;
      }
    }
  }
  return null;
}

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'GET, POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Edit-Password',
      'Access-Control-Max-Age': '86400',
    },
  });
}

export async function onRequestGet(context) {
  const { request, env } = context;
  if (!env.DB) return json({ ok: false, error: 'no_db', message: '数据库未绑定' }, 500);
  const row = await env.DB.prepare('SELECT data, version, updated_at FROM resume_state WHERE id = 1').first();
  if (!row) {
    // Fallback to static seed in site assets if D1 row has not been seeded yet
    try {
      const assetRes = await env.ASSETS.fetch(new URL('/data/resume.json', request.url));
      if (assetRes.ok) {
        const seed = await assetRes.json();
        return json({ ok: true, data: seed, version: 0, updated_at: null, fallback: true });
      }
    } catch (e) {}
    return json({ ok: false, error: 'not_initialized', message: '简历数据尚未初始化' }, 404);
  }
  let parsed;
  try {
    parsed = JSON.parse(row.data);
  } catch (e) {
    return json({ ok: false, error: 'corrupt_json', message: '云端数据解析失败' }, 500);
  }
  return json({ ok: true, data: parsed, version: row.version, updated_at: row.updated_at });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  if (!env.DB) return json({ ok: false, error: 'no_db', message: '数据库未绑定' }, 500);

  const url = new URL(request.url);
  const action = url.searchParams.get('action') || 'save';

  const auth = await checkAuth(request, env);
  if (!auth.ok) return auth.resp;

  let body = {};
  try {
    const text = await request.text();
    if (text.length > MAX_BYTES * 2) return json({ ok: false, error: 'too_large', message: '请求体过大' }, 413);
    body = text ? JSON.parse(text) : {};
  } catch (e) {
    return json({ ok: false, error: 'bad_json', message: '请求 JSON 格式错误' }, 400);
  }

  if (action === 'verify') {
    return json({ ok: true });
  }

  if (action === 'history') {
    const [hist, cur] = await Promise.all([
      env.DB.prepare('SELECT version, saved_at FROM resume_history ORDER BY version DESC LIMIT 50').all(),
      env.DB.prepare('SELECT version, updated_at FROM resume_state WHERE id = 1').first(),
    ]);
    return json({ ok: true, history: hist.results || [], current: cur || null });
  }

  if (action === 'history-get') {
    const v = Number(body.version);
    if (!Number.isInteger(v) || v < 1) return json({ ok: false, error: 'bad_version', message: '版本号无效' }, 400);
    const row = await env.DB.prepare('SELECT version, data, saved_at FROM resume_history WHERE version = ?').bind(v).first();
    if (!row) return json({ ok: false, error: 'not_found', message: '该历史版本不存在或已被清理' }, 404);
    return json({ ok: true, version: row.version, data: JSON.parse(row.data), saved_at: row.saved_at });
  }

  // action === 'save'
  const data = body.data;
  const err = validateResume(data);
  if (err) return json({ ok: false, error: 'invalid_data', message: '数据结构校验失败：' + err }, 400);

  const jsonStr = JSON.stringify(data);
  if (new TextEncoder().encode(jsonStr).length > MAX_BYTES) {
    return json({ ok: false, error: 'too_large', message: '简历数据超过大小上限（256KB）' }, 413);
  }

  const cur = await env.DB.prepare('SELECT version FROM resume_state WHERE id = 1').first();
  const curVer = cur ? cur.version : 0;
  const baseVersion = typeof body.baseVersion === 'number' ? body.baseVersion : -1;
  const force = body.force === true;

  if (!force && baseVersion !== curVer) {
    return json({
      ok: false,
      error: 'conflict',
      currentVersion: curVer,
      message: `云端已被其他编辑更新到 v${curVer}（你当前基于 v${baseVersion}）。为避免覆盖他人修改，请先同步或选择强制覆盖。`,
    }, 409);
  }

  const nextVer = curVer + 1;
  const now = new Date().toISOString();

  // Atomic batch transaction: update current state + append history + prune >50 versions
  await env.DB.batch([
    env.DB.prepare(
      `INSERT INTO resume_state (id, data, version, updated_at) VALUES (1, ?, ?, ?)
       ON CONFLICT(id) DO UPDATE SET data = excluded.data, version = excluded.version, updated_at = excluded.updated_at`
    ).bind(jsonStr, nextVer, now),
    env.DB.prepare(
      `INSERT OR REPLACE INTO resume_history (version, data, saved_at) VALUES (?, ?, ?)`
    ).bind(nextVer, jsonStr, now),
    env.DB.prepare(
      `DELETE FROM resume_history WHERE version <= ?`
    ).bind(nextVer - 50),
  ]);

  return json({ ok: true, version: nextVer, updated_at: now });
}
