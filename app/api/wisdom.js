'use strict';
/**
 * AgentColony 2.1 — 全球智慧知识生态 API
 *
 * 读(匿名):
 *   GET /api/wisdom/traditions                 8 大传统 + 词条计数
 *   GET /api/wisdom/entries?tradition=&type=&q=&limit=&offset=   词条列表(仅 published)
 *   GET /api/wisdom/entries/:idOrSlug          词条详情(draft 仅策划者/admin 可见)
 * 写(curator/admin):
 *   POST /api/wisdom/entries                   新建词条
 *   PUT  /api/wisdom/entries/:id               更新
 *   DELETE /api/wisdom/entries/:id             删除(仅 admin)
 * AI 解读(匿名,限流):
 *   POST /api/wisdom/interpret                 LLM 解读(未配 key → 503 llm_not_configured)
 *
 * 角色约定:users.role ∈ user | curator | admin(curator 可编辑词条,不能删/不能对账)。
 */
const { q } = require('../lib/db');
const { v, HttpError, rateLimit } = require('../lib/core');
const W = require('../lib/wisdom');
const LLM = require('../lib/llm');

const ENTRY_TYPES = ['classic', 'term', 'technique', 'ritual', 'figure'];
const DISCLAIMER_ZH = '内容由 AI 生成,定位为传统智慧的知识整理与研究参考,不构成任何预测、医疗或决策建议。';
const DISCLAIMER_EN = 'AI-generated research summary of traditional wisdom; not a prediction, medical or decision-making claim.';

function requireCurator(ctx) {
  if (!ctx.user) throw new HttpError(401, 'login_required');
  if (ctx.user.role !== 'admin' && ctx.user.role !== 'curator') throw new HttpError(403, 'forbidden');
}
function isAdmin(ctx) { return !!ctx.user && ctx.user.role === 'admin'; }
function isCurator(ctx) { return !!ctx.user && (ctx.user.role === 'admin' || ctx.user.role === 'curator'); }

function traditionBySlug(slug) {
  return q.get('SELECT * FROM wisdom_traditions WHERE slug=?', slug);
}
function findEntry(idOrSlug) {
  if (/^\d+$/.test(String(idOrSlug))) return q.get('SELECT * FROM wisdom_entries WHERE id=?', Number(idOrSlug));
  return q.get('SELECT * FROM wisdom_entries WHERE slug=?', String(idOrSlug));
}
/* 收藏(2.1 第二阶段):登录用户的词条收藏集,用于列表页渲染 ♥ 状态 */
function favSet(userId) {
  if (!userId) return new Set();
  return new Set(q.all('SELECT entry_id FROM wisdom_favorites WHERE user_id=?', userId).map((r) => r.entry_id));
}
/* 来源路由用:校验传统 slug(空串 = 通用) */
function validTraditionSlug(raw) {
  const slug = raw ? v.slug(raw) : '';
  if (slug && !W.TRADITIONS.some((x) => x.slug === slug)) throw new HttpError(404, 'tradition_not_found');
  return slug;
}

module.exports.register = function (router) {

  /* ---- 文献来源管理(2.1 第三阶段:来源/版权/许可;公开读,curator 写,admin 删) ---- */
  const SOURCE_KINDS = ['classic', 'translation', 'study', 'site', 'museum', 'oral'];
  const SOURCE_LICENSES = ['public-domain', 'licensed', 'original', 'unknown'];

  function sourceJson(s, citedBy) {
    return {
      id: s.id, title: s.title, title_orig: s.title_orig || undefined, tradition: s.tradition || undefined,
      kind: s.kind, author: s.author || undefined, era: s.era || undefined,
      url: s.url || undefined, license: s.license, license_note: s.license_note || undefined,
      status: s.status, cited_by: citedBy !== undefined ? citedBy : undefined,
    };
  }

  router.get('/api/wisdom/sources', (ctx) => {
    W.ensureSeeded();
    const where = ["s.status='active'"];
    const params = [];
    if (ctx.query.tradition) { where.push('s.tradition=?'); params.push(v.slug(ctx.query.tradition)); }
    if (ctx.query.kind) { where.push('s.kind=?'); params.push(v.enum(ctx.query.kind, SOURCE_KINDS)); }
    if (ctx.query.q) {
      const like = '%' + String(ctx.query.q).slice(0, 60) + '%';
      where.push('(s.title LIKE ? OR s.title_orig LIKE ? OR s.author LIKE ?)');
      params.push(like, like, like);
    }
    const rows = q.all(`SELECT s.*,
        (SELECT COUNT(*) FROM wisdom_entries e WHERE e.source_id=s.id)
      + (SELECT COUNT(*) FROM iching_hexagrams h WHERE h.source_id=s.id) cited
      FROM wisdom_sources s WHERE ${where.join(' AND ')} ORDER BY s.id LIMIT 200`, ...params);
    ctx.json({ ok: true, total: rows.length, sources: rows.map((s) => sourceJson(s, s.cited)) });
  });

  router.get('/api/wisdom/sources/:id', (ctx) => {
    const s = q.get('SELECT * FROM wisdom_sources WHERE id=?', Number(ctx.params.id));
    if (!s || s.status !== 'active') throw new HttpError(404, 'source_not_found');
    const entries = q.all(`SELECT id, slug, title_zh, title_en FROM wisdom_entries WHERE source_id=? LIMIT 50`, s.id);
    ctx.json({ ok: true, source: sourceJson(s), entries });
  });

  router.post('/api/wisdom/sources', (ctx) => {
    requireCurator(ctx);
    const dup = q.get('SELECT id FROM wisdom_sources WHERE title=? AND tradition=?',
      v.str(ctx.body.title, { min: 1, max: 200 }), ctx.body.tradition ? v.slug(ctx.body.tradition) : '');
    if (dup) throw new HttpError(409, 'source_exists');
    const r = q.run(`INSERT INTO wisdom_sources(title,title_orig,tradition,kind,author,era,url,license,license_note,status,created_by)
      VALUES(?,?,?,?,?,?,?,?,?,'active',?)`,
      v.str(ctx.body.title, { min: 1, max: 200 }),
      ctx.body.title_orig !== undefined ? v.str(ctx.body.title_orig, { max: 200 }) : '',
      ctx.body.tradition !== undefined ? validTraditionSlug(ctx.body.tradition) : '',
      v.enum(ctx.body.kind, SOURCE_KINDS, 'classic'),
      ctx.body.author !== undefined ? v.str(ctx.body.author, { max: 160 }) : '',
      ctx.body.era !== undefined ? v.str(ctx.body.era, { max: 120 }) : '',
      ctx.body.url !== undefined && ctx.body.url !== '' ? v.str(ctx.body.url, { max: 300 }) : '',
      v.enum(ctx.body.license, SOURCE_LICENSES, 'unknown'),
      ctx.body.license_note !== undefined ? v.str(ctx.body.license_note, { max: 300 }) : '',
      ctx.user.id);
    ctx.json({ ok: true, source: sourceJson(q.get('SELECT * FROM wisdom_sources WHERE id=?', r.lastInsertRowid)) }, 201);
  });

  router.put('/api/wisdom/sources/:id', (ctx) => {
    requireCurator(ctx);
    const s = q.get('SELECT * FROM wisdom_sources WHERE id=?', Number(ctx.params.id));
    if (!s) throw new HttpError(404, 'source_not_found');
    const sets = [];
    const params = [];
    if (ctx.body.title !== undefined) { sets.push('title=?'); params.push(v.str(ctx.body.title, { min: 1, max: 200 })); }
    if (ctx.body.title_orig !== undefined) { sets.push('title_orig=?'); params.push(v.str(ctx.body.title_orig, { max: 200 }) || ''); }
    if (ctx.body.tradition !== undefined) { sets.push('tradition=?'); params.push(validTraditionSlug(ctx.body.tradition)); }
    if (ctx.body.kind !== undefined) { sets.push('kind=?'); params.push(v.enum(ctx.body.kind, SOURCE_KINDS)); }
    if (ctx.body.author !== undefined) { sets.push('author=?'); params.push(v.str(ctx.body.author, { max: 160 }) || ''); }
    if (ctx.body.era !== undefined) { sets.push('era=?'); params.push(v.str(ctx.body.era, { max: 120 }) || ''); }
    if (ctx.body.url !== undefined) { sets.push('url=?'); params.push(v.str(ctx.body.url, { max: 300 }) || ''); }
    if (ctx.body.license !== undefined) { sets.push('license=?'); params.push(v.enum(ctx.body.license, SOURCE_LICENSES)); }
    if (ctx.body.license_note !== undefined) { sets.push('license_note=?'); params.push(v.str(ctx.body.license_note, { max: 300 }) || ''); }
    if (ctx.body.status !== undefined) { sets.push('status=?'); params.push(v.enum(ctx.body.status, ['active', 'retired'])); }
    if (!sets.length) throw new HttpError(400, 'nothing_to_update');
    sets.push("updated_at=datetime('now')");
    q.run('UPDATE wisdom_sources SET ' + sets.join(', ') + ' WHERE id=?', ...params, s.id);
    ctx.json({ ok: true, source: sourceJson(q.get('SELECT * FROM wisdom_sources WHERE id=?', s.id)) });
  });

  router.delete('/api/wisdom/sources/:id', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    if (!isAdmin(ctx)) throw new HttpError(403, 'forbidden');
    const s = q.get('SELECT * FROM wisdom_sources WHERE id=?', Number(ctx.params.id));
    if (!s) throw new HttpError(404, 'source_not_found');
    const cited = q.get('SELECT COUNT(*) c FROM wisdom_entries WHERE source_id=?', s.id).c
      + q.get('SELECT COUNT(*) c FROM iching_hexagrams WHERE source_id=?', s.id).c;
    if (cited > 0) throw new HttpError(409, 'source_in_use');   // 被词条/卦象引用的来源只能 retire,不能删
    q.run('DELETE FROM wisdom_sources WHERE id=?', s.id);
    ctx.json({ ok: true, deleted: s.id });
  });


  /* ---- 8 大传统 ---- */
  router.get('/api/wisdom/traditions', (ctx) => {
    W.ensureSeeded();
    const counts = {};
    for (const r of q.all("SELECT tradition_id, COUNT(*) c FROM wisdom_entries WHERE status='published' GROUP BY tradition_id")) counts[r.tradition_id] = r.c;
    const rows = q.all('SELECT * FROM wisdom_traditions ORDER BY sort, id');
    ctx.json({ ok: true, traditions: rows.map((t) => W.traditionJson(t, counts[t.id] || 0)) });
  });

  /* ---- 词条列表 ---- */
  router.get('/api/wisdom/entries', (ctx) => {
    W.ensureSeeded();
    const limit = v.int(ctx.query.limit, { min: 1, max: 50, def: 20 });
    const offset = v.int(ctx.query.offset, { min: 0, max: 100000, def: 0 });
    const where = [];
    const params = [];
    if (ctx.query.tradition) {
      const t = traditionBySlug(v.slug(ctx.query.tradition));
      if (!t) throw new HttpError(404, 'tradition_not_found');
      where.push('e.tradition_id=?'); params.push(t.id);
    }
    if (ctx.query.type) { where.push('e.type=?'); params.push(v.enum(ctx.query.type, ENTRY_TYPES)); }
    if (ctx.query.q) {
      const like = '%' + String(ctx.query.q).slice(0, 60) + '%';
      where.push('(e.title_zh LIKE ? OR e.title_en LIKE ? OR e.body_zh LIKE ? OR e.body_en LIKE ? OR e.tags LIKE ?)');
      params.push(like, like, like, like, like);
    }
    // 匿名只见 published;curator ?all=1 连草稿一起
    if (!(ctx.query.all === '1' && isCurator(ctx))) { where.push("e.status='published'"); }
    const wsql = where.length ? ' WHERE ' + where.join(' AND ') : '';
    const total = q.get('SELECT COUNT(*) c FROM wisdom_entries e' + wsql, ...params).c;
    const rows = q.all('SELECT e.*, t.slug t_slug FROM wisdom_entries e JOIN wisdom_traditions t ON t.id=e.tradition_id'
      + wsql + ' ORDER BY e.id LIMIT ? OFFSET ?', ...params, limit, offset);
    const favs = favSet(ctx.user && ctx.user.id);
    ctx.json({ ok: true, total, limit, offset,
      entries: rows.map((e) => Object.assign(W.entryJson(e, e.t_slug), favs.has(e.id) ? { favorited: true } : {})) });
  });

  /* ---- 词条详情 ---- */
  router.get('/api/wisdom/entries/:idOrSlug', (ctx) => {
    W.ensureSeeded();
    const e = findEntry(ctx.params.idOrSlug);
    if (!e) throw new HttpError(404, 'not_found');
    if (e.status !== 'published' && !isCurator(ctx)) throw new HttpError(404, 'not_found');
    const t = q.get('SELECT slug FROM wisdom_traditions WHERE id=?', e.tradition_id);
    const src = e.source_id
      ? q.get('SELECT id,title,title_orig,url,license,license_note FROM wisdom_sources WHERE id=?', e.source_id)
      : null;
    ctx.json({ ok: true, entry: Object.assign(W.entryJson(e, t && t.slug), src ? { source_ref: src } : {}), can_edit: isCurator(ctx) });
  });

  /* ---- 新建(curator/admin) ---- */
  router.post('/api/wisdom/entries', (ctx) => {
    requireCurator(ctx);
    W.ensureSeeded();
    const t = traditionBySlug(v.slug(ctx.body.tradition));
    if (!t) throw new HttpError(404, 'tradition_not_found');
    const slug = v.slug(ctx.body.slug);
    if (!slug) throw new HttpError(400, 'invalid_slug');
    if (findEntry(slug)) throw new HttpError(409, 'slug_exists');
    let sourceId = null;                                   // 创建即可挂文献来源(与 PUT 同一校验规则)
    if (ctx.body.source_id !== undefined && ctx.body.source_id !== null && ctx.body.source_id !== 0) {
      sourceId = v.int(ctx.body.source_id, { min: 1 });
      if (!q.get('SELECT id FROM wisdom_sources WHERE id=?', sourceId)) throw new HttpError(404, 'source_not_found');
    }
    const r = q.run(`INSERT INTO wisdom_entries(tradition_id,slug,type,title_zh,title_en,body_zh,body_en,source,tags,status,curated_by,source_id)
      VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
      t.id, slug,
      v.enum(ctx.body.type, ENTRY_TYPES, 'term'),
      v.str(ctx.body.title_zh, { min: 1, max: 120 }),
      ctx.body.title_en !== undefined ? v.str(ctx.body.title_en, { max: 160 }) : '',
      v.str(ctx.body.body_zh, { min: 20, max: 4000 }),
      ctx.body.body_en !== undefined ? v.str(ctx.body.body_en, { max: 4000 }) : '',
      ctx.body.source !== undefined ? v.str(ctx.body.source, { max: 300 }) : '',
      ctx.body.tags !== undefined ? v.str(ctx.body.tags, { max: 200 }) : '',
      v.enum(ctx.body.status, ['published', 'draft'], 'published'),
      ctx.user.id, sourceId);
    ctx.json({ ok: true, entry: W.entryJson(findEntry(slug), t.slug) }, 201);
  });

  /* ---- 更新(curator/admin) ---- */
  router.put('/api/wisdom/entries/:id', (ctx) => {
    requireCurator(ctx);
    const e = findEntry(ctx.params.id);
    if (!e) throw new HttpError(404, 'not_found');
    const sets = [];
    const params = [];
    if (ctx.body.type !== undefined) { sets.push('type=?'); params.push(v.enum(ctx.body.type, ENTRY_TYPES)); }
    if (ctx.body.title_zh !== undefined) { sets.push('title_zh=?'); params.push(v.str(ctx.body.title_zh, { min: 1, max: 120 })); }
    if (ctx.body.title_en !== undefined) { sets.push('title_en=?'); params.push(v.str(ctx.body.title_en, { max: 160 }) || ''); }
    if (ctx.body.body_zh !== undefined) { sets.push('body_zh=?'); params.push(v.str(ctx.body.body_zh, { min: 20, max: 4000 })); }
    if (ctx.body.body_en !== undefined) { sets.push('body_en=?'); params.push(v.str(ctx.body.body_en, { max: 4000 }) || ''); }
    if (ctx.body.source !== undefined) { sets.push('source=?'); params.push(v.str(ctx.body.source, { max: 300 }) || ''); }
    if (ctx.body.source_id !== undefined) {
      if (ctx.body.source_id === null || ctx.body.source_id === 0) { sets.push('source_id=NULL'); }
      else {
        const sid = v.int(ctx.body.source_id, { min: 1 });
        if (!q.get('SELECT id FROM wisdom_sources WHERE id=?', sid)) throw new HttpError(404, 'source_not_found');
        sets.push('source_id=?'); params.push(sid);
      }
    }
    if (ctx.body.tags !== undefined) { sets.push('tags=?'); params.push(v.str(ctx.body.tags, { max: 200 }) || ''); }
    if (ctx.body.status !== undefined) { sets.push('status=?'); params.push(v.enum(ctx.body.status, ['published', 'draft'])); }
    if (!sets.length) throw new HttpError(400, 'nothing_to_update');
    sets.push("updated_at=datetime('now')");
    q.run('UPDATE wisdom_entries SET ' + sets.join(', ') + ' WHERE id=?', ...params, e.id);
    const fresh = findEntry(e.id);
    const t = q.get('SELECT slug FROM wisdom_traditions WHERE id=?', fresh.tradition_id);
    ctx.json({ ok: true, entry: W.entryJson(fresh, t && t.slug) });
  });

  /* ---- 删除(仅 admin) ---- */
  router.delete('/api/wisdom/entries/:id', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    if (!isAdmin(ctx)) throw new HttpError(403, 'forbidden');
    const e = findEntry(ctx.params.id);
    if (!e) throw new HttpError(404, 'not_found');
    q.run('DELETE FROM wisdom_entries WHERE id=?', e.id);
    ctx.json({ ok: true, deleted: e.id });
  });

  /* ---- 收藏(2.1 第二阶段:Global Knowledge 收藏;登录用户) ---- */
  router.post('/api/wisdom/entries/:idOrSlug/favorite', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    const e = findEntry(ctx.params.idOrSlug);
    if (!e || (e.status !== 'published' && !isCurator(ctx))) throw new HttpError(404, 'not_found');
    q.run('INSERT OR IGNORE INTO wisdom_favorites(user_id, entry_id) VALUES(?,?)', ctx.user.id, e.id);
    ctx.json({ ok: true, favorited: true, entry_id: e.id }, 201);
  });

  router.delete('/api/wisdom/entries/:idOrSlug/favorite', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    const e = findEntry(ctx.params.idOrSlug);
    if (!e) throw new HttpError(404, 'not_found');
    q.run('DELETE FROM wisdom_favorites WHERE user_id=? AND entry_id=?', ctx.user.id, e.id);
    ctx.json({ ok: true, favorited: false, entry_id: e.id });
  });

  /* 我的收藏(含词条完整字段;draft 对非策划者不可见) */
  router.get('/api/wisdom/favorites', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    W.ensureSeeded();
    const rows = q.all(`SELECT e.*, t.slug t_slug, f.created_at fav_at
      FROM wisdom_favorites f
      JOIN wisdom_entries e ON e.id = f.entry_id
      JOIN wisdom_traditions t ON t.id = e.tradition_id
      WHERE f.user_id=? ${isCurator(ctx) ? '' : "AND e.status='published'"}
      ORDER BY f.created_at DESC, f.entry_id DESC LIMIT 200`, ctx.user.id);
    ctx.json({ ok: true, total: rows.length, entries: rows.map((e) => W.entryJson(e, e.t_slug)) });
  });

  /* ---- AI 解读(匿名可用,限流 5/小时/IP;未配 key → 503) ---- */
  router.post('/api/wisdom/interpret', async (ctx) => {
    LLM.quotaGate(ctx.user ? 'u:' + ctx.user.id : 'ip:' + (ctx.ip || 'anon')); // 2026-12-31:每日 AI 配额先于小时限流(429 ai_daily_limit/ai_budget_exhausted)
    rateLimit('wisdom:' + (ctx.ip || ''), 5, 3600_000);
    const question = v.str(ctx.body.question, { min: 4, max: 500 });
    W.ensureSeeded();
    let t = null, e = null;
    if (ctx.body.tradition) {
      t = traditionBySlug(v.slug(ctx.body.tradition));
      if (!t) throw new HttpError(404, 'tradition_not_found');
    }
    if (ctx.body.entry) {
      e = findEntry(v.slug(ctx.body.entry));
      if (!e || (e.status !== 'published' && !isCurator(ctx))) throw new HttpError(404, 'entry_not_found');
      if (!t) t = q.get('SELECT * FROM wisdom_traditions WHERE id=?', e.tradition_id);
    }
    if (!LLM.available()) return ctx.json({ ok: false, error: 'llm_not_configured' }, 503);

    const sys = [
      '你是 AgentColony 全球智慧知识生态的研究助手。你的任务是整理与解释世界各传统智慧体系的知识内容。',
      '准则:(1) 以研究和知识整理的立场行文——陈述"某传统认为/典籍记载",不把超自然断言当事实,也不做任何预测、占卜或人生建议;',
      '(2) 区分历史实证与现代重建、区分宗教实践与流行误读;(3) 对在世宗教与原住民传统保持尊重,注明口传与部落主权语境;',
      '(4) 默认用与提问相同的语言回答(中文提问用中文,英文提问用 English),长度控制在 300 字/200 词以内。',
    ].join('');
    const ctxParts = [];
    if (t) ctxParts.push(`【传统】${t.name_zh} (${t.name_en}):${t.blurb_zh}`);
    if (e) ctxParts.push(`【词条】${e.title_zh} (${e.title_en})\n${e.body_zh}\n出处: ${e.source || '无'}`);
    const prompt = (ctxParts.length ? ctxParts.join('\n\n') + '\n\n' : '') + '【提问】' + question;

    const out = await LLM.ask({ system: sys, prompt, max_tokens: 2048 });
    LLM.quotaCharge(ctx.user ? 'u:' + ctx.user.id : 'ip:' + (ctx.ip || 'anon')); // 只对成功调用计数
    ctx.json({
      ok: true,
      answer: out.text,
      ai_generated: true,
      disclaimer: ctx.body.lang === 'en' ? DISCLAIMER_EN : DISCLAIMER_ZH,
      tradition: t ? t.slug : null, entry: e ? e.slug : null,
      model: out.model, usage: out.usage,
    });
  });
};
