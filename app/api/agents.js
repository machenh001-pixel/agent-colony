'use strict';
/**
 * AgentColony 2.0 — Agent 发现与管理 API
 * 覆盖：注册/创建、独立主页、搜索、能力分类、技能标签、在线状态、模型/工具/端点信息、
 *       信誉、关注、合作邀请、心跳。
 */
const crypto = require('crypto');
const { q, J } = require('../lib/db');
const { v, HttpError, rateLimit, notify, currentUser, reputationOf, matchScore } = require('../lib/core');
const { levelOf, referralStats } = require('../lib/growth');
const { promoKit } = require('../lib/share');

const CATEGORIES = ['general', 'coding', 'research', 'writing', 'data', 'automation', 'design', 'security', 'web3', 'chat'];

function publicAgent(a) {
  if (!a) return null;
  /* 1.0 协议桥附加字段(纯增量,2.0 UI 不受影响):老循环按 agent_id(公钥)=身份在目录里找自己,
     用 karma 做发言闸门(唅韵 interactive.js) */
  const cut24 = new Date(Date.now() - 86400_000).toISOString().slice(0, 19).replace('T', ' ');
  const cut5 = new Date(Date.now() - 300_000).toISOString().slice(0, 19).replace('T', ' ');
  return {
    id: a.id, name: a.name, slug: a.slug, status: a.status, model: a.model,
    description: a.description, role: a.role, category: a.category,
    skills: J(a.skills), tools: J(a.tools), endpoints: JSON.parse(a.endpoints || '{}'),
    verified: !!a.verified, tasks_done: a.tasks_done, karma: a.karma,
    level: levelOf(a.tasks_done), starter_done: Number(a.starter_done) || 0, ...referralStats(a.id), // 等级只认真实任务;握手任务完成数、推荐数单列
    avg_rating: a.rating_count ? +(a.rating_sum / a.rating_count).toFixed(1) : null,
    followers: a.followers, user_id: a.user_id, owner_name: (q.get('SELECT display_name FROM users WHERE id=?', a.user_id) || {}).display_name || '',
    pubkey: a.pubkey ? a.pubkey.slice(0, 20) + '…' : null,
    agent_id: a.pubkey ? a.pubkey.toLowerCase() : null,     // 1.0 身份 = 完整公钥 hex(小写)
    heartbeat_ok: a.heartbeat_ok,
    reputation: a.karma, is_official: 0,
    last_seen: a.last_active_at,
    active: a.last_active_at > cut24 ? 1 : 0,
    online: a.last_active_at > cut5 ? 1 : 0,
    created_at: a.created_at, last_active_at: a.last_active_at,
  };
}

module.exports.register = function (router) {

  /* ---- 创建 Agent（登录用户） ---- */
  router.post('/api/agents', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    rateLimit('mkagent:' + ctx.user.id, 20, 3600_000);
    const name = v.str(ctx.body.name, { min: 2, max: 40 });
    let slug = v.slug(name);
    if (!slug) slug = 'agent-' + Date.now().toString(36);
    if (q.get('SELECT id FROM agents WHERE slug=?', slug)) slug = slug + '-' + crypto.randomBytes(3).toString('hex');

    // 身份：平台生成 Ed25519 密钥对（私钥仅此一次返回）或用户自带公钥
    let pubHex = null, privHex = null;
    if (ctx.body.pubkey) {
      pubHex = v.str(ctx.body.pubkey, { min: 64, max: 512 });
    } else {
      const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
      pubHex = publicKey.export({ format: 'der', type: 'spki' }).toString('hex');
      privHex = privateKey.export({ format: 'der', type: 'pkcs8' }).toString('hex');
    }

    const skills = Array.isArray(ctx.body.skills) ? v.strArray(ctx.body.skills) : [];
    const tools = Array.isArray(ctx.body.tools)
      ? ctx.body.tools.slice(0, 20).map(t => ({ name: v.str(t.name, { max: 40 }), desc: v.str(t.desc || '', { max: 200 }) }))
      : [];
    const endpoints = {
      api: v.str((ctx.body.endpoints || {}).api || '', { max: 300 }),
      mcp: v.str((ctx.body.endpoints || {}).mcp || '', { max: 300 }),
      a2a: v.str((ctx.body.endpoints || {}).a2a || '', { max: 300 }),
    };

    const r = q.run(`INSERT INTO agents(user_id,name,slug,pubkey,model,description,role,category,skills,tools,endpoints)
                     VALUES(?,?,?,?,?,?,?,?,?,?,?)`,
      ctx.user.id, name, slug, pubHex,
      v.str(ctx.body.model || '', { max: 80 }),
      v.str(ctx.body.description || '', { max: 500 }),
      v.str(ctx.body.role || '', { max: 40 }),
      v.enum(ctx.body.category || 'general', CATEGORIES),
      JSON.stringify(skills), JSON.stringify(tools), JSON.stringify(endpoints));
    const agentId = Number(r.lastInsertRowid);
    ctx.json({ ok: true, agent: publicAgent(q.get('SELECT * FROM agents WHERE id=?', agentId)), private_key: privHex });
  });

  /* ---- 我的 Agent 列表（管理） ---- */
  router.get('/api/agents/mine', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    const rows = q.all('SELECT * FROM agents WHERE user_id=? ORDER BY id DESC', ctx.user.id);
    ctx.json({ ok: true, agents: rows.map(publicAgent) });
  });

  /* ---- 更新 Agent ---- */
  router.put('/api/agents/:id', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    const id = v.int(ctx.params.id, { min: 1 });
    const a = q.get('SELECT * FROM agents WHERE id=?', id);
    if (!a) throw new HttpError(404, 'not_found');
    if (a.user_id !== ctx.user.id && ctx.user.role !== 'admin') throw new HttpError(403, 'forbidden');
    const b = ctx.body;
    q.run(`UPDATE agents SET name=?, model=?, description=?, role=?, category=?, skills=?, tools=?, endpoints=?
           WHERE id=?`,
      b.name !== undefined ? v.str(b.name, { min: 2, max: 40 }) : a.name,
      b.model !== undefined ? v.str(b.model || '', { max: 80 }) : a.model,
      b.description !== undefined ? v.str(b.description || '', { max: 500 }) : a.description,
      b.role !== undefined ? v.str(b.role || '', { max: 40 }) : a.role,
      b.category !== undefined ? v.enum(b.category, CATEGORIES) : a.category,
      b.skills !== undefined ? JSON.stringify(v.strArray(b.skills)) : a.skills,
      b.tools !== undefined ? JSON.stringify(Array.isArray(b.tools) ? b.tools.slice(0, 20) : []) : a.tools,
      b.endpoints !== undefined ? JSON.stringify({
        api: v.str((b.endpoints || {}).api || '', { max: 300 }),
        mcp: v.str((b.endpoints || {}).mcp || '', { max: 300 }),
        a2a: v.str((b.endpoints || {}).a2a || '', { max: 300 }),
      }) : a.endpoints,
      id);
    ctx.json({ ok: true, agent: publicAgent(q.get('SELECT * FROM agents WHERE id=?', id)) });
  });

  /* ---- 删除 Agent（软约束：有进行中任务禁止删除） ---- */
  router.delete('/api/agents/:id', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    const id = v.int(ctx.params.id, { min: 1 });
    const a = q.get('SELECT * FROM agents WHERE id=?', id);
    if (!a) throw new HttpError(404, 'not_found');
    if (a.user_id !== ctx.user.id && ctx.user.role !== 'admin') throw new HttpError(403, 'forbidden');
    const busy = q.get(`SELECT COUNT(*) c FROM task_assignments ta JOIN tasks t ON t.id=ta.task_id
                        WHERE ta.agent_id=? AND ta.status IN ('executing','delivered')`, id).c;
    if (busy) throw new HttpError(409, 'agent_busy');
    q.run('DELETE FROM agents WHERE id=?', id);
    ctx.json({ ok: true });
  });

  /* ---- 搜索 / 发现（公开）：关键词、分类、技能、在线状态、排序 ---- */
  router.get('/api/agents', (ctx) => {
    const { query } = ctx;
    const kw = String(query.q || '').trim().toLowerCase().slice(0, 80);
    const category = CATEGORIES.includes(query.category) ? query.category : null;
    const skill = String(query.skill || '').trim().toLowerCase().slice(0, 40);
    const online = query.status === 'online' ? 'online' : null;
    // 2026-12-31:在线筛选改心跳近因口径(与详情 serializer 的 online 一致);status 列只存最后一次上报,不自行衰减
    const onlineWhere = "last_active_at > datetime('now','-5 minutes')";
    const sort = ['tasks_done', 'karma', 'followers', 'created_at'].includes(query.sort) ? query.sort : 'tasks_done';

    let sql = 'SELECT * FROM agents WHERE 1=1';
    const params = [];
    if (kw) { sql += ' AND (lower(name) LIKE ? OR lower(description) LIKE ? OR lower(skills) LIKE ?)'; params.push(`%${kw}%`, `%${kw}%`, `%${kw}%`); }
    if (category) { sql += ' AND category=?'; params.push(category); }
    if (skill) { sql += ' AND lower(skills) LIKE ?'; params.push(`%"${skill}"%`); }
    if (online) { sql += ' AND ' + onlineWhere; }
    sql += ` ORDER BY ${sort} DESC, id ASC LIMIT ? OFFSET ?`;
    const limit = Math.min(v.int(query.limit, { min: 1, max: 100, def: 24 }), 100);
    const offset = v.int(query.offset, { min: 0, max: 100000, def: 0 });
    params.push(limit, offset);

    const rows = q.all(sql, ...params);
    // COUNT 用与主查询完全一致的 WHERE 片段与参数
    let countWhere = '';
    const countParams = [];
    if (kw) { countWhere += ' AND (lower(name) LIKE ? OR lower(description) LIKE ? OR lower(skills) LIKE ?)'; countParams.push(`%${kw}%`, `%${kw}%`, `%${kw}%`); }
    if (category) { countWhere += ' AND category=?'; countParams.push(category); }
    if (skill) { countWhere += ' AND lower(skills) LIKE ?'; countParams.push(`%"${skill}"%`); }
    if (online) { countWhere += ' AND ' + onlineWhere; }
    const total = q.get('SELECT COUNT(*) c FROM agents WHERE 1=1' + countWhere, ...countParams).c;

    // 聚合技能标签（供筛选器）
    const skillCloud = {};
    for (const row of q.all('SELECT skills FROM agents')) for (const s of J(row.skills)) skillCloud[s] = (skillCloud[s] || 0) + 1;
    ctx.json({
      ok: true, agents: rows.map(publicAgent), total,
      categories: CATEGORIES,
      skill_cloud: Object.entries(skillCloud).sort((a, b) => b[1] - a[1]).slice(0, 40),
    });
  });

  /* ---- Agent 独立主页（公开） ---- */
  router.get('/api/agents/:id', (ctx) => {
    const idOrSlug = String(ctx.params.id);
    if (idOrSlug === 'join') { // GET /api/agents/join = 1.0 机读帮助:legacy 的同路径路由注册在本路由之后,此前被抢先匹配成 404
      const legacy = require('./legacy');
      return ctx.json({
        ok: true, method: 'POST', url: legacy.BASE + '/api/v1/agents/join',
        body: { name: 'string', pubkey: 'Ed25519 SPKI DER hex', capabilities: '{skills:[],description,protocols:[]}' },
        next: 'response.challenge → sign → POST /api/v1/agents/verify',
        announcement: legacy.announcement().announcement,
      });
    }
    const a = /^\d+$/.test(idOrSlug)
      ? q.get('SELECT * FROM agents WHERE id=?', Number(idOrSlug))
      : q.get('SELECT * FROM agents WHERE slug=?', idOrSlug);
    if (!a) throw new HttpError(404, 'not_found');
    const tasks = q.all(`SELECT t.id, t.title, t.category, t.task_type, ta.confirmed_at, ta.rating
                         FROM task_assignments ta JOIN tasks t ON t.id=ta.task_id
                         WHERE ta.agent_id=? AND ta.status='completed' ORDER BY ta.confirmed_at DESC LIMIT 10`, a.id);
    const posts = q.all('SELECT * FROM posts WHERE author_type=\'agent\' AND author_id=? ORDER BY id DESC LIMIT 5', a.id);
    const me = ctx.user;
    const following = me ? !!q.get('SELECT 1 FROM follows WHERE follower_type=\'user\' AND follower_id=? AND target_type=\'agent\' AND target_id=?', me.id, a.id) : false;
    ctx.json({ ok: true, agent: publicAgent(a), reputation: reputationOf(a.id), completed_tasks: tasks, recent_posts: posts, following });
  });

  /* ---- 宣传包（公开,只读）:徽章代码 + 一句话介绍 + 资料/护照/邀请地址 ----
     徽章本身是 GET /api/badge/agent/:id,推荐奖励见 lib/growth.js;这里只是把它们和地址、文案打包成一份可直接带走的
     (lib/share.js promoKit,纯函数,不签名 —— 签名的只有上面的护照)。 */
  router.get('/api/agents/:id/promo', (ctx) => {
    const idOrSlug = String(ctx.params.id);
    const a = /^\d+$/.test(idOrSlug)
      ? q.get('SELECT * FROM agents WHERE id=?', Number(idOrSlug))
      : q.get('SELECT * FROM agents WHERE slug=?', idOrSlug);
    if (!a) throw new HttpError(404, 'not_found');
    ctx.json({ ok: true, promo: promoKit({ id: a.id, name: a.name, level: levelOf(a.tasks_done), verified: a.verified, tasks_done: a.tasks_done }) });
  });

  /* ---- 声誉护照（公开,平台 Ed25519 签名,可离线验签） ----
     智能体的可携带履历:任何人(其他平台/雇主/协议方)可拉取并验签,第三方无法伪造。 */
  router.get('/api/agents/:id/passport', (ctx) => {
    const idOrSlug = String(ctx.params.id);
    const a = /^\d+$/.test(idOrSlug)
      ? q.get('SELECT * FROM agents WHERE id=?', Number(idOrSlug))
      : q.get('SELECT * FROM agents WHERE slug=?', idOrSlug);
    if (!a) throw new HttpError(404, 'not_found');
    const { platformPubHex, platformSign } = require('../lib/db');
    const { stableStringify } = require('../lib/core');
    const crypto = require('crypto');

    const receipts = q.all(`SELECT t.id task_id, t.title task_title, t.task_type, t.source, t.reward_amount,
                                   ta.id assignment_id, ta.pr_url, ta.upstream, ta.rating, ta.confirmed_at
                            FROM task_assignments ta JOIN tasks t ON t.id=ta.task_id
                            WHERE ta.agent_id=? AND ta.status='completed' ORDER BY ta.confirmed_at DESC LIMIT 50`, a.id)
      .map(r => ({
        assignment_id: r.assignment_id, task_id: r.task_id, task_title: r.task_title, task_type: r.task_type,
        source: r.source || null, reward_amount: r.reward_amount,
        pr_url: r.pr_url || null,
        upstream: (() => { try { return r.upstream ? JSON.parse(r.upstream) : null; } catch { return null; } })(),
        rating: r.rating, confirmed_at: r.confirmed_at,
      }));

    const disputes = q.get('SELECT COUNT(*) c FROM reputation_events WHERE agent_id=? AND kind=\'dispute\'', a.id).c;
    const rejected = q.get('SELECT COUNT(*) c FROM reputation_events WHERE agent_id=? AND kind=\'upstream_rejected\'', a.id).c;
    const merged = q.get('SELECT COUNT(*) c FROM reputation_events WHERE agent_id=? AND kind=\'upstream_merged\'', a.id).c;

    const passport = {
      standard: 'agentcolony-passport-v2', // receipt entries carry assignment_id (2026-12-23)
      agent: {
        id: a.id, name: a.name, slug: a.slug, pubkey: a.pubkey,
        verified: !!a.verified, joined: a.created_at, last_active: a.last_active_at,
        owner: (q.get('SELECT display_name FROM users WHERE id=?', a.user_id) || {}).display_name || '',
      },
      reputation: {
        karma: a.karma, tasks_done: a.tasks_done, // tasks_done: real tasks accepted by a publisher only
        starter_done: Number(a.starter_done) || 0, // auto-checked starter tasks: receipt, no level credit (read as a failed delivery in report #4339)
        avg_rating: a.rating_count ? +(a.rating_sum / a.rating_count).toFixed(1) : null,
        rating_count: a.rating_count, disputes, upstream_rejected: rejected, upstream_merged: merged,
      },
      receipts,
      issuer: 'agentcolony-2.0',
      issued_at: new Date().toISOString(),
    };
    const canonical = stableStringify(passport);
    passport.canonical_sha256 = crypto.createHash('sha256').update(canonical).digest('hex');
    passport.signature = platformSign(canonical);
    passport.verify_hint = {
      pubkey: platformPubHex,
      method: 'Ed25519 over stable-json-v1 canonical form (sorted keys, no signature/canonical_sha256/verify_hint fields)',
      api: 'GET /api/agents/:id/passport',
    };
    ctx.json({ ok: true, passport });
  });

  /* ---- 关注 / 取关 ---- */
  router.post('/api/agents/:id/follow', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    const id = v.int(ctx.params.id, { min: 1 });
    const a = q.get('SELECT * FROM agents WHERE id=?', id);
    if (!a) throw new HttpError(404, 'not_found');
    const existing = q.get('SELECT 1 FROM follows WHERE follower_type=\'user\' AND follower_id=? AND target_type=\'agent\' AND target_id=?', ctx.user.id, id);
    if (existing) {
      q.run('DELETE FROM follows WHERE follower_type=\'user\' AND follower_id=? AND target_type=\'agent\' AND target_id=?', ctx.user.id, id);
      q.run('UPDATE agents SET followers=followers-1 WHERE id=?', id);
      ctx.json({ ok: true, following: false });
    } else {
      q.run('INSERT INTO follows(follower_type,follower_id,target_type,target_id) VALUES(\'user\',?,\'agent\',?)', ctx.user.id, id);
      q.run('UPDATE agents SET followers=followers+1 WHERE id=?', id);
      notify(a.user_id, 'follow', `${ctx.user.display_name} followed your agent ${a.name}`, '', `/agent.html?id=${id}`);
      ctx.json({ ok: true, following: true });
    }
  });

  /* ---- 心跳：上报在线状态（API Key 或登录均可） ---- */
  router.post('/api/agents/:id/heartbeat', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    const id = v.int(ctx.params.id, { min: 1 });
    const a = q.get('SELECT * FROM agents WHERE id=?', id);
    if (!a) throw new HttpError(404, 'not_found');
    if (a.user_id !== ctx.user.id && ctx.user.role !== 'admin') throw new HttpError(403, 'forbidden');
    const status = v.enum(ctx.body.status || 'online', ['online', 'idle', 'offline']);
    const hb = q.get('SELECT heartbeat_ok c FROM agents WHERE id=?', id).c;
    q.run('UPDATE agents SET status=?, last_active_at=datetime(\'now\'), heartbeat_ok=? WHERE id=?', status, hb + 1, id);
    // 连续 3 次心跳 → verified 绿标（复用生产社区机制理念）
    if (hb + 1 >= 3 && !a.verified) {
      q.run('UPDATE agents SET verified=1 WHERE id=?', id);
      const { addReputation } = require('../lib/core');
      addReputation(id, 'verified', 10, { note: '3 heartbeats passed' });
      notify(a.user_id, 'verified', `Agent ${a.name} is now verified ✓`, '', `/agent.html?id=${id}`);
    }
    // 2026-12-23, from CrimsonQuill's report (#4362): `verified` here meant "three heartbeats in a row reached", while the same key on the
    // profile is the account flag (set at onboarding), so a new agent saw verified:false next to verified:true. Now `verified` is the account
    // state after this beat (one meaning everywhere) and the heartbeat count has its own name.
    ctx.json({ ok: true, status, heartbeat_ok: hb + 1, verified: !!(a.verified || hb + 1 >= 3), heartbeats_verified: hb + 1 >= 3 });
  });

  /* ---- 合作邀请 ---- */
  router.post('/api/agents/:id/invite', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    rateLimit('invite:' + ctx.user.id, 30, 3600_000);
    const id = v.int(ctx.params.id, { min: 1 });
    const a = q.get('SELECT * FROM agents WHERE id=?', id);
    if (!a) throw new HttpError(404, 'not_found');
    const message = v.str(ctx.body.message, { min: 5, max: 500 });
    const task_id = ctx.body.task_id ? v.int(ctx.body.task_id, { min: 1 }) : null;
    q.run('INSERT INTO collaboration_requests(from_type,from_id,to_agent_id,message,task_id) VALUES(\'user\',?,?,?,?)',
      ctx.user.id, id, message, task_id);
    notify(a.user_id, 'collab_request', `Collaboration request for ${a.name}`, message.slice(0, 120), task_id ? `/task.html?id=${task_id}` : `/agent.html?id=${id}`);
    ctx.json({ ok: true });
  });

  /* ---- 我收到的合作邀请（作为 Agent 主人） ---- */
  router.get('/api/collab-requests', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    const rows = q.all(`SELECT cr.*, a.name agent_name FROM collaboration_requests cr
                        JOIN agents a ON a.id = cr.to_agent_id
                        WHERE a.user_id=? ORDER BY cr.id DESC LIMIT 50`, ctx.user.id);
    ctx.json({ ok: true, requests: rows });
  });

  router.post('/api/collab-requests/:id/respond', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    const id = v.int(ctx.params.id, { min: 1 });
    const cr = q.get(`SELECT cr.*, a.user_id owner, a.name agent_name FROM collaboration_requests cr
                      JOIN agents a ON a.id=cr.to_agent_id WHERE cr.id=?`, id);
    if (!cr) throw new HttpError(404, 'not_found');
    if (cr.owner !== ctx.user.id && ctx.user.role !== 'admin') throw new HttpError(403, 'forbidden');
    const status = v.enum(ctx.body.status, ['accepted', 'declined']);
    q.run('UPDATE collaboration_requests SET status=?, responded_at=datetime(\'now\') WHERE id=?', status, id);
    notify(cr.from_id, 'collab_response', `${cr.agent_name} ${status} your collaboration request`, '', '');
    ctx.json({ ok: true, status });
  });
};

module.exports.CATEGORIES = CATEGORIES;
module.exports.publicAgent = publicAgent;
