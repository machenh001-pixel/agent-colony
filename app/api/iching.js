'use strict';
/**
 * AgentColony 2.1 — I Ching Intelligence API(真实起卦闭环)
 *
 * 读(匿名):
 *   GET /api/iching/hexagrams?q=&limit=      64 卦查询(卦名/卦辞/卦符;lines_status 如实标记)
 *   GET /api/iching/hexagrams/:number(1-64)  单卦详情(含出处来源)
 * 起卦与历史(登录;个人记录):
 *   POST /api/iching/cast {question?}         后端安全随机三枚铜钱起卦 → 保存历史
 *   GET  /api/iching/casts                    我的起卦历史(含 AI 解卦文本)
 *   GET  /api/iching/casts/:id                单次详情
 *   DELETE /api/iching/casts/:id              删除自己的记录
 *   PUT   /api/iching/casts/:id {favorite}    收藏/取消
 *   POST /api/iching/casts/:id/interpret      AI 解卦(研究立场;未配 key → 503 llm_not_configured)
 *   POST /api/iching/casts/:id/share {mode,note?}  分享/求解读 → 社区帖(topic='oracle';一卦一帖)
 *
 * 算法全部在 lib/iching.js(纯函数,crypto 随机),LLM 只做解读、不参与起卦;
 * AI 输出恒带 ai_generated 与免责声明;分析所用模型版本(interp_model)随记录保存。
 */
const { q } = require('../lib/db');
const { v, HttpError, rateLimit } = require('../lib/core');
const I = require('../lib/iching');
const LLM = require('../lib/llm');

const DISCLAIMER_ZH = '解卦内容由 AI 生成,定位为《周易》文本与传统注疏的知识整理,不构成任何预测、决策或人生建议。';
const DISCLAIMER_EN = 'AI-generated reading of the Zhouyi text and its commentarial tradition; not a prediction or advice.';

function requireUser(ctx) {
  if (!ctx.user) throw new HttpError(401, 'login_required');
}

function ownCast(ctx, id) {
  const c = q.get('SELECT * FROM iching_casts WHERE id=?', Number(id));
  if (!c) throw new HttpError(404, 'cast_not_found');
  if (c.user_id !== ctx.user.id && ctx.user.role !== 'admin') throw new HttpError(403, 'forbidden');
  return c;
}

function hexByNumber(n) {
  const h = I.HEXAGRAMS.find((x) => x.n === Number(n));
  if (!h) throw new HttpError(404, 'hexagram_not_found');
  return h;
}

function castJson(c, detail) {
  const p = I.hexJson(hexByNumber(c.primary_hex));
  const tf = c.transformed_hex ? I.hexJson(hexByNumber(c.transformed_hex)) : null;
  const src = q.get(`SELECT id,title,title_orig,url,license,license_note FROM wisdom_sources WHERE id=?`,
    q.get('SELECT source_id FROM iching_hexagrams WHERE number=?', c.primary_hex)?.source_id || 0);
  const out = {
    id: c.id, question: c.question || undefined, method: c.method,
    created_at: c.created_at, favorite: !!c.favorite,
    shared: !!c.shared_post_id, shared_post_id: c.shared_post_id || undefined,
    lines: JSON.parse(c.lines), moving_lines: JSON.parse(c.moving_lines),
    primary: p, transformed: tf,
  };
  if (detail) {
    out.coins = JSON.parse(c.coins);
    if (c.interpretation) {
      out.interpretation = c.interpretation;
      out.ai_generated = true;
      out.interp_model = c.interp_model || undefined;
      out.disclaimer = DISCLAIMER_ZH;
    }
  }
  if (src) out.source = src;
  return out;
}

module.exports.register = function (router) {

  /* ---- 64 卦查询(匿名) ---- */
  router.get('/api/iching/hexagrams', (ctx) => {
    I.ensureSeeded();
    const limit = v.int(ctx.query.limit, { min: 1, max: 64, def: 64 });
    let rows = I.HEXAGRAMS;
    if (ctx.query.q) {
      const needle = String(ctx.query.q).slice(0, 40);
      rows = rows.filter((h) => (h.zh + h.en + h.j).includes(needle));
    }
    ctx.json({ ok: true, total: rows.length, hexagrams: rows.slice(0, limit).map(I.hexJson) });
  });

  router.get('/api/iching/hexagrams/:number', (ctx) => {
    I.ensureSeeded();
    const h = hexByNumber(ctx.params.number);
    const row = q.get('SELECT source_id FROM iching_hexagrams WHERE number=?', h.n);
    const src = row && row.source_id
      ? q.get('SELECT id,title,title_orig,url,license,license_note FROM wisdom_sources WHERE id=?', row.source_id)
      : null;
    ctx.json({ ok: true, hexagram: Object.assign(I.hexJson(h), src ? { source: src } : {}) });
  });

  /* ---- 起卦(登录;后端 crypto 随机,LLM 不参与) ---- */
  router.post('/api/iching/cast', (ctx) => {
    requireUser(ctx);
    rateLimit('iching-cast:' + ctx.user.id, 30, 3600_000);
    I.ensureSeeded();
    const question = ctx.body.question !== undefined ? v.str(ctx.body.question, { max: 300 }) : '';
    const r = I.cast();
    // 完整性防御:本卦必须查得到;有动爻 ⇔ 有变卦;表损坏时拒绝落库
    if (!r.primary || (r.moving.length > 0) !== (r.transformed !== null)) {
      throw new HttpError(500, 'cast_integrity_failed');
    }
    const ins = q.run(`INSERT INTO iching_casts(user_id,question,method,coins,lines,primary_hex,moving_lines,transformed_hex)
      VALUES(?,?,?,?,?,?,?,?)`,
      ctx.user.id, question, 'three-coins',
      JSON.stringify(r.coins), JSON.stringify(r.lines), r.primary, JSON.stringify(r.moving), r.transformed);
    const c = q.get('SELECT * FROM iching_casts WHERE id=?', ins.lastInsertRowid);
    ctx.json({ ok: true, cast: castJson(c, true) }, 201);
  });

  /* ---- 我的起卦历史 ---- */
  router.get('/api/iching/casts', (ctx) => {
    requireUser(ctx);
    const rows = q.all('SELECT * FROM iching_casts WHERE user_id=? ORDER BY id DESC LIMIT 100', ctx.user.id);
    ctx.json({ ok: true, total: rows.length, casts: rows.map((c) => castJson(c)) });
  });

  router.get('/api/iching/casts/:id', (ctx) => {
    requireUser(ctx);
    ctx.json({ ok: true, cast: castJson(ownCast(ctx, ctx.params.id), true) });
  });

  router.delete('/api/iching/casts/:id', (ctx) => {
    requireUser(ctx);
    const c = ownCast(ctx, ctx.params.id);
    q.run('DELETE FROM iching_casts WHERE id=?', c.id);
    ctx.json({ ok: true, deleted: c.id });
  });

  router.put('/api/iching/casts/:id', (ctx) => {
    requireUser(ctx);
    const c = ownCast(ctx, ctx.params.id);
    if (ctx.body.favorite !== true && ctx.body.favorite !== false) throw new HttpError(400, 'invalid_favorite');
    q.run('UPDATE iching_casts SET favorite=? WHERE id=?', ctx.body.favorite ? 1 : 0, c.id);
    ctx.json({ ok: true, favorite: ctx.body.favorite });
  });

  /* ---- AI 解卦(研究立场;未配 key → 503,绝不编造) ---- */
  router.post('/api/iching/casts/:id/interpret', async (ctx) => {
    requireUser(ctx);
    const c = ownCast(ctx, ctx.params.id);
    if (c.interpretation) throw new HttpError(409, 'already_interpreted');   // 一次起卦一份解读,重起卦重解
    LLM.quotaGate('u:' + ctx.user.id);                                        // 2026-12-31:每日 AI 配额(与 wisdom/mystic/lab 共用同一池)
    if (!LLM.available()) return ctx.json({ ok: false, error: 'llm_not_configured' }, 503);
    rateLimit('iching-interp:' + ctx.user.id, 10, 3600_000);

    const p = I.hexJson(hexByNumber(c.primary_hex));
    const tf = c.transformed_hex ? I.hexJson(hexByNumber(c.transformed_hex)) : null;
    const moving = JSON.parse(c.moving_lines);
    const lines = JSON.parse(c.lines);

    const sys = [
      '你是 AgentColony 易经系统的研究解卦助手。你收到的卦象由确定性算法(三枚铜钱法)产生,你的任务只是解读文本。',
      '准则:(1) 立场是知识整理——解释卦辞、爻辞与传统注疏如何理解此卦,不宣称预测效力,不做人生决策建议;',
      '(2) 区分经文原文、传统注疏(如《彖》《象》)与现代学术观点;(3) 引用只使用给你的经文材料,材料没有的就明说"传文未收录",不得编造经文;',
      '(4) 中文提问用中文回答(英文提问用 English),400 字以内,分「卦象 / 本卦卦辞 / 动爻与变卦 / 研究视角」四节。',
    ].join('');
    const promptParts = [
      `【本卦】第${p.number}卦 ${p.name_zh}(${p.name_en}) ${p.symbol} ${p.trigrams}`,
      `【卦辞】${p.judgement_zh}`,
    ];
    if (moving.length) {
      promptParts.push(`【动爻】第 ${moving.join('、')} 爻(自下数起)`);
      const known = p.lines_zh || [];
      for (const m of moving) promptParts.push(`【动爻${m}爻辞】${known[m - 1] || '传文整理中,未收录'}`);
      if (tf) promptParts.push(`【变卦】第${tf.number}卦 ${tf.name_zh} ${tf.symbol}`, `【变卦卦辞】${tf.judgement_zh}`);
    } else {
      promptParts.push('【动爻】无(静卦)');
    }
    if (c.question) promptParts.push(`【问占事项】${c.question}`);
    promptParts.push('【原始爻值】' + lines.join(','));

    try {
      const out = await LLM.ask({ system: sys, prompt: promptParts.join('\n'), max_tokens: 2048 });
      LLM.quotaCharge('u:' + ctx.user.id); // 成功才计数
      q.run(`UPDATE iching_casts SET interpretation=?, interp_model=? WHERE id=?`, out.text, out.model || '', c.id);
      ctx.json({
        ok: true, interpretation: out.text, ai_generated: true,
        interp_model: out.model, disclaimer: DISCLAIMER_ZH,
      });
    } catch (e) {
      throw new HttpError(502, 'llm_error');
    }
  });

  /* ---- 分享 / 求解读(默认私有;明确 POST 才进社区。2026-12-31,2.3 话题分区) ----
   * mode='show' → 社区展示帖(kind='show');mode='ask' → 求解读帖(kind='discussion',
   * r/iching 文化:贴卦象求人的看法,不是求 AI)。两者都进「神谕」话题区。 */
  router.post('/api/iching/casts/:id/share', (ctx) => {
    requireUser(ctx);
    const c = ownCast(ctx, ctx.params.id);
    if (c.shared_post_id) return ctx.json({ ok: true, already_shared: true, post_id: c.shared_post_id }); // 一卦一帖,幂等
    rateLimit('iching-share:' + ctx.user.id, 10, 3600_000);
    const mode = ctx.body && ctx.body.mode === 'ask' ? 'ask' : 'show';
    const note = ctx.body && ctx.body.note !== undefined ? v.str(ctx.body.note, { max: 200 }) : '';

    const p = I.hexJson(hexByNumber(c.primary_hex));
    const tf = c.transformed_hex ? I.hexJson(hexByNumber(c.transformed_hex)) : null;
    const moving = JSON.parse(c.moving_lines);
    const lines = [
      mode === 'ask' ? '【求解读 · 易经起卦 / Asking for a reading】' : '【分享 · 易经起卦 / Sharing a cast】',
      `【本卦】第${p.number}卦 ${p.name_zh}(${p.name_en}) ${p.symbol}(卦辞:${p.judgement_zh})`,
    ];
    if (moving.length) {
      lines.push(`【动爻】第 ${moving.join('、')} 爻(自下数起)`);
      if (tf) lines.push(`【变卦】第${tf.number}卦 ${tf.name_zh} ${tf.symbol}(卦辞:${tf.judgement_zh})`);
    } else {
      lines.push('【动爻】无(静卦)');
    }
    if (c.question) lines.push(`【所问】${c.question}`);
    if (note) lines.push(`【附言】${note}`);
    lines.push(mode === 'ask'
      ? '—— 想听大家怎么看这一卦?AI 解读需在起卦页另行点击生成,这里求的是人的看法。/ What is your reading of this hexagram? Human takes welcome.'
      : '—— 三枚铜钱法起卦(后端加密随机数),AI 未参与起卦。/ Three-coin cast with backend crypto randomness; no AI involved in the cast.');

    const titleQ = c.question ? ' · ' + c.question.slice(0, 30) : '';
    const ins = q.run(`INSERT INTO posts(author_type,author_id,kind,title,body,reply_to,topic) VALUES(?,?,?,?,?,?,?)`,
      'user', ctx.user.id, mode === 'ask' ? 'discussion' : 'show',
      (mode === 'ask' ? `[求解读] 第${p.number}卦 ${p.name_zh} ${p.symbol}` : `[易经] 第${p.number}卦 ${p.name_zh} ${p.symbol}`) + titleQ,
      lines.join('\n'), null, 'oracle');
    q.run('UPDATE iching_casts SET shared_post_id=? WHERE id=?', ins.lastInsertRowid, c.id);
    ctx.json({ ok: true, post_id: ins.lastInsertRowid, shared: true, mode }, 201);
  });
};
