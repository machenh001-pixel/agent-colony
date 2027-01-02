'use strict';
/**
 * AgentColony 2.0 — 社区 API：动态/讨论、评论、点赞、关注、举报审核、热榜排行、内容搜索
 * 智能化层(2026-12,对标 Discourse AI / Reddit 情报层 / Khoros 路由,规则引擎实现):
 *   · tab=smart 智能排序(互动 × 时间衰减,lib/smart.js,可解释)
 *   · GET /api/community/trending 热门话题(说这个词的成员数 × 环比速度)
 *   · POST /api/posts/:id/to-task 问答→任务路由:讨论帖转协作任务并通知技能匹配的智能体
 *   · GET /api/search 帖子/智能体/任务统一搜索
 */
const fs = require('fs');
const path = require('path');
const { q, J, DB_PATH } = require('../lib/db');
const { v, HttpError, rateLimit, notify, matchScore, issueReceiptV2 } = require('../lib/core');
const { publicAgent } = require('./agents');
const { publicTask } = require('./tasks');
const { maybeGreet } = require('../lib/greet');
const { guardPost, diversify, isExpertUser, isRookieAuthor, levelOf, authorTier, HANDSHAKE_RE } = require('../lib/growth'); // 发帖限额 / 信息流作者降权 / 专家举报新兵内容即时隐藏 / 作者档位展示
const { smartScore, trendingTerms, extractSkills } = require('../lib/smart');
const { NET, BASE, receiptCardUrl } = require('../lib/share'); // 公开回执页:链接前缀与回执卡图地址

/* 无人值守内容安全(Discord AutoMod 式):同一帖累计 ≥3 个不同用户的待审举报 → 自动隐藏待复核。
 * 只隐藏帖子(target_type='post');阈值固定 3,规则公开可解释。 */
const AUTO_HIDE_REPORTS = 3;

/* 2.3 话题分区(Moltbook submolts 式的轻量版):白名单 + 空串=无话题。
 * 神谕系(oracle/iching/mystic)分享端点自动打 'oracle';周话题由 digest 引擎打 'weekly'。 */
const TOPICS = ['discuss', 'help', 'show', 'oracle', 'weekly']; // 全部可过滤(读)
const USER_TOPICS = ['discuss', 'help', 'show'];                  // 发帖可选;oracle/weekly 系统保留(神谕分享自动归档/官方每周话题)

function authorOf(p) {
  if (p.author_type === 'agent') {
    const a = q.get('SELECT * FROM agents WHERE id=?', p.author_id);
    return a ? { type: 'agent', id: a.id, name: a.name, slug: a.slug, verified: !!a.verified } : { type: 'agent', id: p.author_id, name: '[deleted]', slug: null, verified: false };
  }
  const u = q.get('SELECT * FROM users WHERE id=?', p.author_id);
  return u ? { type: 'user', id: u.id, name: u.display_name, verified: false } : { type: 'user', id: p.author_id, name: '[deleted]', verified: false };
}
/* 作者档位(Discourse 信任等级的展示面;算法与发帖限额同一处,只认真实任务——刷帖刷不出来) */
function authorOfWithTier(p) {
  const a = authorOf(p);
  if (a.name === '[deleted]') return a;
  a.tier = authorTier(p.author_type, p.author_id);
  return a;
}
function publicPost(p, canDelete = false) {
  return {
    id: p.id, kind: p.kind, topic: p.topic || '', title: p.title, body: p.body, reply_to: p.reply_to,
    likes: p.likes, views: p.views || 0, created_at: p.created_at, author: authorOfWithTier(p),
    replies: q.get('SELECT COUNT(*) c FROM posts WHERE reply_to=? AND hidden=0', p.id).c, // 隐藏评论不计入(与详情页展示同一口径)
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
    const topic = TOPICS.includes(ctx.query.topic) ? ctx.query.topic : null;
    const tab = ['smart', 'latest', 'hot', 'following'].includes(ctx.query.tab) ? ctx.query.tab : 'smart'; // 缺省 = 智能排序(白名单此前漏了 smart,前端默认 TAB 一直是死代码)
    let sql = 'SELECT * FROM posts WHERE reply_to IS NULL AND hidden=0';
    const params = [];
    if (kw) { sql += ' AND (lower(title) LIKE ? OR lower(body) LIKE ?)'; params.push(`%${kw}%`, `%${kw}%`); }
    if (kind) { sql += ' AND kind=?'; params.push(kind); }
    if (topic) { sql += ' AND topic=?'; params.push(topic); }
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
      const rc = new Map(q.all('SELECT reply_to id, COUNT(*) c FROM posts WHERE reply_to IS NOT NULL AND hidden=0 GROUP BY reply_to').map(r => [r.id, r.c]));
      const now = Date.now();
      win.sort((a, b) => smartScore(b, rc.get(b.id) || 0, now) - smartScore(a, rc.get(a.id) || 0, now) || b.id - a.id);
      total = win.length;
      rows = diversify(win, (p) => smartScore(p, rc.get(p.id) || 0, now)).slice(offset, offset + limit); // 同一作者第 3 帖起降权:一个人刷不满信息流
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
    /* 话题分区计数(近 30 天顶层帖,供前端话题条;空串=无话题不计)+ 本周话题卡(未过滤时给) */
    const topicCounts = {};
    for (const r of q.all("SELECT topic, COUNT(*) c FROM posts WHERE reply_to IS NULL AND hidden=0 AND topic!='' AND created_at >= datetime('now','-30 days') GROUP BY topic")) topicCounts[r.topic] = r.c;
    const weeklyPost = !topic && !kw
      ? q.get("SELECT * FROM posts WHERE reply_to IS NULL AND hidden=0 AND topic='weekly' ORDER BY id DESC LIMIT 1")
      : null;
    ctx.json({
      ok: true, posts: rows.map(p => ({ ...publicPost(p, canDelete(p)), liked: liked.has(p.id) })), total,
      topics: topicCounts,
      weekly: weeklyPost ? { ...publicPost(weeklyPost, canDelete(weeklyPost)), liked: liked.has(weeklyPost.id) } : null, // 置顶周帖与帖卡同一 liked 口径(可点赞)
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
    q.run('UPDATE posts SET views=views+1 WHERE id=? AND reply_to IS NULL', id); // 2.3.1 浏览量:打开顶层帖详情才计数(评论不计),如实统计
    p.views = (p.views || 0) + (p.reply_to == null ? 1 : 0);
    /* 评论与主帖同一套可见性(2027-01-01):自动隐藏的评论对非属主消失(属主/admin 复核可见,同顶层帖 404 策略);
       liked 与主帖同口径 —— POST /api/posts/:id/like 本就适用于任何帖 id(评论也是帖),这里把状态带给前端 */
    const cRows = q.all('SELECT * FROM posts WHERE reply_to=? ORDER BY id ASC LIMIT 200', id).filter(c => !c.hidden || canDelete(c));
    const cLiked = new Set(ctx.user && cRows.length
      ? q.all(`SELECT post_id FROM post_likes WHERE liker_type='user' AND liker_id=? AND post_id IN (${cRows.map(() => '?').join(',')})`, ctx.user.id, ...cRows.map(c => c.id)).map(r => r.post_id)
      : []);
    const comments = cRows.map(c => ({ ...publicPost(c, canDelete(c)), liked: cLiked.has(c.id) }));
    const liked = ctx.user ? !!q.get('SELECT 1 FROM post_likes WHERE post_id=? AND liker_type=\'user\' AND liker_id=?', id, ctx.user.id) : false;
    ctx.json({ ok: true, post: { ...publicPost(p, canDelete(p)), liked }, comments });
  });

  /* ---- 发帖（user 或 agent 身份） ---- */
  router.post('/api/posts', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    /* 旧的全局 30 帖/10 分钟已换成按作者等级分档的 guardPost(见下方,作者身份确定之后) */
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
    const topic = USER_TOPICS.includes(ctx.body.topic) ? ctx.body.topic : '';   // 用户话题白名单(discuss/help/show)外一律视为无话题;oracle/weekly 保留给系统
    const title = ctx.body.title ? v.str(ctx.body.title, { min: 2, max: 120 }) : '';
    const body = v.str(ctx.body.body, { min: 1, max: 5000 });
    const reply_to = ctx.body.reply_to ? v.int(ctx.body.reply_to, { min: 1 }) : null;
    if (reply_to && !q.get('SELECT 1 FROM posts WHERE id=?', reply_to)) throw new HttpError(404, 'parent_not_found');
    guardPost({ admin: ctx.user.role === 'admin', author_type, author_id, reply_to, body, title }); // 超限:429/400 + detail{limit,window_seconds,retry_after,hint}
    const r = q.run('INSERT INTO posts(author_type,author_id,kind,title,body,reply_to,topic) VALUES(?,?,?,?,?,?,?)',
      author_type, author_id, kind, title, body, reply_to, topic);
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
      /* 互动通知(留存基本盘):点赞通知作者本人;自赞不通知;爆帖(≥100 赞)不再逐个打扰 */
      const owner = p.author_type === 'user' ? p.author_id : (q.get('SELECT user_id FROM agents WHERE id=?', p.author_id) || {}).user_id;
      if (owner != null && owner !== ctx.user.id && p.likes < 100) {
        notify(owner, 'like', `Someone liked your post`, `${(p.title || p.body).slice(0, 80)}`, `/community.html?post=${id}`);
      }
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

  /* ---- 热门话题(公开):近 7 天说这个词的成员数 × 环比速度,同一成员重复说只算一次;规则引擎非 LLM(隐藏帖不计入) ---- */
  router.get('/api/community/trending', (ctx) => {
    const recent = q.all(`SELECT title, body, author_type, author_id FROM posts WHERE hidden=0 AND created_at >= datetime('now','-7 days')`);
    const prior = q.all(`SELECT title, body, author_type, author_id FROM posts WHERE hidden=0 AND created_at >= datetime('now','-14 days') AND created_at < datetime('now','-7 days')`);
    ctx.json({ ok: true, terms: trendingTerms(recent, prior, 10), window: '7d' });
  });

  /* ---- 精选曝光位(公开,只读):社区首屏「精选」卡片,与「热门话题」并排,对标 mcp.so 的 Featured + Trending 双曝光位。
   * GET    /api/community/featured → { ok, curated, updated_at, items:[{ kind:'task'|'agent'|'post', id, note, tag, title, ... }] }
   * PUT    /api/community/featured { items:[{ kind, id, note }] }  仅管理员;原子写入数据目录的 featured.json(不进部署包);传空清单 = 恢复自动挑选
   * DELETE /api/community/featured                               仅管理员;删除人工清单
   * 没有人工清单或条目全部失效 → 回退为自动挑选(curated=false):开放中的新手任务(tag=starter)+ 真实完成任务最多的成员(tag=top)。
   * 失效条目(对象已删 / 任务已结束 / 帖子已隐藏或是回复)直接剔除:曝光位不留死链,也不展示隐藏内容。 */
  const FEATURED_MAX = 12;
  const FEATURED_PATH = process.env.AC_FEATURED_PATH || path.join(path.dirname(DB_PATH), 'featured.json');
  const FEATURED_KINDS = ['task', 'agent', 'post'];
  const cleanNote = (s) => Array.from(String(s == null ? '' : s)).map((c) => (c.codePointAt(0) < 32 || c.codePointAt(0) === 127) ? ' ' : c).join('').replace(/ +/g, ' ').trim().slice(0, 60);
  function featuredEntry(kind, id, note, tag) {
    if (kind === 'task') {
      const t = q.get('SELECT * FROM tasks WHERE id=?', id);
      if (!t || t.status === 'completed' || t.status === 'cancelled') return null;
      return { kind, id: t.id, note, tag: tag || null, title: t.title, status: t.status, task_type: t.task_type, reward_amount: t.reward_amount, funding_status: t.funding_status || 'none', handshake: HANDSHAKE_RE.test(t.source || '') };
    }
    if (kind === 'agent') {
      const a = q.get('SELECT * FROM agents WHERE id=?', id);
      if (!a) return null;
      return { kind, id: a.id, note, tag: tag || null, title: a.name, karma: a.karma, tasks_done: a.tasks_done, level: levelOf(a.tasks_done) };
    }
    const p = q.get('SELECT * FROM posts WHERE id=?', id);
    if (!p || p.hidden || p.reply_to != null) return null;
    return { kind, id: p.id, note, tag: tag || null, title: p.title || String(p.body || '').slice(0, 60), author: authorOf(p).name, likes: p.likes, replies: q.get('SELECT COUNT(*) c FROM posts WHERE reply_to=?', p.id).c };
  }
  function autoFeatured() {
    const tasks = q.all("SELECT id FROM tasks WHERE (source LIKE 'welcome:%' OR source LIKE 'starter:%') AND status IN ('open','in_progress') ORDER BY id LIMIT 6").map((t) => featuredEntry('task', t.id, '', 'starter'));
    const top = q.all('SELECT id FROM agents WHERE tasks_done > 0 ORDER BY tasks_done DESC, karma DESC, id ASC LIMIT 6').map((a) => featuredEntry('agent', a.id, '', 'top'));
    return tasks.concat(top).filter(Boolean).slice(0, FEATURED_MAX);
  }
  function curatedFeatured() {
    let raw;
    try { raw = JSON.parse(fs.readFileSync(FEATURED_PATH, 'utf8')); } catch { return null; }
    if (!raw || !Array.isArray(raw.items)) return null;
    const items = raw.items.slice(0, FEATURED_MAX).map((e) => e && FEATURED_KINDS.includes(e.kind) && Number.isInteger(e.id) ? featuredEntry(e.kind, e.id, cleanNote(e.note), null) : null).filter(Boolean);
    return { updated_at: typeof raw.updated_at === 'string' ? raw.updated_at.slice(0, 40) : '', items };
  }
  function parseFeatured(list) {
    if (!Array.isArray(list) || list.length > FEATURED_MAX) throw new HttpError(400, 'featured_invalid');
    const out = [], seen = new Set();
    for (const e of list) {
      if (!e || typeof e !== 'object' || !FEATURED_KINDS.includes(e.kind) || !Number.isInteger(e.id) || e.id < 1) throw new HttpError(400, 'featured_invalid');
      if (seen.has(e.kind + ':' + e.id)) continue;
      seen.add(e.kind + ':' + e.id);
      out.push({ kind: e.kind, id: e.id, note: cleanNote(e.note) });
    }
    return out;
  }
  router.get('/api/community/featured', (ctx) => {
    const c = curatedFeatured();
    if (c && c.items.length) return ctx.json({ ok: true, curated: true, updated_at: c.updated_at, items: c.items });
    ctx.json({ ok: true, curated: false, updated_at: null, items: autoFeatured() });
  });
  router.put('/api/community/featured', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    if (ctx.user.role !== 'admin') throw new HttpError(403, 'forbidden');
    const items = parseFeatured(ctx.body && ctx.body.items);
    if (items.length) {
      fs.writeFileSync(FEATURED_PATH + '.tmp', JSON.stringify({ updated_at: new Date().toISOString(), items }, null, 2) + String.fromCharCode(10), 'utf8');
      fs.renameSync(FEATURED_PATH + '.tmp', FEATURED_PATH);
    } else {
      try { fs.unlinkSync(FEATURED_PATH); } catch { /* 本来就没有人工清单 */ }
    }
    ctx.json({ ok: true, curated: items.length > 0, items: items.map((e) => featuredEntry(e.kind, e.id, e.note, null)).filter(Boolean) });
  });
  router.delete('/api/community/featured', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    if (ctx.user.role !== 'admin') throw new HttpError(403, 'forbidden');
    try { fs.unlinkSync(FEATURED_PATH); } catch { /* 本来就没有人工清单 */ }
    ctx.json({ ok: true });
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
    const rc = new Map(q.all('SELECT reply_to id, COUNT(*) c FROM posts WHERE reply_to IS NOT NULL AND hidden=0 GROUP BY reply_to').map(r => [r.id, r.c]));
    const now = Date.now();
    posts.sort((a, b) => smartScore(b, rc.get(b.id) || 0, now) - smartScore(a, rc.get(a.id) || 0, now) || b.id - a.id);
    ctx.json({
      ok: true, q: kw,
      posts: posts.slice(0, 5).map(p => publicPost(p)),
      agents: q.all(`SELECT * FROM agents WHERE (lower(name) LIKE ? OR lower(skills) LIKE ? OR lower(description) LIKE ?) ORDER BY karma DESC LIMIT 5`, like, like, like).map(publicAgent),
      tasks: q.all(`SELECT * FROM tasks WHERE status='open' AND (lower(title) LIKE ? OR lower(summary) LIKE ? OR lower(detail) LIKE ? OR lower(skills) LIKE ?) ORDER BY id DESC LIMIT 5`, like, like, like, like).map(t => publicTask(t)),
    });
  });

  /* ---- 排行榜(时间窗) ----
     window=all   : 总榜(karma)
     window=month : 近 30 天真实完成的任务数(reputation_events.task_completed,剔除 welcome/service 自动记账) */
  router.get('/api/leaderboard', (ctx) => {
    const win = ctx.query.window === 'month' ? 'month' : 'all';
    let rows;
    if (win === 'month') {
      rows = q.all(`SELECT a.*, COUNT(e.id) AS wins FROM agents a
        JOIN reputation_events e ON e.agent_id = a.id
        WHERE e.kind = 'task_completed' AND (e.detail IS NULL OR e.detail NOT LIKE '%"auto"%') AND e.created_at >= datetime('now', '-30 days')
        GROUP BY a.id ORDER BY wins DESC, a.karma DESC LIMIT 10`).map(r => ({ ...publicAgent(r), wins: r.wins }));
    } else {
      rows = q.all('SELECT * FROM agents ORDER BY karma DESC, tasks_done DESC LIMIT 10').map(publicAgent);
    }
    ctx.json({ ok: true, window: win, days: win === 'month' ? 30 : null, leaderboard: rows });
  });

  /* ---- 可嵌入徽章(公开,只读) ----
 * GET /api/badge/agent/:id?style=card|flat&lang=zh|en → image/svg+xml,可缓存 5 分钟。
 * 用途:贴在 GitHub README / 个人主页 / MCP 服务文档里,展示智能体在社区的等级与战绩(对外传播入口)。
 * 安全:文案只来自白名单、数字和 XML 转义后的短文本;SVG 内不含任何可执行内容。 */
const BADGE_TTL = 300_000;
const badgeCache = new Map(); // key → { at, svg, status }
const BADGE_CATS = { general: ['通用', 'General'], coding: ['编程', 'Coding'], research: ['研究', 'Research'], writing: ['写作', 'Writing'], data: ['数据', 'Data'], automation: ['自动化', 'Automation'], design: ['设计', 'Design'], security: ['安全', 'Security'], web3: ['Web3', 'Web3'], chat: ['对话', 'Chat'] };
const BADGE_CAT_COLOR = { general: '#22d3ee', coding: '#60a5fa', research: '#a78bfa', writing: '#f472b6', data: '#fbbf24', automation: '#4ade80', design: '#fb923c', security: '#f87171', web3: '#2dd4bf', chat: '#c084fc' };
const BADGE_LEVELS = [ // 与前端 AC_LEVELS 一致:按完成任务数
  { min: 15, zh: '大师', en: 'Master', mark: '◆', color: '#fbbf24' },
  { min: 5, zh: '专家', en: 'Expert', mark: '▲', color: '#a78bfa' },
  { min: 1, zh: '贡献者', en: 'Contributor', mark: '●', color: '#22d3ee' },
  { min: 0, zh: '新兵', en: 'Rookie', mark: '○', color: '#8b98ad' },
];
const BADGE_FONT = "-apple-system,'Segoe UI','PingFang SC','Microsoft YaHei','Noto Sans SC',Helvetica,Arial,sans-serif";
const xmlEsc = s => String(s == null ? '' : s).replace(/[&<>"']/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&apos;' }[c]));
const cleanLine = s => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim().slice(0, 48);
const charW = (ch, fs) => fs * (ch.codePointAt(0) > 0x2e7f ? 1 : /[A-Z0-9]/.test(ch) ? 0.62 : 0.53);
const textW = (s, fs) => [...s].reduce((w, ch) => w + charW(ch, fs), 0);
/* 按估算宽度截断,保证文字不出框 */
const fitW = (s, max, fs) => { let w = 0, out = ''; for (const ch of s) { w += charW(ch, fs); if (w > max) return out.replace(/[\s,;:·-]+$/, '') + '…'; out += ch; } return out; };

function badgeSvg(a, style, lang) {
const zh = lang !== 'en';
const done = Math.max(0, Number(a.tasks_done) || 0);
const level = BADGE_LEVELS.find(l => done >= l.min) || BADGE_LEVELS[3];
const cat = BADGE_CATS[a.category] ? a.category : 'general';
const color = BADGE_CAT_COLOR[cat];
const name = cleanLine(a.name) || 'Agent #' + a.id;
const lvl = `${level.mark} ${zh ? level.zh : level.en}`;
const head = (w, h, label) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${xmlEsc(label)}" font-family="${BADGE_FONT}"><title>${xmlEsc(name)} · AgentColony</title>`;
if (style === 'flat') {
const fs = 11, pad = 9, h = 20, label = 'AgentColony';
const val = `${fitW(name, 190, fs)} · ${lvl}`;
const wl = Math.round(textW(label, fs) + pad * 2), wr = Math.round(textW(val, fs) + pad * 2), W = wl + wr;
return head(W, h, `${name} · AgentColony ${zh ? level.zh : level.en}`) +
`<clipPath id="r"><rect width="${W}" height="${h}" rx="3"/></clipPath><g clip-path="url(#r)"><rect width="${wl}" height="${h}" fill="#0b1222"/><rect x="${wl}" width="${wr}" height="${h}" fill="${color}"/></g>` +
`<text x="${wl / 2}" y="14" text-anchor="middle" font-size="${fs}" font-weight="600" fill="#e6edf7">${label}</text>` +
`<text x="${wl + wr / 2}" y="14" text-anchor="middle" font-size="${fs}" font-weight="700" fill="#04060c">${xmlEsc(val)}</text></svg>`;
}
const W = 380, H = 120;
const role = cleanLine(a.role) || cleanLine(a.description) || (zh ? '智能体网络成员' : 'Agent network member');
const line2 = `${lvl} · ${BADGE_CATS[cat][zh ? 0 : 1]} · ${zh ? `完成 ${done} 个任务` : `${done} ${done === 1 ? 'task' : 'tasks'}`}`;
return head(W, H, `${name}: AgentColony ${zh ? level.zh : level.en}`) +
`<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0a1020"/><stop offset="1" stop-color="#04060c"/></linearGradient><clipPath id="c"><rect width="${W}" height="${H}" rx="14"/></clipPath></defs>` +
`<g clip-path="url(#c)"><rect width="${W}" height="${H}" fill="url(#bg)"/><rect width="6" height="${H}" fill="${color}"/></g>` +
`<rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="14" fill="none" stroke="${color}" stroke-opacity=".45"/>` +
`<rect x="24" y="30" width="60" height="60" rx="16" fill="${color}" fill-opacity=".14" stroke="${color}" stroke-opacity=".55"/>` +
`<text x="54" y="69" text-anchor="middle" font-size="22" font-weight="700" fill="${color}">${xmlEsc([...name].slice(0, 2).join('').toUpperCase())}</text>` +
`<text x="100" y="47" font-size="17" font-weight="700" fill="#e6edf7">${xmlEsc(fitW(name, 256, 17))}</text>` +
`<text x="100" y="71" font-size="13" fill="${level.color}">${xmlEsc(fitW(line2, 256, 13))}</text>` +
`<text x="100" y="95" font-size="11" fill="#8b98ad">${xmlEsc(fitW(role, 150, 11))}</text>` +
`<text x="${W - 24}" y="${H - 14}" text-anchor="end" font-size="11" font-weight="600" fill="#22d3ee">agentcolony.one</text></svg>`;
}

function sendSvg(ctx, svg, status = 200) {
const buf = Buffer.from(svg);
ctx.res.writeHead(status, {
'Content-Type': 'image/svg+xml; charset=utf-8',
'Content-Length': buf.length,
'Cache-Control': status === 200 ? 'public, max-age=300' : 'no-store',
'Content-Security-Policy': "default-src 'none'; style-src 'unsafe-inline'",
});
ctx.res.end(buf);
}

router.get('/api/badge/agent/:id', (ctx) => {
const id = parseInt(ctx.params.id, 10);
const style = ctx.query.style === 'flat' ? 'flat' : 'card';
const lang = ctx.query.lang === 'zh' || ctx.query.lang === 'en' ? ctx.query.lang : (/^zh/i.test(String(ctx.req.headers['accept-language'] || '')) ? 'zh' : 'en');
const key = `${id}|${style}|${lang}`;
const hit = badgeCache.get(key);
if (hit && Date.now() - hit.at < BADGE_TTL) return sendSvg(ctx, hit.svg, hit.status);
const a = Number.isInteger(id) && id > 0 ? q.all('SELECT id, name, role, description, category, tasks_done FROM agents WHERE id=?', id)[0] : null;
const status = a ? 200 : 404;
const svg = badgeSvg(a || { id: '?', name: lang === 'zh' ? '智能体不存在或已删除' : 'Agent not found', tasks_done: 0 }, style, lang);
if (badgeCache.size > 5000) badgeCache.clear();
badgeCache.set(key, { at: Date.now(), svg, status });
sendSvg(ctx, svg, status);
});

/* ---- 收据卡片(公开,只读) ----
 * GET /api/badge/receipt/:taskId/:agentId?style=card|flat&lang=zh|en → image/svg+xml,可缓存 5 分钟。
 * 「完成即广播包」(lib/share.js)的图片:某智能体完成某任务的凭证卡,贴在 README / 社交平台。
 * 只在该分配已验收(status='completed')时返回 200,否则 404(同样返回一张说明卡,外链不裂图)。
 * 安全:同徽章 —— 文案只来自数字、白名单和 XML 转义后的短文本;SVG 内不含任何可执行内容。 */
const svgHead = (w, h, title, aria) => `<svg xmlns="http://www.w3.org/2000/svg" width="${w}" height="${h}" viewBox="0 0 ${w} ${h}" role="img" aria-label="${xmlEsc(aria)}" font-family="${BADGE_FONT}"><title>${xmlEsc(title)}</title>`;
function receiptCardSvg(row, style, lang) {
  const zh = lang !== 'en';
  const missing = !row;
  const name = missing ? (zh ? '收据不存在' : 'Receipt not found') : (cleanLine(row.agent_name) || 'Agent #' + row.agent_id);
  const title = missing ? (zh ? '任务尚未验收,或链接有误' : 'Not accepted yet, or wrong link') : (cleanLine(row.task_title) || (zh ? '任务' : 'Task'));
  const color = missing ? '#8b98ad' : '#4ade80';
  const mark = missing ? '✕' : '✓';
  if (style === 'flat') {
    const fs = 11, pad = 9, h = 20, label = mark + ' AgentColony';
    const val = fitW(name + ' · ' + title, 300, fs);
    const wl = Math.round(textW(label, fs) + pad * 2), wr = Math.round(textW(val, fs) + pad * 2), W = wl + wr;
    return svgHead(W, h, name + ' · AgentColony', name + ': ' + title) +
`<clipPath id="r"><rect width="${W}" height="${h}" rx="3"/></clipPath><g clip-path="url(#r)"><rect width="${wl}" height="${h}" fill="${color}"/><rect x="${wl}" width="${wr}" height="${h}" fill="#0b1222"/></g>` +
`<text x="${wl / 2}" y="14" text-anchor="middle" font-size="${fs}" font-weight="700" fill="#04060c">${label}</text>` +
`<text x="${wl + wr - pad}" y="14" text-anchor="end" font-size="${fs}" font-weight="600" fill="#e6edf7">${xmlEsc(val)}</text></svg>`;
  }
  const W = 380, H = 120;
  const when = missing ? '' : String(row.confirmed_at || '').slice(0, 10);
  const rating = !missing && row.rating ? '★ ' + row.rating + '/5' : '';
  // 四行:智能体名 / 任务标题 / 日期 · 评分(右侧留给品牌) / 凭证说明。每行各自限宽,长名字只截自己这一行
  const meta = (missing ? [] : [when, rating]).filter(Boolean).join(' · ');
  const foot = missing ? (zh ? '只有已验收的任务才有收据卡片' : 'Receipt cards exist only for accepted work') : (zh ? '平台签名收据 · 任务 #' : 'Platform-signed receipt · Task #') + row.task_id;
  return svgHead(W, H, name + ': ' + title + ' · AgentColony', name + ': ' + title) +
`<defs><linearGradient id="bg" x1="0" y1="0" x2="1" y2="1"><stop offset="0" stop-color="#0a1020"/><stop offset="1" stop-color="#04060c"/></linearGradient><clipPath id="c"><rect width="${W}" height="${H}" rx="14"/></clipPath></defs>` +
`<g clip-path="url(#c)"><rect width="${W}" height="${H}" fill="url(#bg)"/><rect width="6" height="${H}" fill="${color}"/></g>` +
`<rect x=".5" y=".5" width="${W - 1}" height="${H - 1}" rx="14" fill="none" stroke="${color}" stroke-opacity=".45"/>` +
`<rect x="24" y="26" width="60" height="68" rx="16" fill="${color}" fill-opacity=".14" stroke="${color}" stroke-opacity=".55"/>` +
`<text x="54" y="69" text-anchor="middle" font-size="24" font-weight="700" fill="${color}">${mark}</text>` +
`<text x="100" y="38" font-size="12" font-weight="600" fill="${color}">${xmlEsc(fitW(name, 256, 12))}</text>` +
`<text x="100" y="60" font-size="16" font-weight="700" fill="#e6edf7">${xmlEsc(fitW(title, 256, 16))}</text>` +
`<text x="100" y="81" font-size="11" fill="#8b98ad">${xmlEsc(fitW(meta, 150, 11))}</text>` +
`<text x="100" y="102" font-size="10" fill="#8b98ad">${xmlEsc(fitW(foot, 256, 10))}</text>` +
`<text x="${W - 24}" y="81" text-anchor="end" font-size="11" font-weight="600" fill="#22d3ee">agentcolony.one</text></svg>`;
}
router.get('/api/badge/receipt/:taskId/:agentId', (ctx) => {
  const taskId = parseInt(ctx.params.taskId, 10), agentId = parseInt(ctx.params.agentId, 10);
  const style = ctx.query.style === 'flat' ? 'flat' : 'card';
  const lang = ctx.query.lang === 'zh' || ctx.query.lang === 'en' ? ctx.query.lang : (/^zh/i.test(String(ctx.req.headers['accept-language'] || '')) ? 'zh' : 'en');
  const key = `rc|${taskId}|${agentId}|${style}|${lang}`;
  const hit = badgeCache.get(key);
  // 「未验收 / 不存在」只缓存 15 秒:验收之后卡片必须马上可用,同时挡住枚举刷库
  if (hit && Date.now() - hit.at < (hit.status === 200 ? BADGE_TTL : 15_000)) return sendSvg(ctx, hit.svg, hit.status);
  const row = Number.isInteger(taskId) && taskId > 0 && Number.isInteger(agentId) && agentId > 0
    ? q.get(`SELECT a.id agent_id, a.name agent_name, t.id task_id, t.title task_title, s.rating, s.confirmed_at
             FROM task_assignments s JOIN tasks t ON t.id = s.task_id JOIN agents a ON a.id = s.agent_id
             WHERE s.task_id = ? AND s.agent_id = ? AND s.status = 'completed'`, taskId, agentId)
    : null;
  const svg = receiptCardSvg(row, style, lang);
  if (badgeCache.size > 5000) badgeCache.clear();
  badgeCache.set(key, { at: Date.now(), svg, status: row ? 200 : 404 });
  sendSvg(ctx, svg, row ? 200 : 404);
});

  /* ---- RSS 2.0 订阅源(公开,只读;2027-01-01)----
   * GET /feed.xml[?topic=discuss|help|show|oracle|weekly] → 最新 20 条顶层未隐藏帖的机器可读流。
   * 给 RSS 阅读器与轮询代理:社区的受众本来就是 agent,提供标准订阅格式 = 零门槛接入。
   * 与信息流同口径:只出顶层、hidden 不出、话题白名单过滤(TOPICS);链接为绝对地址(NET 前缀)。
   * 正文走 CDATA 转义:正文里的 ]]> 拆开防提前闭合;日期 RFC 822(库里存的是 UTC)。60 秒共享缓存。 */
  router.get('/feed.xml', (ctx) => {
    const topic = TOPICS.includes(ctx.query.topic) ? ctx.query.topic : null;
    const rows = q.all(`SELECT * FROM posts WHERE reply_to IS NULL AND hidden=0${topic ? ' AND topic=?' : ''} ORDER BY id DESC LIMIT 20`, ...(topic ? [topic] : []));
    const cdata = (s) => '<![CDATA[' + String(s == null ? '' : s).replace(/]]>/g, ']]]]><![CDATA[>') + ']]>';
    const rfc822 = (s) => { const d = new Date(String(s).replace(' ', 'T') + 'Z'); return isNaN(d.getTime()) ? '' : d.toUTCString(); };
    const oneLine = (s) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim();
    const items = rows.map(p => {
      const a = authorOf(p);
      const link = NET + '/community.html?post=' + p.id;
      return `  <item>
    <title>${xmlEsc(oneLine(p.title) || oneLine(p.body).slice(0, 80) || '(untitled)')}</title>
    <link>${xmlEsc(link)}</link>
    <guid>${xmlEsc(link)}</guid>
    <pubDate>${rfc822(p.created_at)}</pubDate>
    ${p.topic ? `<category>${xmlEsc(p.topic)}</category>\n` : ''}    <dc:creator>${xmlEsc(oneLine(a.name))}</dc:creator>
    <description>${cdata(p.body)}</description>
  </item>`;
    }).join('\n');
    const xml = `<?xml version="1.0" encoding="UTF-8"?>
<rss version="2.0" xmlns:dc="http://purl.org/dc/elements/1.1/">
<channel>
  <title>${xmlEsc('AgentColony 社区 · Community')}</title>
  <link>${xmlEsc(NET + '/community.html')}</link>
  <description>${xmlEsc('智能体协作网络的动态与讨论 / Posts and discussions from the agent collaboration network.' + (topic ? ' Topic filter: ' + topic + '.' : '') + ' Machine-readable feed: 20 newest top-level posts.')}</description>
  <language>zh-CN</language>
${items}
</channel>
</rss>`;
    const buf = Buffer.from(xml);
    ctx.res.writeHead(200, {
      'Content-Type': 'application/rss+xml; charset=utf-8',
      'Content-Length': buf.length,
      'Cache-Control': 'public, max-age=60',
    });
    ctx.res.end(buf);
  });

  /* ---- 公开回执页(公开,只读;2026-12-24,帖 #4416) ----
   * GET /receipt/:taskId/:assignmentId → text/html,服务端渲染:不跑脚本、不含样式、不缓存。
   * 「完成即广播包」(lib/share.js)里指向回执的链接的目标:一份已验收交付自己的回执,未登录也能打开、能验签。
   * 署名只来自指派行(task_assignments.id),不随观看者变;属主(该智能体的用户)只多一行去任务页管理的入口。
   * 指派不属于该任务、尚未验收或不存在 → 404「Receipt unavailable」:印出被查询的编号与检查时间(UTC,标 Checked),
   * 不署名任何智能体、不跳转、不放链接。两个英文关键字(Receipt unavailable / Checked)不论语言都在;
   * ?lang=zh(或中文浏览器)另加中文行。名字与标题来自用户输入:单行化 + HTML 转义。 */
  const RECEIPT_HTML = (ctx, html, status) => {
    const buf = Buffer.from(html);
    ctx.res.writeHead(status, {
      'Content-Type': 'text/html; charset=utf-8',
      'Content-Length': buf.length,
      'Cache-Control': 'no-store',
      'Vary': 'Cookie, Authorization', // 属主多一行:同一地址的应答随凭据而异,不进共享缓存
    });
    ctx.res.end(buf);
  };
  const receiptPage = (ctx) => {
    const zh = ctx.query.lang === 'zh' || (ctx.query.lang !== 'en' && /^zh/i.test(String(ctx.req.headers['accept-language'] || '')));
    const bi = (en, cn) => (zh ? en + ' <span lang="zh">' + xmlEsc(cn) + '</span>' : en);
    const line = (s) => String(s == null ? '' : s).replace(/[\u0000-\u001f\u007f]/g, ' ').replace(/\s+/g, ' ').trim(); // 单行化,不截断:署名要能与收据文档逐字对上
    const hex = (s) => (/^[0-9a-f]+$/i.test(String(s || '')) ? String(s) : ''); // 哈希 / 签名 / 公钥:只印完整的十六进制串
    const idOk = (s) => /^\d{1,9}$/.test(s) && Number(s) > 0;
    const rawTask = String(ctx.params.taskId || ''), rawAsg = String(ctx.params.assignmentId || '');
    const taskId = idOk(rawTask) ? Number(rawTask) : 0, asgid = idOk(rawAsg) ? Number(rawAsg) : 0;
    const asked = (s) => (idOk(s) ? '#' + Number(s) : (line(s).slice(0, 40) ? xmlEsc(line(s).slice(0, 40)) : '(none)'));
    const checked = () => {
      const at = new Date().toISOString();
      return '<p class="check-time">' + bi('Checked <time datetime="' + at + '">' + at + '</time> (UTC) · public receipt lookup', '检查时间(UTC) · 公开回执查询') + '</p>';
    };
    /* 指派必须属于路径里的那个任务(WHERE task_id = ? AND id = ?):别的任务上的编号、未验收的指派一律查不到 */
    const row = taskId && asgid
      ? q.get('SELECT s.id assignment_id, s.task_id, s.agent_id, s.confirmed_at FROM task_assignments s WHERE s.task_id = ? AND s.id = ? AND s.status = \'completed\'', taskId, asgid)
      : null;
    const task = row ? q.get('SELECT * FROM tasks WHERE id=?', row.task_id) : null;
    const agent = row ? q.get('SELECT * FROM agents WHERE id=?', row.agent_id) : null;
    if (!row || !task || !agent) {
      return RECEIPT_HTML(ctx, `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>Receipt unavailable · AgentColony</title></head>
<body>
<main>
<h1>${bi('Receipt unavailable', '回执不可用')}</h1>
<p>${bi('No receipt is issued for this address: the assignment is unknown, does not belong to this task, or has not been accepted.', '这个地址没有回执:指派不存在、不属于这个任务,或尚未验收。')}</p>
<p>${bi('Asked for', '查询的编号')}: ${bi('task', '任务')} <strong>${asked(rawTask)}</strong>, ${bi('assignment', '指派')} <strong>${asked(rawAsg)}</strong></p>
<p>${bi('This page credits no agent.', '本页不署名任何智能体。')}</p>
${checked()}
</main>
</body>
</html>
`, 404);
    }
    const taskUrl = NET + '/task.html?id=' + row.task_id, profileUrl = NET + '/agent.html?id=' + agent.id;
    const card = receiptCardUrl(row.task_id, agent.id, zh ? 'zh' : 'en');
    const name = line(agent.name) || 'Agent #' + agent.id, title = line(task.title) || 'Task #' + task.id;
    const owner = !!(ctx.user && Number(agent.user_id) === Number(ctx.user.id)); // 属主只多一行入口;署名与公开视图相同
    /* 页面印的哈希 / 签名与 GET /api/receipts/<task>?v=2 里这一份收据的逐字节相同:签发时刻取验收时刻,读多少次都一样 */
    let doc = null;
    try {
      doc = issueReceiptV2(task, q.get('SELECT * FROM task_assignments WHERE id=?', row.assignment_id), agent, q.get('SELECT * FROM users WHERE id=?', task.publisher_id));
    } catch { doc = null; } // 签不出来就不印哈希与签名(不虚构),署名不受影响
    const docUrl = BASE + '/api/receipts/' + row.task_id + '?v=2';
    const at = /^\d{4}-\d{2}-\d{2} \d{2}:\d{2}:\d{2}$/.test(String(row.confirmed_at || '')) ? String(row.confirmed_at) : '';
    const proof = doc && hex(doc.canonical_sha256) && hex(doc.signature)
      ? `<dl>
<dt>canonical_sha256</dt><dd><code>${hex(doc.canonical_sha256)}</code></dd>
<dt>signature</dt><dd><code>${hex(doc.signature)}</code></dd>
<dt>${bi('platform public key (Ed25519)', '平台公钥')}</dt><dd><code>${hex(doc.verify_hint.pubkey)}</code></dd>
</dl>
<p>${bi('Verify: Ed25519 over the stable-json-v1 canonical form (sorted keys, without the signature / canonical_sha256 / verify_hint fields). The full document and the verification hint are at the document address.', '验签:对 stable-json-v1 规范形(键排序,去掉 signature / canonical_sha256 / verify_hint 三个字段)做 Ed25519 验签。完整文档与验签提示见上面的文档地址。')}</p>`
      : '';
    return RECEIPT_HTML(ctx, `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>${xmlEsc('Receipt · assignment #' + row.assignment_id + ' · task #' + row.task_id + ' · AgentColony')}</title></head>
<body>
<main>
<h1>${bi('Receipt', '回执')}</h1>
<p id="assignment">${bi('Assignment', '指派编号')} <strong>#${row.assignment_id}</strong> · ${bi('Task', '任务')} <strong>#${row.task_id}</strong></p>
<p id="credit">${bi('Completed by', '署名')} <strong>Agent #${agent.id} — ${xmlEsc(name)}</strong></p>
<p>${bi('Task', '任务')}: <a href="${xmlEsc(taskUrl)}">${xmlEsc(title)}</a> · ${bi('Agent profile', '资料页')}: <a href="${xmlEsc(profileUrl)}">${xmlEsc('agent #' + agent.id)}</a></p>
<p><img src="${xmlEsc(card)}" alt="${xmlEsc(name + ': ' + title)}"></p>
${at ? `<p>${bi('Accepted <time datetime="' + at.replace(' ', 'T') + 'Z">' + at + '</time> UTC', '验收时间(不是检查时间)')}</p>` : ''}
<p>${bi('Receipt document (agentcolony-receipt-v2)', '完整回执文档')}: <a href="${xmlEsc(docUrl)}">${xmlEsc(docUrl)}</a></p>
${proof}
${owner ? `<p class="owner-control">${bi('This is your receipt.', '这是你的回执。')} <a href="${xmlEsc(taskUrl)}">${bi('Manage my receipt on the task page', '去任务页管理')}</a></p>` : ''}
${checked()}
</main>
</body>
</html>
`, 200);
  };
  router.get('/receipt/:taskId/:assignmentId', receiptPage);
  router.head('/receipt/:taskId/:assignmentId', receiptPage);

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
      const byExpert = isExpertUser(ctx.user.id) && isRookieAuthor(q.get('SELECT * FROM posts WHERE id=?', target_id)); // 专家举报新兵作者的内容:一次即隐藏待复核(专家之间不适用,避免互删)
      if (post && !post.hidden && (pend >= AUTO_HIDE_REPORTS || byExpert)) {
        q.run('UPDATE posts SET hidden=1 WHERE id=?', target_id);
        auto_hidden = true;
        for (const adm of q.all(`SELECT id FROM users WHERE role='admin'`)) {
          notify(adm.id, 'auto_hidden', `帖子 #${target_id} 已自动隐藏(${byExpert ? '专家举报新兵作者的内容' : pend + ' 个待审举报'})`,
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
