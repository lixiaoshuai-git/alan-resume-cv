// Cloudflare Pages Function: /api/translate
// Server-side bilingual translation for the online resume editor.
// Uses the Workers AI binding (env.AI) and requires the edit password.

import { checkAuth, json } from './resume.js';

const MODEL = '@cf/meta/llama-3.3-70b-instruct-fp8-fast';
const MAX_ITEMS = 40;
const MAX_TEXT = 1500;
const MAX_TOTAL = 15000;

const GLOSSARY = '金蝶苍穹 / 金蝶 AI 苍穹 = Kingdee Cosmic; 金蝶 Agent Studio = Kingdee Agent Studio; 软件杯 = Software Cup; 赛诺菲 D.I.V.E. 菲凡极客项目 = Sanofi D.I.V.E. Program; 菲凡极客 = D.I.V.E.; 校级大创 = University Innovation Program; 课题组方向 = Research Group; 后端负责人 = Backend Lead; 校园失物招领平台 = Campus Lost-and-Found Platform; 大学生心理健康智能平台 = Student Mental Health Platform; 元学习 = Meta-Learning; 大模型 = LLM; 智能体 = Agent; 微调 = fine-tuning; 科研经历 = Research Experience; 项目与实践 = Projects & Experience; 荣誉与奖励 = Honors & Awards; 专业技能 = Skills; 教育背景 = Education; Web 开发 = Web Development; 建模与量化 = Modeling & Quant';

const SYS_TO_EN = `You maintain the bilingual (Chinese/English) resume of a software engineering undergraduate. You will receive FIELD_KIND (where the text appears in the resume), OLD_TEXT (previous source text), OLD_TRANSLATION (its existing translation, may be empty) and NEW_TEXT (updated source text). Write the updated English translation of NEW_TEXT.

Rules:
1. If OLD_TRANSLATION is not empty, start from it: keep its wording and terminology, and change only what NEW_TEXT changed.
2. Resume style — concise and professional:
   - bullet: past-tense action-verb sentence (Built, Developed, ...).
   - stack / skillValue / skillKey / side / subtitle: short noun phrase or label, no verbs; keep technology names as-is.
   - title / section / honor: noun phrase or established resume term.
3. Keep technical terms, product names, proper nouns, abbreviations, numbers and units exactly as written. Glossary: ${GLOSSARY}
4. Output ONLY the translation text. No quotes, no explanations, no leading or trailing whitespace.`;

const SYS_TO_ZH = `你在维护一份软件工程本科生的中英双语简历。你会收到 FIELD_KIND（文本在简历中的位置）、OLD_TEXT（之前的英文原文）、OLD_TRANSLATION（它现有的中文译文，可能为空）和 NEW_TEXT（修改后的英文原文）。请写出 NEW_TEXT 更新后的中文译文。

规则：
1. 若 OLD_TRANSLATION 非空，以它为底稿：沿用它的用词与术语，只改动 NEW_TEXT 变化的含义。
2. 简历风格——简洁、书面：
   - bullet：以动词开头的短句；
   - stack / skillValue / skillKey / side / subtitle：简短名词短语或标签，不加动词，技术名词保持原样；
   - title / section / honor：名词短语或公认的简历用语。
3. 技术名词、产品名、专有名词、缩写、数字与单位保持原样。术语表：${GLOSSARY}
4. 只输出译文文本本身：不要引号、不要解释、不要首尾空白。`;

function cleanOutput(s) {
  let t = String(s == null ? '' : s).replace(/^\uFEFF/, '').trim();
  const pairs = [['"', '"'], ['“', '”'], ['「', '」'], ['`', '`']];
  for (const [l, r] of pairs) {
    if (t.length >= 2 && t.startsWith(l) && t.endsWith(r)) t = t.slice(1, -1).trim();
  }
  return t;
}

function extractText(res) {
  if (!res) return '';
  if (typeof res === 'string') return res;
  if (Array.isArray(res.choices) && res.choices[0]) {
    const c = res.choices[0];
    if (c.message && typeof c.message.content === 'string') return c.message.content;
    if (typeof c.text === 'string') return c.text;
  }
  if (typeof res.response === 'string') return res.response;
  if (res.result) return extractText(res.result);
  return '';
}

export async function onRequestOptions() {
  return new Response(null, {
    status: 204,
    headers: {
      'Access-Control-Allow-Origin': '*',
      'Access-Control-Allow-Methods': 'POST, OPTIONS',
      'Access-Control-Allow-Headers': 'Content-Type, X-Edit-Password',
      'Access-Control-Max-Age': '86400',
    },
  });
}

export async function onRequestPost(context) {
  const { request, env } = context;
  const auth = await checkAuth(request, env);
  if (!auth.ok) return auth.resp;
  if (!env.AI) return json({ ok: false, error: 'no_ai', message: '服务端尚未绑定 Workers AI（缺少 AI binding）' }, 500);

  let body = {};
  try {
    body = await request.json();
  } catch (e) {
    return json({ ok: false, error: 'bad_json', message: '请求 JSON 格式错误' }, 400);
  }
  const from = body && (body.from === 'en' || body.from === 'zh') ? body.from : '';
  if (!from) return json({ ok: false, error: 'bad_from', message: 'from 必须是 zh 或 en' }, 400);

  const items = Array.isArray(body.items) ? body.items : [];
  if (!items.length) return json({ ok: true, results: [] });
  if (items.length > MAX_ITEMS) return json({ ok: false, error: 'too_many', message: '单次翻译条目过多' }, 400);

  let total = 0;
  const clean = [];
  for (const it of items) {
    const text = it && typeof it.text === 'string' ? it.text : '';
    if (text.length > MAX_TEXT) return json({ ok: false, error: 'too_long', message: '单条文本过长（超过 1500 字）' }, 400);
    total += text.length;
    clean.push({
      kind: typeof it.kind === 'string' ? it.kind.slice(0, 32) : 'text',
      text,
      prevText: typeof it.prevText === 'string' ? it.prevText.slice(0, MAX_TEXT) : '',
      prevTarget: typeof it.prevTarget === 'string' ? it.prevTarget.slice(0, MAX_TEXT) : '',
    });
  }
  if (total > MAX_TOTAL) return json({ ok: false, error: 'too_long', message: '本次翻译内容过多，请稍后再试' }, 413);

  const sys = from === 'zh' ? SYS_TO_EN : SYS_TO_ZH;
  const outs = await Promise.all(clean.map(async (it) => {
    if (!it.text.trim()) return '';
    const user = `FIELD_KIND: ${it.kind}\nOLD_TEXT: ${it.prevText || '(none)'}\nOLD_TRANSLATION: ${it.prevTarget || '(none)'}\nNEW_TEXT: ${it.text}`;
    try {
      const res = await env.AI.run(MODEL, {
        messages: [
          { role: 'system', content: sys },
          { role: 'user', content: user },
        ],
      });
      return cleanOutput(extractText(res));
    } catch (e) {
      return null;
    }
  }));

  const results = [];
  let failed = false;
  for (let i = 0; i < clean.length; i++) {
    const t = outs[i];
    if (t == null || !t.trim()) {
      if (clean[i].text.trim()) failed = true;
      results.push('');
    } else {
      results.push(t);
    }
  }
  if (failed) {
    return json({ ok: false, error: 'translate_failed', message: '翻译服务暂时不可用，请稍后重试（或先手动填写另一语言）', results }, 502);
  }
  return json({ ok: true, results });
}