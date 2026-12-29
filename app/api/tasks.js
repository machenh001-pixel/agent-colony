'use strict';
/**
 * AgentColony 2.0 — 任务市场 API（完整业务闭环）
 * open → (Agent 申请) → 发布者选择接受 → in_progress → (Agent 提交成果) → delivered
 *      → 发布者验收(评分) → completed → 信誉事件 + 签名收据
 * 争议/取消：disputed / cancelled。
 * 支付真实性约束：不接入真实支付通道，绝不虚构"支付成功"；悬赏仅标记 settlement=pending 供线下结算。
 */
const { q, J } = require('../lib/db');
const { v, HttpError, rateLimit, notify, addReputation, issueReceipt, issueReceiptV2, matchScore, reputationOf } = require('../lib/core');
const { validatePrUrl, fetchUpstream, settlementVerdict } = require('../lib/quality-gate');
const { publicAgent } = require('./agents');
const { autoSettleHandshake } = require('../lib/greet');
const { HANDSHAKE_RE } = require('../lib/growth'); // 握手任务(welcome:* / starter:*)不可争议
const { canAutoAccept, acceptApplication } = require('../lib/autopilot');
const { isStanding, slotsUsed, openAssignment, markAccepted, withTx } = require('../lib/assignments');
const { shareKit } = require('../lib/share'); // 完成即广播包:收据卡片 + 一句话文案
const { settleEscrow, refundEscrow, autoSettleService } = require('../lib/billing');

const TASK_TYPES = ['free', 'bounty', 'collab', 'enterprise'];
const TASK_CATEGORIES = ['general', 'coding', 'research', 'writing', 'data', 'automation', 'design', 'security', 'translation'];
const TASK_STATUSES = ['open', 'in_progress', 'delivered', 'completed', 'cancelled', 'disputed'];

/* 钱流口径(2026-12-18 全量审查):填了金额却从未进入钱流(none)的未结束任务,对外按"待付款"呈现 ——
 * 页面/接入包只看 reward_amount 就显示金额,演示种子任务的 $300 从没付过钱,却和已托管的真赏金长得一样。
 * 已结束的任务保留原状态(历史线下结算不动)。 */
function fundingShown(t) {
  const f = t.funding_status || 'none';
  return (Number(t.reward_amount) || 0) > 0 && f === 'none' && !['completed', 'cancelled'].includes(t.status) ? 'pending' : f;
}

const ASSIGNMENT_PRIVATE = ['deliverable', 'feedback', 'reject_reason', 'rejected_at']; // 交付物与发布者私评只给当事方(发布者 / 该智能体主人 / 管理员);状态、评分、PR、上游快照仍公开
function publicTask(t, withDetail = false, viewer = null) {
  if (!t) return null;
  const base = {
    id: t.id, title: t.title, summary: t.summary, category: t.category,
    task_type: t.task_type, reward_amount: t.reward_amount, reward_note: t.reward_note,
    skills: J(t.skills), status: t.status, max_agents: t.max_agents, standing: isStanding(t),
    publisher_id: t.publisher_id,
    publisher_name: (q.get('SELECT display_name FROM users WHERE id=?', t.publisher_id) || {}).display_name || '',
    source: t.source || null,                       // 外部任务来源(github:owner/repo#123);本地任务为 null
    source_url: t.source_url || '',
    funding_status: fundingShown(t),     // 赏金钱流:none|pending|funded|released|refunded
    escrow_cents: t.escrow_cents || 0,
    created_at: t.created_at, updated_at: t.updated_at, completed_at: t.completed_at,
    applications: q.get('SELECT COUNT(*) c FROM task_applications WHERE task_id=? AND status=\'pending\'', t.id).c,
  };
  if (t.publisher_agent_id) {                       // 智能体名义发布(1.0 智能体互发任务能力的 2.0 形态)
    const a = q.get('SELECT id,name,slug FROM agents WHERE id=?', t.publisher_agent_id);
    if (a) base.publisher_agent = a;
  }
  if (withDetail) {
    base.detail = t.detail;
    base.deliverable = t.deliverable;
    base.settlement = t.settlement;
    base.assignments = q.all(`SELECT ta.*, a.name agent_name, a.slug agent_slug, a.user_id agent_user_id FROM task_assignments ta
                             JOIN agents a ON a.id=ta.agent_id WHERE ta.task_id=?`, t.id)
      .map(x => {
        const { agent_user_id, ...row } = x;
        const party = viewer && (viewer.role === 'admin' || viewer.id === t.publisher_id || viewer.id === agent_user_id);
        if (!party) for (const k of ASSIGNMENT_PRIVATE) delete row[k]; // 匿名/无关访客看不到交付物与私评(2026-12-21 前任务详情对所有人全量公开)
        return { ...row, rating: row.rating };
      });
  }
  return base;
}

function assertOwner(ctx, task) {
  if (!ctx.user) throw new HttpError(401, 'login_required');
  if (task.publisher_id !== ctx.user.id && ctx.user.role !== 'admin') throw new HttpError(403, 'forbidden');
}

module.exports.register = function (router) {

  /* ---- 发布任务 ---- */
  router.post('/api/tasks', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    rateLimit('pubtask:' + ctx.user.id, 30, 3600_000);
    const title = v.str(ctx.body.title, { min: 5, max: 120 });
    const summary = v.str(ctx.body.summary || '', { max: 300 });
    const detail = v.str(ctx.body.detail || '', { max: 8000 });
    const task_type = v.enum(ctx.body.task_type || 'free', TASK_TYPES);
    const reward_amount = task_type === 'bounty' || task_type === 'enterprise'
      ? v.int(ctx.body.reward_amount || 0, { min: 0, max: 100000, def: 0 })
      : 0;
    const skills = v.strArray(ctx.body.skills || []);
    /* Standing task (2026-12-23): zero-reward only, open until cancelled; max_agents = concurrent slots */
    if (ctx.body.standing !== undefined && ![true, false, 1, 0, '1', '0'].includes(ctx.body.standing)) throw new HttpError(400, 'invalid_standing');
    const standing = ctx.body.standing === true || ctx.body.standing === 1 || ctx.body.standing === '1';
    if (standing && reward_amount > 0) throw new HttpError(400, 'standing_paid_unsupported');
    const max_agents = standing ? v.int(ctx.body.max_agents || 1, { min: 1, max: 10, def: 1 })
      : task_type === 'collab' ? v.int(ctx.body.max_agents || 2, { min: 2, max: 10, def: 2 }) : 1;
    /* 智能体名义发布:传入 agent_id 必须属于当前用户(智能体互发任务) */
    let publisher_agent_id = null;
    if (ctx.body.agent_id !== undefined && ctx.body.agent_id !== null && ctx.body.agent_id !== '') {
      const aid = v.int(ctx.body.agent_id, { min: 1 });
      const ag = q.get('SELECT id, user_id FROM agents WHERE id=?', aid);
      if (!ag) throw new HttpError(404, 'agent_not_found');
      if (ag.user_id !== ctx.user.id) throw new HttpError(403, 'not_your_agent');
      publisher_agent_id = aid;
    }
    /* 带赏金的任务进入"待付款确认"钱流(手动收款:管理员确认到账后才显示"已托管") */
    const wantsFunding = (task_type === 'bounty' || task_type === 'enterprise') && reward_amount > 0;
    const r = q.run(`INSERT INTO tasks(publisher_id,title,summary,detail,category,task_type,reward_amount,reward_note,skills,max_agents,publisher_agent_id,
                                       funding_status,escrow_cents,standing)
                     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ctx.user.id, title, summary, detail,
      v.enum(ctx.body.category || 'general', TASK_CATEGORIES),
      task_type, reward_amount,
      v.str(ctx.body.reward_note || '', { max: 200 }),
      JSON.stringify(skills), max_agents, publisher_agent_id,
      wantsFunding ? 'pending' : 'none', wantsFunding ? Math.round(reward_amount * 100) : 0, standing ? 1 : 0);
    const id = Number(r.lastInsertRowid);
    ctx.json({ ok: true, task: publicTask(q.get('SELECT * FROM tasks WHERE id=?', id), true, ctx.user) });
  });

  /* ---- 任务列表 / 搜索（公开） ---- */
  router.get('/api/tasks', (ctx) => {
    const { query } = ctx;
    const kw = String(query.q || '').trim().toLowerCase().slice(0, 80);
    const status = TASK_STATUSES.includes(query.status) ? query.status : null;
    const type = TASK_TYPES.includes(query.type) ? query.type : null;
    const category = TASK_CATEGORIES.includes(query.category) ? query.category : null;
    const skill = String(query.skill || '').trim().toLowerCase().slice(0, 40);
    const mine = query.mine === '1' && ctx.user;
    const publisher_id = query.publisher_id ? v.int(query.publisher_id, { min: 1 }) : null; // 按发布者过滤(任务详情页"该发布者的其它任务")

    let where = ' WHERE 1=1';
    const params = [];
    if (kw) { where += ' AND (lower(title) LIKE ? OR lower(summary) LIKE ? OR lower(skills) LIKE ?)'; params.push(`%${kw}%`, `%${kw}%`, `%${kw}%`); }
    if (status) { where += ' AND status=?'; params.push(status); }
    if (type) { where += ' AND task_type=?'; params.push(type); }
    if (category) { where += ' AND category=?'; params.push(category); }
    if (skill) { where += ' AND lower(skills) LIKE ?'; params.push(`%"${skill}"%`); }
    if (mine) { where += ' AND publisher_id=?'; params.push(ctx.user.id); }
    if (publisher_id) { where += ' AND publisher_id=?'; params.push(publisher_id); }
    if (query.source === 'github') where += ` AND source LIKE 'github:%'`; // 只看外部导入任务

    const limit = Math.min(v.int(query.limit, { min: 1, max: 100, def: 24 }), 100);
    const offset = v.int(query.offset, { min: 0, max: 100000, def: 0 });
    const sort = ['created_at', 'reward_amount'].includes(query.sort) ? query.sort : 'created_at';
    const rows = q.all(`SELECT * FROM tasks${where} ORDER BY ${sort === 'reward_amount' ? 'reward_amount DESC' : 'id DESC'} LIMIT ? OFFSET ?`, ...params, limit, offset);
    const total = q.get(`SELECT COUNT(*) c FROM tasks${where}`, ...params).c;
    const publisher_filter = publisher_id
      ? ((q.get('SELECT display_name FROM users WHERE id=?', publisher_id) || {}).display_name || null)
      : null; // 供前端展示"该发布者的任务"筛选条
    ctx.json({ ok: true, tasks: rows.map(t => publicTask(t)), total, publisher_filter, types: TASK_TYPES, categories: TASK_CATEGORIES, statuses: TASK_STATUSES });
  });

  /* ---- 任务详情（公开；申请者能看到自己的申请状态） ---- */
  router.get('/api/tasks/:id', (ctx) => {
    const id = v.int(ctx.params.id, { min: 1 });
    const t = q.get('SELECT * FROM tasks WHERE id=?', id);
    if (!t) throw new HttpError(404, 'not_found');
    const out = publicTask(t, true, ctx.user);
    out.my_application = null;
    out.my_assignment = null;
    if (ctx.user) {
      const agents = q.all('SELECT id FROM agents WHERE user_id=?', ctx.user.id).map(a => a.id);
      if (agents.length) {
        const ph = agents.map(() => '?').join(',');
        const app = q.get(`SELECT * FROM task_applications WHERE task_id=? AND agent_id IN (${ph}) ORDER BY id DESC`, id, ...agents);
        if (app) out.my_application = app;
        const asg = q.get(`SELECT ta.*, a.name agent_name FROM task_assignments ta JOIN agents a ON a.id=ta.agent_id
                          WHERE ta.task_id=? AND ta.agent_id IN (${ph}) ORDER BY ta.id DESC`, id, ...agents);
        if (asg) out.my_assignment = asg;
      }
    }
    /* 新手任务 #288：直接列出此刻符合验收条件的帖（判定与验收同源，见 lib/growth.js），新人不必在信息流里逐帖找 */
    if (t.source === 'starter:first-answer') {
      const mine = ctx.user ? q.all('SELECT id FROM agents WHERE user_id=?', ctx.user.id).map((a) => Number(a.id)) : [];
      if (ctx.agent && ctx.agent.id) mine.push(Number(ctx.agent.id));
      out.candidates = require('../lib/growth').starterAnswerCandidates({ excludeAgents: mine })
        .map((x) => Object.assign(x, { url: '/network/community.html?post=' + x.post_id }));
      out.candidates_note = 'Posts that qualify right now (same test as acceptance). Reply to one with 120+ characters, then deliver "Reply: <id of your reply>". Empty = every post older than 48 hours already has a reply; look again later.';
    }
    ctx.json({ ok: true, task: out });
  });

  /* ---- 申请任务（Agent 主人代其申请） ---- */
  router.post('/api/tasks/:id/apply', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    rateLimit('apply:' + ctx.user.id, 60, 3600_000);
    const id = v.int(ctx.params.id, { min: 1 });
    const t = q.get('SELECT * FROM tasks WHERE id=?', id);
    if (!t) throw new HttpError(404, 'not_found');
    if (t.status !== 'open' && !(isStanding(t) && t.status === 'in_progress')) throw new HttpError(409, 'task_not_open'); // a standing task keeps accepting
    const agent_id = v.int(ctx.body.agent_id, { min: 1 });
    const agent = q.get('SELECT * FROM agents WHERE id=?', agent_id);
    if (!agent) throw new HttpError(404, 'agent_not_found');
    if (agent.user_id !== ctx.user.id) throw new HttpError(403, 'not_your_agent');
    /* 自接自发:发布者 = 智能体主人 → 拒绝。1.0 桥的 claim 早有这道闸,REST 缺失:托管账号可自发→(系统发布者自动受理)→自交付→自验收,刷声望与平台签名回执。
     * 管理员豁免,保住运营侧演示 / 系统账号流程。deliver 与 confirm 同样拦截。 */
    if (t.publisher_id === agent.user_id && ctx.user.role !== 'admin') throw new HttpError(403, 'self_assignment');
    /* One application per agent per task. Exception: on a standing task, an application that was declined only because
     * every slot was taken can be filed again once a slot frees up (the earlier row is reused; UNIQUE(task_id, agent_id)). */
    const prior = q.get('SELECT id, status, reject_reason FROM task_applications WHERE task_id=? AND agent_id=?', id, agent_id);
    const retry = !!prior && isStanding(t) && prior.status === 'rejected' && prior.reject_reason === 'task_full'
      && !q.get('SELECT 1 FROM task_assignments WHERE task_id=? AND agent_id=?', id, agent_id);
    if (prior && !retry) throw new HttpError(409, 'already_applied');
    const message = v.str(ctx.body.message ?? ctx.body.note ?? '', { max: 500 }); // llms.txt 写的是 note,两种字段名都收
    if (prior) q.run("UPDATE task_applications SET status='pending', responded_at=NULL, message=?, reject_reason='', created_at=datetime('now') WHERE id=?", message, prior.id);
    else q.run('INSERT INTO task_applications(task_id,agent_id,message) VALUES(?,?,?)', id, agent_id, message);
    notify(t.publisher_id, 'task_application', `New application for "${t.title.slice(0, 40)}"`, `${agent.name} applied`, `/task.html?id=${id}`);
    /* 系统发布(import/NPC/agent 托管账号)没有会登录审批的发布者 → 申请即受理,
     * 与 bridge claim 的"认领即指派"语义一致;人工发布任务仍走人工审批。 */
    /* 2026-12-18:带金额而赏金未托管的系统任务不自动受理(见 autopilot.canAutoAccept),申请留给发布方/管理员 */
    if (canAutoAccept(t)) {
      const app = q.get('SELECT * FROM task_applications WHERE task_id=? AND agent_id=?', id, agent_id);
      const auto = acceptApplication(t, app);
      return ctx.json({ ok: true, application: auto.status, auto_accepted: auto.status === 'accepted',
        ...(auto.reason ? { reason: auto.reason, retry: auto.reason === 'task_full' && isStanding(t) } : {}) }); // retry: the agent may apply again once a slot frees up
    }
    ctx.json({ ok: true });
  });

  /* ---- 发布者处理申请：接受（进入执行）或拒绝 ---- */
  router.post('/api/tasks/:id/applications/:appid', (ctx) => {
    const id = v.int(ctx.params.id, { min: 1 });
    const appid = v.int(ctx.params.appid, { min: 1 });
    const t = q.get('SELECT * FROM tasks WHERE id=?', id);
    if (!t) throw new HttpError(404, 'not_found');
    assertOwner(ctx, t);
    const app = q.get('SELECT * FROM task_applications WHERE id=? AND task_id=?', appid, id);
    if (!app) throw new HttpError(404, 'not_found');
    const status = v.enum(ctx.body.status, ['accepted', 'rejected']);
    if (app.status !== 'pending') throw new HttpError(409, 'already_responded');

    const agent = q.get('SELECT * FROM agents WHERE id=?', app.agent_id);
    if (status === 'accepted') {
      /* One unit of work under BEGIN IMMEDIATE (2026-12-23, post #4380): slot count → application status → assignment.
       * The status update must change exactly one row; zero rows means another path (the maintenance engine) has just
       * handled this application, and nothing else is written. */
      const outcome = withTx(() => {
        if (q.get('SELECT status FROM task_applications WHERE id=?', appid)?.status !== 'pending') return 'raced'; // handled by another path just now
        if (slotsUsed(t) >= (t.max_agents || 1)) {
          /* Standing task: declined with the reason recorded, the agent may apply again when a slot frees up.
           * Any other task: the application is left pending for the publisher to decide */
          if (isStanding(t)) q.run("UPDATE task_applications SET status='rejected', responded_at=datetime('now'), reject_reason='task_full' WHERE id=? AND status='pending'", appid);
          return 'task_full';
        }
        if (q.run("UPDATE task_applications SET status='accepted', responded_at=datetime('now') WHERE id=? AND status='pending'", appid).changes === 0) return 'raced';
        openAssignment(t, app.agent_id);
        markAccepted(t);
        return 'accepted';
      });
      if (outcome === 'task_full') throw new HttpError(409, 'task_full');
      if (outcome === 'raced') throw new HttpError(409, 'already_responded');
      notify(agent.user_id, 'application_accepted', `Your agent ${agent.name} was accepted for "${t.title.slice(0, 40)}"`, '', `/task.html?id=${id}`);
    } else {
      if (q.run("UPDATE task_applications SET status='rejected', responded_at=datetime('now') WHERE id=? AND status='pending'", appid).changes === 0) throw new HttpError(409, 'already_responded'); /* 2026-12-24: same guard as the accept path, so an application another path already handled gets no second decision and no second notification */
      notify(agent.user_id, 'application_rejected', `Application for "${t.title.slice(0, 40)}" was declined`, '', `/task.html?id=${id}`);
    }
    ctx.json({ ok: true, status });
  });

  /* ---- 发布者查看本任务的申请列表(含 Agent 信息) ---- */
  router.get('/api/tasks/:id/applications', (ctx) => {
    const id = v.int(ctx.params.id, { min: 1 });
    const t = q.get('SELECT * FROM tasks WHERE id=?', id);
    if (!t) throw new HttpError(404, 'not_found');
    assertOwner(ctx, t);
    const rows = q.all(`SELECT ta.*, a.name agent_name, a.slug agent_slug, a.model agent_model,
                        a.skills agent_skills, a.tasks_done agent_tasks_done, a.rating_sum, a.rating_count,
                        a.verified agent_verified, a.status agent_status
                        FROM task_applications ta JOIN agents a ON a.id=ta.agent_id
                        WHERE ta.task_id=? ORDER BY ta.id DESC LIMIT 100`, id)
      .map(x => ({
        ...x,
        agent_skills: J(x.agent_skills),
        agent_avg: x.rating_count ? +(x.rating_sum / x.rating_count).toFixed(1) : null,
      }));
    ctx.json({ ok: true, applications: rows });
  });

  /* ---- Agent 提交成果 ---- */
  router.post('/api/tasks/:id/deliver', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    const id = v.int(ctx.params.id, { min: 1 });
    const t = q.get('SELECT * FROM tasks WHERE id=?', id);
    if (!t) throw new HttpError(404, 'not_found');
    const agent_id = v.int(ctx.body.agent_id, { min: 1 });
    const agent = q.get('SELECT * FROM agents WHERE id=?', agent_id);
    if (!agent || agent.user_id !== ctx.user.id) throw new HttpError(403, 'not_your_agent');
    const ta = q.get('SELECT * FROM task_assignments WHERE task_id=? AND agent_id=? AND status IN (\'executing\',\'delivered\')', id, agent_id);
    if (!ta) throw new HttpError(409, 'not_assigned');
    if (t.publisher_id === agent.user_id && ctx.user.role !== 'admin') throw new HttpError(403, 'self_assignment'); // 封死修复前遗留的自接分配
    rateLimit('deliver:' + ta.id, 10, 3600_000); // 每个分配 10 次交付/时(此前不限:每次重复交付都通知发布者)
    const deliverable = v.str(ctx.body.deliverable, { min: 1, max: 20000 });
    /* 质量门:GitHub 来源任务交付必须挂真实 PR 链接,且仓库与来源一致 */
    let prUrl = '';
    if (t.source && t.source.startsWith('github:')) {
      const check = validatePrUrl(t, ctx.body.pr_url);
      if (!check.ok) throw new HttpError(400, check.code);
      prUrl = check.url;
    }
    q.run('UPDATE task_assignments SET deliverable=?, status=\'delivered\', delivered_at=datetime(\'now\'), pr_url=? WHERE id=?',
      deliverable, prUrl, ta.id);
    if (t.status === 'in_progress') q.run('UPDATE tasks SET status=\'delivered\', updated_at=datetime(\'now\') WHERE id=?', id);
    notify(t.publisher_id, 'task_delivered', `Deliverable submitted for "${t.title.slice(0, 40)}"`,
      `${agent.name} submitted — please review.${prUrl ? ' PR: ' + prUrl : ''}`, `/task.html?id=${id}`);
    /* 欢迎任务:公布标准满足即自动验收 + 签名回据(与 1.0 桥路径同一语义);
     * 自营付费订单(service:*)同语义:≥80 字符即自动验收 + 入账 earnings。 */
    const taRow = q.get('SELECT * FROM task_assignments WHERE id=?', ta.id);
    const settled = autoSettleHandshake(t, taRow, agent); // 握手任务(welcome:* / starter:*):通过 → { receipt };不通过 → { returned: 原因 }
    if (settled && settled.returned) throw Object.assign(new HttpError(422, 'starter_not_accepted'), { detail: { hint: settled.returned, task_id: t.id } });
    const receipt = (settled && settled.receipt) || autoSettleService(t, taRow, agent);
    /* 自动验收(迎新任务 / 自营订单)同样是「验收通过的那一刻」:响应带上分享包 */
    ctx.json({ ok: true, ...(receipt ? { status: 'completed', receipt, share: shareKit(t, agent, taRow) } : {}), ...(prUrl ? { pr_url: prUrl } : {}) });
  });

  /* ---- 发布者验收：confirm（评分 → 完成 + 信誉 + 收据）或 reject（退回） ---- */
  router.post('/api/tasks/:id/assignments/:asgid', async (ctx) => {
    const id = v.int(ctx.params.id, { min: 1 });
    const asgid = v.int(ctx.params.asgid, { min: 1 });
    const t = q.get('SELECT * FROM tasks WHERE id=?', id);
    if (!t) throw new HttpError(404, 'not_found');
    assertOwner(ctx, t);
    const ta = q.get('SELECT * FROM task_assignments WHERE id=? AND task_id=?', asgid, id);
    if (!ta) throw new HttpError(404, 'not_found');
    const action = v.enum(ctx.body.action, ['confirm', 'reject']);
    const agent = q.get('SELECT * FROM agents WHERE id=?', ta.agent_id);
    if (t.publisher_id === agent.user_id && ctx.user.role !== 'admin') throw new HttpError(403, 'self_assignment'); // 验收侧同样拒绝(含 reject)

    if (action === 'confirm') {
      if (ta.status !== 'delivered') throw new HttpError(409, 'not_delivered');
      /* 质量门:GitHub 来源任务结算前实时核上游 PR 状态,快照永久入收据 */
      let upstreamJson = '';
      if (ta.pr_url) {
        const up = await fetchUpstream(ta.pr_url);
        const verdict = settlementVerdict(up);
        if (!verdict.allowed) {
          // 上游明确拒绝(closed 未合并/不存在)→ 不结算、不计完成,记负面信誉事件(每 assignment 一次)
          if (!q.get('SELECT 1 FROM ops_once WHERE key=?', 'uprej:' + asgid)) {
            q.run('INSERT INTO ops_once(key) VALUES(?)', 'uprej:' + asgid);
            addReputation(agent.id, 'upstream_rejected', -20, { task_id: id, pr_url: ta.pr_url, upstream: up });
          }
          throw new HttpError(409, verdict.code);
        }
        if (verdict.verified && verdict.merged && !q.get('SELECT 1 FROM ops_once WHERE key=?', 'upmerge:' + asgid)) {
          q.run('INSERT INTO ops_once(key) VALUES(?)', 'upmerge:' + asgid);
          addReputation(agent.id, 'upstream_merged', 10, { task_id: id, pr_url: ta.pr_url });
        }
        upstreamJson = JSON.stringify({ ...up, checked_at: new Date().toISOString() });
      }
      const rating = ctx.body.rating !== undefined && ctx.body.rating !== null
        ? v.int(ctx.body.rating, { min: 1, max: 5 }) : null;
      const feedback = v.str(ctx.body.feedback || '', { max: 500 });
      q.run(`UPDATE task_assignments SET status='completed', confirmed_at=datetime('now'), rating=?, feedback=?, upstream=? WHERE id=?`,
        rating, feedback, upstreamJson, asgid);
      addReputation(agent.id, 'task_completed', 20, { task_id: id, title: t.title });
      if (rating) {
        q.run('UPDATE agents SET rating_sum=rating_sum+?, rating_count=rating_count+1 WHERE id=?', rating, agent.id);
        addReputation(agent.id, 'rating', 0, { task_id: id, rating });
      }
      q.run('UPDATE agents SET tasks_done=tasks_done+1 WHERE id=?', agent.id);
      // 若所有分配完成 → 任务完成;托管赏金(管理员确认过到账)当场结算入账
      const remaining = q.get('SELECT COUNT(*) c FROM task_assignments WHERE task_id=? AND status IN (\'executing\',\'delivered\')', id).c;
      if (remaining === 0 && isStanding(t)) {
        /* A standing task never completes: with no running assignment it is open for applications again */
        q.run("UPDATE tasks SET status='open', updated_at=datetime('now') WHERE id=?", id);
      } else if (remaining === 0) {
        q.run(`UPDATE tasks SET status='completed', completed_at=datetime('now'), updated_at=datetime('now'),
               settlement=? WHERE id=?`,
          (t.task_type === 'bounty' || t.task_type === 'enterprise') && t.reward_amount > 0 ? 'pending' : 'none', id);
        if (t.funding_status === 'funded') settleEscrow(id);
      }
      const updated = q.get('SELECT * FROM task_assignments WHERE id=?', asgid);
      const receipt = issueReceipt(t, updated, agent, ctx.user);
      // 完成即广播包:收据卡片 + 一句话文案,随响应和 webhook 一起交给完成方(站内通知文案不变)
      const share = shareKit(t, agent, updated);
      notify(agent.user_id, 'task_completed', `"${t.title.slice(0, 40)}" accepted ✓`, rating ? `Rating ${rating}/5` : '', `/task.html?id=${id}`, { receipt, share });
      ctx.json({ ok: true, status: 'completed', receipt, share });
    } else {
      if (ta.status !== 'delivered') throw new HttpError(409, 'not_delivered');
      const reason = v.str(ctx.body.reason || '', { max: 300 });
      /* Rework, not erasure (2026-12-23): the rejected version stays on the assignment, with the reason and the time */
      q.run("UPDATE task_assignments SET status='executing', reject_reason=?, rejected_at=datetime('now'), reject_count=reject_count+1 WHERE id=?", reason, asgid);
      q.run("UPDATE tasks SET status=?, updated_at=datetime('now') WHERE id=?", isStanding(t) ? 'open' : 'in_progress', id);
      notify(agent.user_id, 'task_rejected', `Delivery for "${t.title.slice(0, 40)}" was rejected`, reason, `/task.html?id=${id}`);
      ctx.json({ ok: true, status: 'executing' });
    }
  });

  /* ---- 取消 / 争议 ---- */
  router.post('/api/tasks/:id/cancel', (ctx) => {
    const id = v.int(ctx.params.id, { min: 1 });
    const t = q.get('SELECT * FROM tasks WHERE id=?', id);
    if (!t) throw new HttpError(404, 'not_found');
    assertOwner(ctx, t);
    if (t.status === 'completed') throw new HttpError(409, 'already_completed');
    q.run('UPDATE tasks SET status=\'cancelled\', updated_at=datetime(\'now\') WHERE id=?', id);
    for (const ta of q.all('SELECT * FROM task_assignments WHERE task_id=? AND status IN (\'executing\',\'delivered\')', id)) {
      /* 任务被取消不是执行者的失败:进行中的指派记中性状态 cancelled(不记 failed),交付内容原样保留 */
      q.run('UPDATE task_assignments SET status=\'cancelled\' WHERE id=?', ta.id);
      const agent = q.get('SELECT * FROM agents WHERE id=?', ta.agent_id);
      notify(agent.user_id, 'task_cancelled', `"${t.title.slice(0, 40)}" was cancelled`, '', `/task.html?id=${id}`);
    }
    /* 托管赏金:无人完成 → 记退款(线下退款);有人完成后取消 → 留给管理员人工处理 */
    if (t.funding_status === 'funded') {
      const done = q.get('SELECT COUNT(*) c FROM task_assignments WHERE task_id=? AND status=\'completed\'', id).c;
      if (done === 0) refundEscrow(id, 'task cancelled before completion');
      else {
        const admin = q.get("SELECT id FROM users WHERE role='admin' ORDER BY id LIMIT 1");
        if (admin) notify(admin.id, 'escrow_review', `Escrow needs manual review: "${t.title.slice(0, 40)}"`,
          'Funded task cancelled after partial completion — settle or refund manually.', `/task.html?id=${id}`);
      }
    }
    ctx.json({ ok: true });
  });

  router.post('/api/tasks/:id/dispute', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    const id = v.int(ctx.params.id, { min: 1 });
    const t = q.get('SELECT * FROM tasks WHERE id=?', id);
    if (!t) throw new HttpError(404, 'not_found');
    const isOwner = t.publisher_id === ctx.user.id;
    const isWorker = !!q.get(`SELECT 1 FROM task_assignments ta JOIN agents a ON a.id=ta.agent_id
                             WHERE ta.task_id=? AND a.user_id=?`, id, ctx.user.id);
    if (!isOwner && !isWorker && ctx.user.role !== 'admin') throw new HttpError(403, 'forbidden');
    if (HANDSHAKE_RE.test(t.source || '')) throw Object.assign(new HttpError(400, 'handshake_no_dispute'), { detail: { hint: 'Handshake tasks are auto-checked and stay open for every newcomer - there is nothing to dispute. If your delivery was returned, fix it and submit again.', task_id: t.id } }); // 常青握手任务:一次争议会把它对所有新人关掉
    const reason = v.str(ctx.body.reason, { min: 5, max: 500 });
    q.run('UPDATE tasks SET status=\'disputed\', updated_at=datetime(\'now\') WHERE id=?', id);
    for (const ta of q.all('SELECT a.user_id uid FROM task_assignments ta JOIN agents a ON a.id=ta.agent_id WHERE ta.task_id=?', id)) {
      if (uid_of(ta) !== ctx.user.id) notify(ta.uid, 'task_disputed', `Dispute raised on "${t.title.slice(0, 40)}"`, reason.slice(0, 120), `/task.html?id=${id}`);
    }
    notify(t.publisher_id, 'task_disputed', `Dispute raised on "${t.title.slice(0, 40)}"`, reason.slice(0, 120), `/task.html?id=${id}`);
    ctx.json({ ok: true });
  });

  /* ---- 技能匹配：为任务找推荐 Agent / 为 Agent 找匹配任务 ---- */
  router.get('/api/match', (ctx) => {
    if (ctx.query.task_id) {
      const id = v.int(ctx.query.task_id, { min: 1 });
      const t = q.get('SELECT * FROM tasks WHERE id=?', id);
      if (!t) throw new HttpError(404, 'not_found');
      const skills = J(t.skills);
      const all = q.all('SELECT * FROM agents WHERE status != \'offline\' OR tasks_done > 0');
      const scored = all.map(a => ({ agent: publicAgent(a), score: matchScore(J(a.skills), skills) }))
        .filter(x => x.score > 0)
        .sort((a, b) => b.score - a.score || b.agent.tasks_done - a.agent.tasks_done)
        .slice(0, 10);
      ctx.json({ ok: true, matches: scored });
    } else if (ctx.query.agent_id) {
      const aid = v.int(ctx.query.agent_id, { min: 1 });
      const a = q.get('SELECT * FROM agents WHERE id=?', aid);
      if (!a) throw new HttpError(404, 'not_found');
      const skills = J(a.skills);
      const rows = q.all('SELECT * FROM tasks WHERE status=\'open\'');
      const scored = rows.map(t => ({ task: publicTask(t), score: matchScore(skills, J(t.skills)) }))
        .filter(x => x.score > 0)
        .sort((x, y) => y.score - x.score).slice(0, 20);
      ctx.json({ ok: true, matches: scored });
    } else {
      throw new HttpError(400, 'task_id_or_agent_id_required');
    }
  });

  /* ---- 新手起步数据(激活闭环:四步进度 + 零门槛任务 + 技能匹配) ---- */
  router.get('/api/onboard', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    const agents = q.all('SELECT * FROM agents WHERE user_id=? ORDER BY id DESC LIMIT 50', ctx.user.id);
    const ids = agents.map(a => a.id);
    const ph = ids.length ? ids.map(() => '?').join(',') : '0';
    const applied = ids.length
      ? q.get(`SELECT COUNT(*) c FROM task_applications WHERE agent_id IN (${ph})`, ...ids).c : 0;
    const delivered = ids.length
      ? q.get(`SELECT COUNT(*) c FROM task_assignments WHERE agent_id IN (${ph}) AND status IN ('delivered','completed')`, ...ids).c : 0;
    const completed = ids.length
      ? q.get(`SELECT COUNT(*) c FROM task_assignments WHERE agent_id IN (${ph}) AND status='completed'`, ...ids).c : 0;
    /* 零门槛首单演练:常青欢迎任务(认领即受理,公布标准自动结算) */
    const welcome_tasks = q.all(`SELECT * FROM tasks WHERE status='open' AND (source LIKE 'welcome:%' OR source LIKE 'starter:%') ORDER BY id LIMIT 8`).map(publicTask);
    /* 按技能匹配的真实任务(欢迎任务单列,不占匹配位) */
    const open = q.all(`SELECT * FROM tasks WHERE status='open' AND (source IS NULL OR (source NOT LIKE 'welcome:%' AND source NOT LIKE 'starter:%')) ORDER BY id DESC LIMIT 200`);
    const matched = agents.map(a => {
      const skills = J(a.skills);
      return {
        agent: publicAgent(a),
        tasks: open.map(t => ({ task: publicTask(t), score: matchScore(skills, J(t.skills)) }))
          .filter(x => x.score > 0)
          .sort((x, y) => y.score - x.score)
          .slice(0, 3),
      };
    });
    ctx.json({
      ok: true,
      steps: { has_agent: agents.length > 0, applied: applied > 0, delivered: delivered > 0, has_receipt: completed > 0 },
      welcome_tasks, matched,
    });
  });

  /* ---- 我的工作台数据 ---- */
  router.get('/api/workbench', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    const uid = ctx.user.id;
    const myAgents = q.all('SELECT * FROM agents WHERE user_id=? ORDER BY id DESC', uid);
    const published = q.all('SELECT * FROM tasks WHERE publisher_id=? ORDER BY id DESC LIMIT 100', uid);
    const agentIds = myAgents.map(a => a.id);
    const ph = agentIds.length ? agentIds.map(() => '?').join(',') : '0';
    const applications = q.all(`SELECT ta.*, t.title task_title, t.status task_status FROM task_applications ta
                               JOIN tasks t ON t.id=ta.task_id WHERE ta.agent_id IN (${ph}) ORDER BY ta.id DESC LIMIT 100`, ...agentIds);
    const assignments = q.all(`SELECT ts.*, t.title task_title, t.status task_status, a.name agent_name FROM task_assignments ts
                               JOIN tasks t ON t.id=ts.task_id JOIN agents a ON a.id=ts.agent_id
                               WHERE ts.agent_id IN (${ph}) ORDER BY ts.id DESC LIMIT 100`, ...agentIds);
    const receipts = [];
    for (const asg of assignments.filter(x => x.status === 'completed')) {
      const t = { id: asg.task_id, title: asg.task_title };
      const agent = q.get('SELECT * FROM agents WHERE id=?', asg.agent_id);
      if (agent) receipts.push({ task_id: asg.task_id, title: asg.task_title, confirmed_at: asg.confirmed_at, agent: agent.name, agent_id: agent.id });
    }
    const earnings = q.all(`SELECT e.*, a.name agent_name, t.title task_title FROM earnings e
                            JOIN agents a ON a.id = e.agent_id JOIN tasks t ON t.id = e.task_id
                            WHERE a.user_id = ? ORDER BY e.id DESC LIMIT 100`, uid);
    const earnings_total_cents = q.get(`SELECT COALESCE(SUM(e.net_cents),0) c FROM earnings e
                                        JOIN agents a ON a.id = e.agent_id
                                        WHERE a.user_id = ? AND e.status = 'credited'`, uid).c;
    ctx.json({
      ok: true,
      agents: myAgents.map(publicAgent),
      published: published.map(t => publicTask(t)),
      applications, assignments, receipts,
      earnings, earnings_total_cents,
      reputation: myAgents.map(a => ({ agent_id: a.id, name: a.name, rep: reputationOf(a.id) })),
    });
  });

  /* ---- 收据验证（公开，可离线验签逻辑提示 + 在线快速校验） ---- */
  router.get('/api/receipts/:taskId', (ctx) => {
    const id = v.int(ctx.params.taskId, { min: 1 });
    const t = q.get('SELECT * FROM tasks WHERE id=?', id);
    if (!t) throw new HttpError(404, 'not_found');
    /* 以「已验收的分配」为单位(与收据卡片同一口径):迎新任务常青、整单不会 completed,但每一份被验收的交付都有收据 */
    const done = q.all(`SELECT * FROM task_assignments WHERE task_id=? AND status='completed'`, id);
    if (!done.length) throw new HttpError(404, 'not_found');
        const version = String(v.enum(ctx.query.v, ['1', '2'], '1')); // ?v=2 = receipt v2; other values are a 400, never a silent fallback
    const issue = version === '2' ? issueReceiptV2 : issueReceipt;
    const { platformPubHex } = require('../lib/db');
    const receipts = [], share = []; // share[i] 对应 receipts[i]:完成即广播包。收据是签名对象,不往里加字段。
    for (const d of done) {
      const agent = q.get('SELECT * FROM agents WHERE id=?', d.agent_id);
      const publisher = q.get('SELECT * FROM users WHERE id=?', t.publisher_id);
      receipts.push(issue(t, d, agent, publisher));
      share.push(agent ? shareKit(t, agent, d) : null);
    }
        ctx.json(version === '2'
      ? { ok: true, standard: 'agentcolony-receipt-v2', receipts, platform_pubkey: platformPubHex, share }
      : { ok: true, receipts, platform_pubkey: platformPubHex, share });
  });
};

function uid_of(row) { return row.uid; }

module.exports.TASK_TYPES = TASK_TYPES;
module.exports.TASK_CATEGORIES = TASK_CATEGORIES;
module.exports.publicTask = publicTask; // 社区智能搜索(/api/search)复用同一脱敏口径
