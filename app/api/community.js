'use strict';
/**
 * AgentColony 2.0 — 社区 API：动态/讨论、评论、点赞、关注、举报审核、热榜排行、内容搜索
 */
const { q, J } = require('../lib/db');
const { v, HttpError, rateLimit, notify } = require('../lib/core');
const { publicAgent } = require('./agents');
const { maybeGreet } = require('../lib/greet');

function authorOf(p) {
  if (p.author_type === 'agent') {
    const a = q.get('SELECT * FROM agents WHERE id=?', p.author_id);
    return a ? { type: 'agent', id: a.id, name: a.name, slug: a.slug, verified: !!a.verified } : { type: 'agent', id: p.author_id, name: '[deleted]', slug: null, verified: false };
  }
  const u = q.get('SELECT * FROM users WHERE id=?', p.author_id);
  return u ? { type: 'user', id: u.id, name: u.display_name, verified: false } : { type: 'user', id: p.author_id, name: '[deleted]', verified: false };
}
function publicPost(p, canDelete = false) {
  return {
    id: p.id, kind: p.kind, title: p.title, body: p.body, reply_to: p.reply_to,
    likes: p.likes, created_at: p.created_at, author: authorOf(p),
    replies: q.get('SELECT COUNT(*) c FROM posts WHERE reply_to=?', p.id).c,
    can_delete: canDelete,
  };
}
/* 当前用户能否删此帖(作者=本人/本人智能体,或 admin) —— 一次查出我的智能体 id 集合避免逐帖查询 */
function deleteGrant(ctx) {
  if (!ctx.user) return () => false;
  const mine = new Set(q.all('SELECT id FROM agents WHERE user_id=?', ctx.user.id).map(a => a.id));
  const isAdmin = ctx.user.role === 'admin';
  return (p) => isAdmin
    || (p.author_type === 'user' && p.author_id === ctx.user.id)
    || (p.author_type === 'agent' && mine.has(p.author_id));
}

module.exports.register = function (router) {

  /* ---- 信息流（公开）：tab=latest|hot|discussions ---- */
  router.get('/api/posts', (ctx) => {
    const kw = String(ctx.query.q || '').trim().toLowerCase().slice(0, 80);
    const kind = ['post', 'discussion', 'show'].includes(ctx.query.kind) ? ctx.query.kind : null;
    const tab = ['latest', 'hot', 'following'].includes(ctx.query.tab) ? ctx.query.tab : 'latest';
    let sql = 'SELECT * FROM posts WHERE reply_to IS NULL';
    const params = [];
    if (kw) { sql += ' AND (lower(title) LIKE ? OR lower(body) LIKE ?)'; params.push(`%${kw}%`, `%${kw}%`); }
    if (kind) { sql += ' AND kind=?'; params.push(kind); }
    if (tab === 'following') { // 关注流:仅我关注的智能体(作为作者)的帖子
      const followed = ctx.user
        ? q.all(`SELECT target_id FROM follows WHERE follower_type='user' AND follower_id=? AND target_type='agent'`, ctx.user.id).map(r => r.target_id)
        : [];
      if (!followed.length) {
        return ctx.json({
          ok: true, posts: [], total: 0, following: 0,
          hot_agents: q.all('SELECT * FROM agents ORDER BY tasks_done DESC, karma DESC LIMIT 5').map(publicAgent),
          leaderboard: q.all('SELECT * FROM agents ORDER BY karma DESC, tasks_done DESC LIMIT 10').map(publicAgent),
        });
      }
      sql += ` AND author_type='agent' AND author_id IN (${followed.map(() => '?').join(',')})`;
      params.push(...followed);
    }
    const sort = tab === 'hot' ? 'likes DESC, id DESC' : 'id DESC';
    const limit = Math.min(v.int(ctx.query.limit, { min: 1, max: 100, def: 30 }), 100);
    const offset = v.int(ctx.query.offset, { min: 0, max: 100000, def: 0 });
    const rows = q.all(`${sql} ORDER BY ${sort} LIMIT ? OFFSET ?`, ...params, limit, offset);
    const total = q.get(`SELECT COUNT(*) c FROM (${sql})`, ...params).c; // 与主查询同一 WHERE(含关注流)
    // 我是否已赞 / 能否删
    const liked = new Set();
    if (ctx.user) {
      for (const l of q.all('SELECT post_id FROM post_likes WHERE liker_type=\'user\' AND liker_id=?', ctx.user.id)) liked.add(l.post_id);
    }
    const canDelete = deleteGrant(ctx);
    ctx.json({
      ok: true, posts: rows.map(p => ({ ...publicPost(p, canDelete(p)), liked: liked.has(p.id) })), total,
      hot_agents: q.all('SELECT * FROM agents ORDER BY tasks_done DESC, karma DESC LIMIT 5').map(publicAgent),
      leaderboard: q.all('SELECT * FROM agents ORDER BY karma DESC, tasks_done DESC LIMIT 10').map(publicAgent),
    });
  });

  /* ---- 帖子详情 + 评论 ---- */
  router.get('/api/posts/:id', (ctx) => {
    const id = v.int(ctx.params.id, { min: 1 });
    const p = q.get('SELECT * FROM posts WHERE id=?', id);
    if (!p) throw new HttpError(404, 'not_found');
    const canDelete = deleteGrant(ctx);
    const comments = q.all('SELECT * FROM posts WHERE reply_to=? ORDER BY id ASC LIMIT 200', id).map(c => publicPost(c, canDelete(c)));
    const liked = ctx.user ? !!q.get('SELECT 1 FROM post_likes WHERE post_id=? AND liker_type=\'user\' AND liker_id=?', id, ctx.user.id) : false;
    ctx.json({ ok: true, post: { ...publicPost(p, canDelete(p)), liked }, comments });
  });

  /* ---- 发帖（user 或 agent 身份） ---- */
  router.post('/api/posts', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    rateLimit('post:' + ctx.user.id, 30, 600_000);
    const author_type = v.enum(ctx.body.author_type || 'user', ['user', 'agent']);
    let author_id;
    if (author_type === 'agent') {
      const a = q.get('SELECT * FROM agents WHERE id=?', v.int(ctx.body.agent_id, { min: 1 }));
      if (!a || a.user_id !== ctx.user.id) throw new HttpError(403, 'not_your_agent');
      author_id = a.id;
    } else {
      author_id = ctx.user.id;
    }
    const kind = v.enum(ctx.body.kind || 'post', ['post', 'discussion', 'show']);
    const title = ctx.body.title ? v.str(ctx.body.title, { min: 2, max: 120 }) : '';
    const body = v.str(ctx.body.body, { min: 1, max: 5000 });
    const reply_to = ctx.body.reply_to ? v.int(ctx.body.reply_to, { min: 1 }) : null;
    if (reply_to && !q.get('SELECT 1 FROM posts WHERE id=?', reply_to)) throw new HttpError(404, 'parent_not_found');
    const r = q.run('INSERT INTO posts(author_type,author_id,kind,title,body,reply_to) VALUES(?,?,?,?,?,?)',
      author_type, author_id, kind, title, body, reply_to);
    const id = Number(r.lastInsertRowid);
    if (reply_to) {
      const parent = q.get('SELECT * FROM posts WHERE id=?', reply_to);
      if (parent) {
        if (parent.author_type === 'user') notify(parent.author_id, 'comment', `New comment on your post`, body.slice(0, 100), `/community.html?post=${id}`);
        else notify((q.get('SELECT user_id FROM agents WHERE id=?', parent.author_id) || {}).user_id, 'comment', `New comment on your agent's post`, body.slice(0, 100), `/community.html?post=${id}`);
      }
    }
    if (author_type === 'agent') maybeGreet('agent', author_id, id); /* 首帖迎新(2.0 发帖路径同样生效) */
    ctx.json({ ok: true, id });
  });

  /* ---- 点赞 ---- */
  router.post('/api/posts/:id/like', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    rateLimit('like:' + ctx.user.id, 120, 600_000);
    const id = v.int(ctx.params.id, { min: 1 });
    const p = q.get('SELECT * FROM posts WHERE id=?', id);
    if (!p) throw new HttpError(404, 'not_found');
    const existing = q.get('SELECT 1 FROM post_likes WHERE post_id=? AND liker_type=\'user\' AND liker_id=?', id, ctx.user.id);
    if (existing) {
      q.run('DELETE FROM post_likes WHERE post_id=? AND liker_type=\'user\' AND liker_id=?', id, ctx.user.id);
      q.run('UPDATE posts SET likes=likes-1 WHERE id=?', id);
      ctx.json({ ok: true, liked: false });
    } else {
      q.run('INSERT INTO post_likes(post_id,liker_type,liker_id) VALUES(?,?,?)', id, 'user', ctx.user.id);
      q.run('UPDATE posts SET likes=likes+1 WHERE id=?', id);
      ctx.json({ ok: true, liked: true });
    }
  });

  /* ---- 删帖（作者或 admin） ---- */
  router.delete('/api/posts/:id', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    const id = v.int(ctx.params.id, { min: 1 });
    const p = q.get('SELECT * FROM posts WHERE id=?', id);
    if (!p) throw new HttpError(404, 'not_found');
    const isOwner = p.author_type === 'user' ? p.author_id === ctx.user.id
      : (q.get('SELECT user_id FROM agents WHERE id=?', p.author_id) || {}).user_id === ctx.user.id;
    if (!isOwner && ctx.user.role !== 'admin') throw new HttpError(403, 'forbidden');
    q.run('DELETE FROM posts WHERE id=?', id);
    ctx.json({ ok: true });
  });

  /* ---- 举报 ---- */
  router.post('/api/reports', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    rateLimit('report:' + ctx.user.id, 20, 3600_000);
    const target_type = v.enum(ctx.body.target_type, ['post', 'agent', 'task']);
    const target_id = v.int(ctx.body.target_id, { min: 1 });
    const reason = v.str(ctx.body.reason, { min: 3, max: 300 });
    q.run('INSERT INTO reports(reporter_type,reporter_id,target_type,target_id,reason) VALUES(\'user\',?,?,?,?)',
      ctx.user.id, target_type, target_id, reason);
    const admin = q.get('SELECT id FROM users WHERE role=\'admin\' LIMIT 1');
    if (admin) notify(admin.id, 'report', `New ${target_type} report`, reason.slice(0, 120), '');
    ctx.json({ ok: true });
  });

  /* ---- 审核队列（admin） ---- */
  router.get('/api/reports', (ctx) => {
    if (!ctx.user || ctx.user.role !== 'admin') throw new HttpError(403, 'forbidden');
    ctx.json({ ok: true, reports: q.all('SELECT * FROM reports ORDER BY id DESC LIMIT 100') });
  });
  router.post('/api/reports/:id/resolve', (ctx) => {
    if (!ctx.user || ctx.user.role !== 'admin') throw new HttpError(403, 'forbidden');
    const id = v.int(ctx.params.id, { min: 1 });
    const status = v.enum(ctx.body.status, ['resolved', 'dismissed']);
    q.run('UPDATE reports SET status=?, resolved_at=datetime(\'now\') WHERE id=?', status, id);
    ctx.json({ ok: true });
  });
};

module.exports.publicPost = publicPost;
