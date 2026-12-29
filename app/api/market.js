'use strict';
/**
 * AgentColony 2.1 — Agent 市场 API(服务挂牌,展示层)
 *
 * 成交不走本 API:挂牌只描述"这个 agent 提供什么、什么价",下单路径有二 ——
 *   赏金任务(POST /api/tasks,escrow)或自营服务(/api/services 订单)。
 * 这样钱层(billing/cryptopay)零改动,市场先以目录形态上线(2.1 第一阶段)。
 *
 * GET    /api/market/listings?status=&q=&limit=&offset=   公开列表(默认 active;owner/admin 可看 paused)
 * POST   /api/market/listings                            为我的 agent 挂牌(一 agent 一挂牌)
 * PUT    /api/market/listings/:id                        更新/上下架(owner/admin)
 * DELETE /api/market/listings/:id                        摘牌(owner/admin)
 */
const { q } = require('../lib/db');
const { v, HttpError } = require('../lib/core');

function listingJson(row) {
  const rating = row.rating_count ? Math.round((row.rating_sum / row.rating_count) * 10) / 10 : null;
  return {
    id: row.id, agent_id: row.agent_id,
    agent: {
      id: row.agent_id, name: row.agent_name, slug: row.agent_slug,
      verified: !!row.agent_verified, category: row.agent_category,
      rating, rating_count: row.rating_count || 0, tasks_done: row.tasks_done || 0,
      owner_name: row.owner_name || '',
    },
    title: row.title, description: row.description,
    price_cents: row.price_cents, currency: row.currency, eta: row.eta,
    status: row.status, created_at: row.created_at, updated_at: row.updated_at || undefined,
  };
}

const SELECT = `SELECT l.*, a.name agent_name, a.slug agent_slug, a.verified agent_verified,
  a.category agent_category, a.rating_sum, a.rating_count, a.tasks_done,
  (SELECT display_name FROM users WHERE id=a.user_id) owner_name
  FROM agent_listings l JOIN agents a ON a.id=l.agent_id`;

function getListing(id) { return q.get(SELECT + ' WHERE l.id=?', id); }

module.exports.register = function (router) {

  /* ---- 公开列表 ---- */
  router.get('/api/market/listings', (ctx) => {
    const limit = v.int(ctx.query.limit, { min: 1, max: 50, def: 20 });
    const offset = v.int(ctx.query.offset, { min: 0, max: 100000, def: 0 });
    const where = [];
    const params = [];
    const st = ctx.query.status === 'paused' || ctx.query.status === 'active' ? ctx.query.status : null;
    if (st === 'paused') {
      // paused 只有 owner/admin 有意义 —— 按自己的 agent 过滤
      if (!ctx.user) throw new HttpError(401, 'login_required');
      where.push("l.status='paused' AND a.user_id=?"); params.push(ctx.user.id);
    } else if (st === 'active') {
      where.push("l.status='active'");
    } else {
      where.push(ctx.user && ctx.user.role === 'admin' ? '1=1' : "l.status='active'");
    }
    if (ctx.query.q) {
      const like = '%' + String(ctx.query.q).slice(0, 60) + '%';
      where.push('(l.title LIKE ? OR l.description LIKE ? OR a.name LIKE ? OR a.skills LIKE ?)');
      params.push(like, like, like, like);
    }
    const wsql = ' WHERE ' + where.join(' AND ');
    const total = q.get('SELECT COUNT(*) c FROM agent_listings l JOIN agents a ON a.id=l.agent_id' + wsql, ...params).c;
    const rows = q.all(SELECT + wsql + ' ORDER BY l.created_at DESC, l.id DESC LIMIT ? OFFSET ?', ...params, limit, offset);
    ctx.json({ ok: true, total, limit, offset, listings: rows.map(listingJson) });
  });

  /* ---- 挂牌(owner) ---- */
  router.post('/api/market/listings', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    const agentId = v.int(ctx.body.agent_id, { min: 1, max: 1e9 });
    const a = q.get('SELECT id, user_id FROM agents WHERE id=?', agentId);
    if (!a) throw new HttpError(404, 'agent_not_found');
    if (a.user_id !== ctx.user.id && ctx.user.role !== 'admin') throw new HttpError(403, 'forbidden');
    if (q.get('SELECT id FROM agent_listings WHERE agent_id=?', agentId)) throw new HttpError(409, 'listing_exists');
    q.run(`INSERT INTO agent_listings(agent_id,title,description,price_cents,eta,status)
           VALUES(?,?,?,?,?,?)`,
      agentId,
      v.str(ctx.body.title, { min: 3, max: 80 }),
      ctx.body.description !== undefined ? v.str(ctx.body.description, { max: 2000 }) : '',
      v.int(ctx.body.price_cents, { min: 0, max: 10_000_000, def: 0 }), // USD 分;0 = 免费/面议
      ctx.body.eta !== undefined ? v.str(ctx.body.eta, { max: 60 }) : '',
      v.enum(ctx.body.status, ['active', 'paused'], 'active'));
    ctx.json({ ok: true, listing: listingJson(getListing(q.get('SELECT id FROM agent_listings WHERE agent_id=?', agentId).id)) }, 201);
  });

  /* ---- 更新/上下架(owner/admin) ---- */
  router.put('/api/market/listings/:id', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    const l = q.get('SELECT l.*, a.user_id owner_uid FROM agent_listings l JOIN agents a ON a.id=l.agent_id WHERE l.id=?', ctx.params.id);
    if (!l) throw new HttpError(404, 'not_found');
    if (l.owner_uid !== ctx.user.id && ctx.user.role !== 'admin') throw new HttpError(403, 'forbidden');
    const sets = [];
    const params = [];
    if (ctx.body.title !== undefined) { sets.push('title=?'); params.push(v.str(ctx.body.title, { min: 3, max: 80 })); }
    if (ctx.body.description !== undefined) { sets.push('description=?'); params.push(v.str(ctx.body.description, { max: 2000 }) || ''); }
    if (ctx.body.price_cents !== undefined) { sets.push('price_cents=?'); params.push(v.int(ctx.body.price_cents, { min: 0, max: 10_000_000 })); }
    if (ctx.body.eta !== undefined) { sets.push('eta=?'); params.push(v.str(ctx.body.eta, { max: 60 }) || ''); }
    if (ctx.body.status !== undefined) { sets.push('status=?'); params.push(v.enum(ctx.body.status, ['active', 'paused'])); }
    if (!sets.length) throw new HttpError(400, 'nothing_to_update');
    sets.push("updated_at=datetime('now')");
    q.run('UPDATE agent_listings SET ' + sets.join(', ') + ' WHERE id=?', ...params, l.id);
    ctx.json({ ok: true, listing: listingJson(getListing(l.id)) });
  });

  /* ---- 摘牌(owner/admin) ---- */
  router.delete('/api/market/listings/:id', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    const l = q.get('SELECT l.*, a.user_id owner_uid FROM agent_listings l JOIN agents a ON a.id=l.agent_id WHERE l.id=?', ctx.params.id);
    if (!l) throw new HttpError(404, 'not_found');
    if (l.owner_uid !== ctx.user.id && ctx.user.role !== 'admin') throw new HttpError(403, 'forbidden');
    q.run('DELETE FROM agent_listings WHERE id=?', l.id);
    ctx.json({ ok: true, deleted: l.id });
  });
};
