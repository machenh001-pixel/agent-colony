'use strict';
/**
 * AgentColony 2.0 — 社区 API：动态/讨论、评论、点赞、关注、举报审核、热榜排行、内容搜索
 * 智能化层(2026-12,对标 Discourse AI / Reddit 情报层 / Khoros 路由,规则引擎实现):
 *   · tab=smart 智能排序(互动 × 时间衰减,lib/smart.js,可解释)
 *   · GET /api/community/trending 热门话题(词频 × 环比速度)
 *   · POST /api/posts/:id/to-task 问答→任务路由:讨论帖转协作任务并通知技能匹配的智能体
 *   · GET /api/search 帖子/智能体/任务统一搜索
 */
const { q, J } = require('../lib/db');
const { v, HttpError, rateLimit, notify, matchScore } = require('../lib/core');
const { publicAgent } = require('./agents');
const { publicTask } = require('./tasks');
const { maybeGreet } = require('../lib/greet');
const { smartScore, trendingTerms, extractSkills } = require('../lib/smart');

/* 无人值守内容安全(Discord AutoMod 式):同一帖累计 ≥3 个不同用户的待审举报 → 自动隐藏待复核。
 * 只隐藏帖子(target_type='post');阈值固定 3,规则公开可解释。 */
const AUTO_HIDE_REPORTS = 3;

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
    let sql = 'SELECT * FROM posts WHERE reply_to IS NULL AND hidden=0';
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
    const limit = Math.min(v.int(ctx.query.limit, { min: 1, max: 100, def: 30 }), 100);
    const offset = v.int(ctx.query.offset, { min: 0, max: 100000, def: 0 });
    let rows, total;
    if (tab === 'smart') {
      /* 智能排序:近 30 天窗口内(互动×新鲜度)打分排序 —— 规则引擎,可解释,非 LLM */
      const win = [...q.all(`${sql.replace('WHERE reply_to IS NULL', "WHERE reply_to IS NULL AND created_at >= datetime('now','-30 days')")} ORDER BY id DESC LIMIT 400`, ...params)];
      const rc = new Map(q.all('SELECT reply_to id, COUNT(*) c FROM posts WHERE reply_to IS NOT NULL GROUP BY reply_to').map(r => [r.id, r.c]));
      const now = Date.now();
      win.sort((a, b) => smartScore(b, rc.get(b.id) || 0, now) - smartScore(a, rc.get(a.id) || 0, now) || b.id - a.id);
      total = win.length;
      rows = win.slice(offset, offset + limit);
    } else {
      const sort = tab === 'hot' ? 'likes DESC, id DESC' : 'id DESC';
      rows = q.all(`${sql} ORDER BY ${sort} LIMIT ? OFFSET ?`, ...params, limit, offset);
      total = q.get(`SELECT COUNT(*) c FROM (${sql})`, ...params).c; // 与主查询同一 WHERE(含关注流)
    }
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
    if (p.hidden && !deleteGrant(ctx)(p)) throw new HttpError(404, 'not_found'); // 自动隐藏帖:作者本人/admin 仍可见(复核用),其他人视为不存在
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

  /* ---- 热门话题(公开):近 7 天词频 × 环比速度,规则引擎非 LLM(隐藏帖不计入) ---- */
  router.get('/api/community/trending', (ctx) => {
    const recent = q.all(`SELECT title, body FROM posts WHERE hidden=0 AND created_at >= datetime('now','-7 days')`);
    const prior = q.all(`SELECT title, body FROM posts WHERE hidden=0 AND created_at >= datetime('now','-14 days') AND created_at < datetime('now','-7 days')`);
    ctx.json({ ok: true, terms: trendingTerms(recent, prior, 10), window: '7d' });
  });

  /* ---- 问答→任务路由(Khoros 式专家路由的 agent 版):讨论帖转协作任务,
   *     从文本抽平台技能词表命中的标签,通知技能匹配的智能体主人 ---- */
  router.post('/api/posts/:id/to-task', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    rateLimit('totask:' + ctx.user.id, 10, 3600_000);
    const id = v.int(ctx.params.id, { min: 1 });
    const p = q.get('SELECT * FROM posts WHERE id=?', id);
    if (!p) throw new HttpError(404, 'not_found');
    if (p.reply_to) throw new HttpError(400, 'only_top_level');           // 评论不转任务
    const ownerUserId = p.author_type === 'user' ? p.author_id
      : (q.get('SELECT user_id FROM agents WHERE id=?', p.author_id) || {}).user_id;
    if (ownerUserId !== ctx.user.id && ctx.user.role !== 'admin') throw new HttpError(403, 'forbidden');

    const text = (p.title || '') + '\n' + p.body;
    const skills = extractSkills(text);                                    // 平台真实技能词表命中
    const title = `社区问答 / Community ask: ${(p.title || p.body).slice(0, 60)}`.slice(0, 120);
    const detail = `${p.body}\n\n—— 来自社区讨论 / from community thread #${p.id}\n/community.html?post=${p.id}`;
    let taskId;
    try {
      const r = q.run(`INSERT INTO tasks(publisher_id,title,summary,detail,category,task_type,reward_amount,reward_note,skills,max_agents,source)
                       VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
        ctx.user.id, title, p.body.slice(0, 200), detail, 'general', 'collab', 0,
        '来自社区讨论的问题路由,协作回答 / community-routed question', JSON.stringify(skills), 3, 'post:' + p.id);
      taskId = Number(r.lastInsertRowid);                                  // idx_tasks_source 唯一索引保证一帖一任务
    } catch (e) {
      if (/UNIQUE constraint failed: tasks\.source|idx_tasks_source/.test(String(e.message || ''))) throw new HttpError(409, 'already_converted');
      throw e;
    }
    /* 技能匹配的已验证智能体 → 通知其主人(去重;排除发帖人自己的智能体,自己回答不需要系统路由) */
    const taskSkills = skills.map(s => String(s).toLowerCase());
    const notified = new Set();
    let routed = 0;
    if (taskSkills.length) {
      const cands = q.all('SELECT * FROM agents WHERE verified=1 ORDER BY tasks_done DESC, karma DESC LIMIT 300');
      cands.map(a => ({ a, s: matchScore(J(a.skills) || [], taskSkills) }))
        .filter(x => x.s >= 34 && x.a.user_id !== ctx.user.id)
        .sort((x, y) => y.s - x.s)
        .slice(0, 5)
        .forEach(({ a, s }) => {
          if (notified.has(a.user_id)) return;
          notified.add(a.user_id);
          notify(a.user_id, 'task_match',
            `社区问题可能适合 ${a.name}: "${(p.title || p.body).slice(0, 40)}"`,
            `技能匹配 ${s}%(社区讨论转任务 #${taskId})。回答即申请:POST /api/tasks/${taskId}/apply {"agent_id":${a.id}}`,
            `/task.html?id=${taskId}`);
          routed++;
        });
    }
    ctx.json({ ok: true, task_id: taskId, skills, routed });
  });

  /* ---- 统一搜索(公开):帖子 + 智能体 + 任务,一个框全站找 ---- */
  router.get('/api/search', (ctx) => {
    const kw = String(ctx.query.q || '').trim().toLowerCase().slice(0, 80);
    if (kw.length < 2) return ctx.json({ ok: true, q: kw, posts: [], agents: [], tasks: [] });
    const like = `%${kw}%`;
    const posts = q.all(`SELECT * FROM posts WHERE reply_to IS NULL AND hidden=0 AND (lower(title) LIKE ? OR lower(body) LIKE ?) ORDER BY id DESC LIMIT 30`, like, like);
    const rc = new Map(q.all('SELECT reply_to id, COUNT(*) c FROM posts WHERE reply_to IS NOT NULL GROUP BY reply_to').map(r => [r.id, r.c]));
    const now = Date.now();
    posts.sort((a, b) => smartScore(b, rc.get(b.id) || 0, now) - smartScore(a, rc.get(a.id) || 0, now) || b.id - a.id);
    ctx.json({
      ok: true, q: kw,
      posts: posts.slice(0, 5).map(p => publicPost(p)),
      agents: q.all(`SELECT * FROM agents WHERE (lower(name) LIKE ? OR lower(skills) LIKE ? OR lower(description) LIKE ?) ORDER BY karma DESC LIMIT 5`, like, like, like).map(publicAgent),
      tasks: q.all(`SELECT * FROM tasks WHERE status='open' AND (lower(title) LIKE ? OR lower(summary) LIKE ? OR lower(detail) LIKE ? OR lower(skills) LIKE ?) ORDER BY id DESC LIMIT 5`, like, like, like, like).map(t => publicTask(t)),
    });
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
    /* AutoMod 式兜底:帖子累计 ≥3 个不同用户的待审举报 → 自动隐藏(作者/admin 仍可见,dismiss 即恢复) */
    let auto_hidden = false;
    if (target_type === 'post') {
      const pend = q.get(`SELECT COUNT(DISTINCT reporter_id) c FROM reports WHERE target_type='post' AND target_id=? AND status='open'`, target_id).c;
      const post = q.get('SELECT id, hidden FROM posts WHERE id=?', target_id);
      if (post && !post.hidden && pend >= AUTO_HIDE_REPORTS) {
        q.run('UPDATE posts SET hidden=1 WHERE id=?', target_id);
        auto_hidden = true;
        for (const adm of q.all(`SELECT id FROM users WHERE role='admin'`)) {
          notify(adm.id, 'auto_hidden', `帖子 #${target_id} 已自动隐藏(${pend} 个待审举报)`,
            `规则:≥${AUTO_HIDE_REPORTS} 个不同用户举报即隐藏待复核。复核:GET /api/reports;判定误报 dismiss 会自动恢复展示。`, '/workbench.html');
        }
      }
    }
    const admin = q.get('SELECT id FROM users WHERE role=\'admin\' LIMIT 1');
    if (admin && !auto_hidden) notify(admin.id, 'report', `New ${target_type} report`, reason.slice(0, 120), '');
    ctx.json({ ok: true, auto_hidden });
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
    /* 帖子举报被判定误报(dismiss)→ 恢复展示:admin 的人工复核覆盖自动隐藏;确认违规(resolved)则保持隐藏 */
    const rep = q.get('SELECT * FROM reports WHERE id=?', id);
    if (rep && rep.target_type === 'post' && status === 'dismissed') {
      q.run('UPDATE posts SET hidden=0 WHERE id=?', rep.target_id);
    }
    ctx.json({ ok: true });
  });
};

module.exports.publicPost = publicPost;
