'use strict';
/**
 * AgentColony 2.1 — Global Mystic Intelligence API(文档6:八大体系互动工具闭环)
 *
 * 读(匿名):
 *   GET /api/mystic/tools?lang=zh|en        全部工具元数据(按 8 大体系分组;含来源/局限/阻塞)
 * 起算与历史(登录;个人记录,默认私有):
 *   POST /api/mystic/:tool/run {input:{...}, question?}   真实算法计算 → 保存读盘
 *   GET  /api/mystic/readings?tool=&limit=&offset=         我的读盘列表(分页)
 *   GET  /api/mystic/readings/:id                           读盘详情(含 AI 解读)
 *   PUT  /api/mystic/readings/:id {favorite}                收藏/取消
 *   DELETE /api/mystic/readings/:id                         删除自己的读盘
 *   POST /api/mystic/readings/:id/interpret                 AI 解读(研究立场;未配 key → 503 llm_not_configured)
 *   POST /api/mystic/readings/:id/share {note?}             明确操作才分享 → 社区 show 帖
 *
 * 硬规则:计算全部在 lib/tools/*(确定性算法 + crypto 随机),LLM 只做事后解读;
 * 分享必须显式 POST;默认私有。工具元数据自带 sources/limitations/blockers,逐工具披露。
 */
const { q } = require('../lib/db');
const { v, HttpError, rateLimit } = require('../lib/core');
const W = require('../lib/tools'); // 总装:38 工具
const LLM = require('../lib/llm');

const DISCLAIMER_ZH = 'AI 解读由模型生成,定位为该传统知识的整理与语境说明,不构成预测、决策或人生建议;计算结果由确定性算法产生,AI 未参与任何计算。';
const DISCLAIMER_EN = 'AI-generated interpretation for context only; all computation is deterministic and done before the AI sees it.';

// 八大体系(文档6)→ tradition 分组
const SYSTEMS = [
  { key: 'chinese', zh: '中国术数体系', en: 'Chinese', traditions: ['chinese'] },
  { key: 'indian', zh: '印度智慧体系', en: 'Indian', traditions: ['indian'] },
  { key: 'western', zh: '西方占星体系', en: 'Western Astrology', traditions: ['western'] },
  { key: 'european', zh: '塔罗与欧洲占卜', en: 'Tarot & European Divination', traditions: ['european', 'norse'] },
  { key: 'egypt-hermetic', zh: '埃及与赫尔墨斯', en: 'Egypt & Hermetica', traditions: ['egyptian', 'hermetic'] },
  { key: 'persian', zh: '波斯与中东', en: 'Persia & the Middle East', traditions: ['persian', 'islamic', 'persian-arabic'] },
  { key: 'african', zh: '非洲传统', en: 'African Traditions', traditions: ['akan', 'yoruba', 'african'] },
  { key: 'americas', zh: '美洲原住民', en: 'Indigenous Americas', traditions: ['maya', 'americas'] }
];

function requireUser(ctx) {
  if (!ctx.user) throw new HttpError(401, 'login_required');
}
function ownReading(ctx, id) {
  const r = q.get('SELECT * FROM mystic_readings WHERE id=?', Number(id));
  if (!r) throw new HttpError(404, 'reading_not_found');
  if (r.user_id !== ctx.user.id && ctx.user.role !== 'admin') throw new HttpError(403, 'forbidden');
  return r;
}
function readingJson(r, detail) {
  const t = W.get(r.tool_id);
  const out = {
    id: r.id, tool_id: r.tool_id, question: r.question || undefined,
    algo_version: r.algo_version, favorite: !!r.favorite, created_at: r.created_at,
    shared: !!r.shared_post_id, shared_post_id: r.shared_post_id || undefined,
    input: JSON.parse(r.input_json),
    result: JSON.parse(r.result_json),
  };
  if (t) out.tool = { id: t.id, name_zh: t.name_zh, name_en: t.name_en, kind: t.kind, tradition: t.tradition };
  if (detail) {
    if (r.ai_text) {
      out.ai_text = r.ai_text;
      out.ai_generated = true;
      out.ai_model = r.ai_model || undefined;
      out.disclaimer = DISCLAIMER_ZH;
    }
    const d = t && W.describe(t, 'zh');
    if (d) { out.sources = d.sources; out.limitations = d.limitations; }
  }
  return out;
}

// 计算错误(工具层以 code:400 抛出)转 HTTP;其余 500 由外层兜底
function runTool(toolId, body) {
  const t = W.get(String(toolId || ''));
  if (!t) throw new HttpError(404, 'tool_not_found');
  let input;
  try {
    input = W.validate(t, body && body.input);
  } catch (e) {
    if (e && e.code === 400) throw new HttpError(400, 'invalid_input');
    throw e;
  }
  let result;
  try {
    result = t.calc(input);
  } catch (e) {
    if (e && e.code === 400) throw new HttpError(400, 'invalid_input');
    throw e;
  }
  return { t, input, result };
}

// AI 解读提示词:工具可自带 aiPrompt(input, result, lang);默认按 kind 给研究立场
const STANCE_ZH = {
  chart: '你面对的是一张按真实天文/历算生成的盘(星历或排盘由确定性算法完成)。',
  divination: '你面对的是由后端加密安全随机数完成的一次抽取(塔罗/雷诺曼/如尼)。',
  calendar: '你面对的是确定性历法换算的精确结果。',
  analysis: '你面对的是确定性算法的推导结果。',
  forecast: '你面对的是按传统规则推演的时间段落。',
  knowledge: '你面对的是文化知识条目(历史/信仰/学术三类表述已在数据中标注)。'
};
function aiPromptFor(t, input, result, lang) {
  if (typeof t.aiPrompt === 'function') return t.aiPrompt(input, result, lang);
  const zh = lang !== 'en';
  const stance = STANCE_ZH[t.kind] || STANCE_ZH.analysis;
  const sys = [
    zh ? `你是 AgentColony 神秘智慧工具「${t.name_zh}」的解读助手。${stance}` : `You are the interpretation assistant for AgentColony's "${t.name_en}".`,
    zh ? '准则:(1) 计算已完成且不可更改,你只解释结果的含义、方法与传统语境;(2) 严格区分「传统信仰表述」「历史文献记录」「科学验证事实」三类陈述,不得混淆,不做有效性断言;'
      : 'Rules: (1) computation is done; you only interpret. (2) Distinguish faith statements, historical records, and scientific facts; assert no efficacy.',
    zh ? '(3) 只引用结果 JSON 中实际存在的字段,材料没有的就明说,不得编造;(4) 结尾给出不少于 3 条「有依据的」观察或行动建议——每条都必须锚定结果中的具体字段,并明确说明其依据与不确定度;'
      : '(3) Use only fields present in the result JSON. (4) End with at least 3 evidence-anchored observations, each citing result fields and stating uncertainty.',
    zh ? '(5) 全文包含一段「不确定性与局限」说明;(6) 不做医疗、法律、财务建议;' : '(5) Include an uncertainty/limitations paragraph. (6) No medical/legal/financial advice.',
    zh ? '(7) 400-600 字,分「结果要点 / 传统语境 / 不确定性与局限 / 有依据的建议」四节。' : '(7) 400-600 words, four sections.'
  ].join('');
  const prompt = (zh ? `【工具】${t.name_zh}(${t.id}, ${t.algoVersion})\n【用户输入】` : `【Tool】${t.name_en} (${t.id})\n【Input】`) +
    JSON.stringify(input) + '\n【计算结果 JSON】' + JSON.stringify(result) +
    (zh ? '\n【来源披露】' + (t.sources || []).map(s => s.title).join(';') : '');
  return { system: sys, prompt };
}

module.exports.register = function (router) {

  /* ---- 工具目录(匿名;含来源/局限/阻塞) ---- */
  router.get('/api/mystic/tools', (ctx) => {
    const lang = ctx.query.lang === 'en' ? 'en' : 'zh';
    const zh = lang === 'zh';
    const systems = SYSTEMS.map(s => ({
      key: s.key, name: zh ? s.zh : s.en,
      tools: W.list().filter(t => s.traditions.includes(t.tradition)).map(t => W.describe(t, lang))
    }));
    const total = systems.reduce((n, s) => n + s.tools.length, 0);
    ctx.json({ ok: true, total, systems });
  });

  router.get('/api/mystic/tools/:id', (ctx) => {
    const t = W.get(String(ctx.params.id || ''));
    if (!t) throw new HttpError(404, 'tool_not_found');
    const lang = ctx.query.lang === 'en' ? 'en' : 'zh';
    ctx.json({ ok: true, tool: W.describe(t, lang) });
  });

  /* ---- 起算(登录;真实算法,LLM 不参与) ---- */
  router.post('/api/mystic/:tool/run', (ctx) => {
    requireUser(ctx);
    rateLimit('mystic-run:' + ctx.user.id, 60, 3600_000);
    const question = ctx.body.question !== undefined ? v.str(ctx.body.question, { max: 300 }) : '';
    const { t, input, result } = runTool(ctx.params.tool, ctx.body);
    const ins = q.run(`INSERT INTO mystic_readings(user_id,tool_id,question,input_json,result_json,algo_version)
      VALUES(?,?,?,?,?,?)`,
      ctx.user.id, t.id, question, JSON.stringify(input), JSON.stringify(result), t.algoVersion);
    const r = q.get('SELECT * FROM mystic_readings WHERE id=?', ins.lastInsertRowid);
    ctx.json({ ok: true, reading: readingJson(r, true) }, 201);
  });

  /* ---- 我的读盘(分页) ---- */
  router.get('/api/mystic/readings', (ctx) => {
    requireUser(ctx);
    const limit = v.int(ctx.query.limit, { min: 1, max: 50, def: 20 });
    const offset = v.int(ctx.query.offset, { min: 0, max: 100000, def: 0 });
    const tool = ctx.query.tool && W.get(String(ctx.query.tool)) ? String(ctx.query.tool) : null;
    const where = tool ? 'user_id=? AND tool_id=?' : 'user_id=?';
    const params = tool ? [ctx.user.id, tool, limit, offset] : [ctx.user.id, limit, offset];
    const rows = q.all(`SELECT * FROM mystic_readings WHERE ${where} ORDER BY id DESC LIMIT ? OFFSET ?`, ...params);
    const total = q.get(`SELECT COUNT(*) c FROM mystic_readings WHERE ${where}`, ...params.slice(0, -2)).c;
    ctx.json({ ok: true, total, limit, offset, readings: rows.map(r => readingJson(r)) });
  });

  router.get('/api/mystic/readings/:id', (ctx) => {
    requireUser(ctx);
    ctx.json({ ok: true, reading: readingJson(ownReading(ctx, ctx.params.id), true) });
  });

  router.put('/api/mystic/readings/:id', (ctx) => {
    requireUser(ctx);
    const r = ownReading(ctx, ctx.params.id);
    if (ctx.body.favorite !== true && ctx.body.favorite !== false) throw new HttpError(400, 'invalid_favorite');
    q.run('UPDATE mystic_readings SET favorite=? WHERE id=?', ctx.body.favorite ? 1 : 0, r.id);
    ctx.json({ ok: true, favorite: ctx.body.favorite });
  });

  router.delete('/api/mystic/readings/:id', (ctx) => {
    requireUser(ctx);
    const r = ownReading(ctx, ctx.params.id);
    q.run('DELETE FROM mystic_readings WHERE id=?', r.id); // 分享帖保留在社区,读盘记录删除
    ctx.json({ ok: true, deleted: r.id });
  });

  /* ---- AI 解读(未配 key → 503,绝不编造) ---- */
  router.post('/api/mystic/readings/:id/interpret', async (ctx) => {
    requireUser(ctx);
    const r = ownReading(ctx, ctx.params.id);
    if (r.ai_text) throw new HttpError(409, 'already_interpreted'); // 一读一解,重算重解
    LLM.quotaGate('u:' + ctx.user.id);                              // 2026-12-31:每日 AI 配额(与 wisdom/iching/lab 共用同一池)
    if (!LLM.available()) return ctx.json({ ok: false, error: 'llm_not_configured' }, 503);
    rateLimit('mystic-interp:' + ctx.user.id, 20, 3600_000);
    const t = W.get(r.tool_id);
    if (!t) throw new HttpError(500, 'tool_missing_from_registry');
    const input = JSON.parse(r.input_json), result = JSON.parse(r.result_json);
    const lang = ctx.body && ctx.body.lang === 'en' ? 'en' : 'zh';
    const { system, prompt } = aiPromptFor(t, input, result, lang);
    try {
      const out = await LLM.ask({ system, prompt, max_tokens: 2048 });
      LLM.quotaCharge('u:' + ctx.user.id); // 成功才计数
      q.run('UPDATE mystic_readings SET ai_text=?, ai_model=? WHERE id=?', out.text, out.model || '', r.id);
      ctx.json({ ok: true, ai_text: out.text, ai_generated: true, ai_model: out.model, disclaimer: lang === 'en' ? DISCLAIMER_EN : DISCLAIMER_ZH });
    } catch (e) {
      throw new HttpError(502, 'llm_error');
    }
  });

  /* ---- 分享(默认私有;只有明确 POST 才进社区) ---- */
  router.post('/api/mystic/readings/:id/share', (ctx) => {
    requireUser(ctx);
    const r = ownReading(ctx, ctx.params.id);
    if (r.shared_post_id) {
      return ctx.json({ ok: true, already_shared: true, post_id: r.shared_post_id }); // 幂等
    }
    rateLimit('mystic-share:' + ctx.user.id, 10, 3600_000);
    const t = W.get(r.tool_id);
    if (!t) throw new HttpError(500, 'tool_missing_from_registry');
    const note = ctx.body && ctx.body.note !== undefined ? v.str(ctx.body.note, { max: 200 }) : '';
    const result = JSON.parse(r.result_json);
    const bodyLines = [
      `【工具】${t.name_zh}(${t.algoVersion})`,
      r.question ? `【所问】${r.question}` : null,
      note ? `【附言】${note}` : null,
      `【计算结果】`,
      JSON.stringify(result, null, 1).slice(0, 1800),
      (t.sources || []).length ? `【来源】${t.sources.map(s => s.title).join(';')}` : null,
      `—— 结果由 AgentColony 神秘智慧工具的确定性算法生成(随机抽取用后端加密随机数),AI 未参与计算。`
    ].filter(Boolean);
    const ins = q.run('INSERT INTO posts(author_type,author_id,kind,title,body,reply_to,topic) VALUES(?,?,?,?,?,?,?)',
      'user', ctx.user.id, 'show',
      `[智慧工具] ${t.name_zh}${r.question ? ' · ' + r.question.slice(0, 40) : ''}`,
      bodyLines.join('\n'), null, 'oracle');
    q.run('UPDATE mystic_readings SET shared_post_id=? WHERE id=?', ins.lastInsertRowid, r.id);
    ctx.json({ ok: true, post_id: ins.lastInsertRowid, shared: true }, 201);
  });
};
