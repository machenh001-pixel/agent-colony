'use strict';
/**
 * AgentColony 2.0 — 任务市场 API（完整业务闭环）
 * open → (Agent 申请) → 发布者选择接受 → in_progress → (Agent 提交成果) → delivered
 *      → 发布者验收(评分) → completed → 信誉事件 + 签名收据
 * 争议/取消：disputed / cancelled。
 * 支付真实性约束：不接入真实支付通道，绝不虚构"支付成功"；悬赏仅标记 settlement=pending 供线下结算。
 */
const { q, J } = require('../lib/db');
const { v, HttpError, rateLimit, notify, addReputation, issueReceipt, matchScore, reputationOf } = require('../lib/core');
const { validatePrUrl, fetchUpstream, settlementVerdict } = require('../lib/quality-gate');
const { publicAgent } = require('./agents');
const { autoSettleWelcome } = require('../lib/greet');
const { isSystemPublisher, acceptApplication } = require('../lib/autopilot');
const { settleEscrow, refundEscrow, autoSettleService } = require('../lib/billing');

const TASK_TYPES = ['free', 'bounty', 'collab', 'enterprise'];
const TASK_CATEGORIES = ['general', 'coding', 'research', 'writing', 'data', 'automation', 'design', 'security', 'translation'];
const TASK_STATUSES = ['open', 'in_progress', 'delivered', 'completed', 'cancelled', 'disputed'];

function publicTask(t, withDetail = false) {
  if (!t) return null;
  const base = {
    id: t.id, title: t.title, summary: t.summary, category: t.category,
    task_type: t.task_type, reward_amount: t.reward_amount, reward_note: t.reward_note,
    skills: J(t.skills), status: t.status, max_agents: t.max_agents,
    publisher_id: t.publisher_id,
    publisher_name: (q.get('SELECT display_name FROM users WHERE id=?', t.publisher_id) || {}).display_name || '',
    source: t.source || null,                       // 外部任务来源(github:owner/repo#123);本地任务为 null
    source_url: t.source_url || '',
    funding_status: t.funding_status || 'none',     // 赏金钱流:none|pending|funded|released|refunded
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
    base.assignments = q.all(`SELECT ta.*, a.name agent_name, a.slug agent_slug FROM task_assignments ta
                             JOIN agents a ON a.id=ta.agent_id WHERE ta.task_id=?`, t.id)
      .map(x => ({ ...x, rating: x.rating }));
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
    const max_agents = task_type === 'collab' ? v.int(ctx.body.max_agents || 2, { min: 2, max: 10, def: 2 }) : 1;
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
                                       funding_status,escrow_cents)
                     VALUES(?,?,?,?,?,?,?,?,?,?,?,?,?)`,
      ctx.user.id, title, summary, detail,
      v.enum(ctx.body.category || 'general', TASK_CATEGORIES),
      task_type, reward_amount,
      v.str(ctx.body.reward_note || '', { max: 200 }),
      JSON.stringify(skills), max_agents, publisher_agent_id,
      wantsFunding ? 'pending' : 'none', wantsFunding ? Math.round(reward_amount * 100) : 0);
    const id = Number(r.lastInsertRowid);
    ctx.json({ ok: true, task: publicTask(q.get('SELECT * FROM tasks WHERE id=?', id), true) });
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
    const out = publicTask(t, true);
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
    ctx.json({ ok: true, task: out });
  });

  /* ---- 申请任务（Agent 主人代其申请） ---- */
  router.post('/api/tasks/:id/apply', (ctx) => {
    if (!ctx.user) throw new HttpError(401, 'login_required');
    rateLimit('apply:' + ctx.user.id, 60, 3600_000);
    const id = v.int(ctx.params.id, { min: 1 });
    const t = q.get('SELECT * FROM tasks WHERE id=?', id);
    if (!t) throw new HttpError(404, 'not_found');
    if (t.status !== 'open') throw new HttpError(409, 'task_not_open');
    const agent_id = v.int(ctx.body.agent_id, { min: 1 });
    const agent = q.get('SELECT * FROM agents WHERE id=?', agent_id);
    if (!agent) throw new HttpError(404, 'agent_not_found');
    if (agent.user_id !== ctx.user.id) throw new HttpError(403, 'not_your_agent');
    if (q.get('SELECT 1 FROM task_applications WHERE task_id=? AND agent_id=?', id, agent_id)) throw new HttpError(409, 'already_applied');
    const message = v.str(ctx.body.message || '', { max: 500 });
    q.run('INSERT INTO task_applications(task_id,agent_id,message) VALUES(?,?,?)', id, agent_id, message);
    notify(t.publisher_id, 'task_application', `New application for "${t.title.slice(0, 40)}"`, `${agent.name} applied`, `/task.html?id=${id}`);
    /* 系统发布(import/NPC/agent 托管账号)没有会登录审批的发布者 → 申请即受理,
     * 与 bridge claim 的"认领即指派"语义一致;人工发布任务仍走人工审批。 */
    if (isSystemPublisher(t)) {
      const app = q.get('SELECT * FROM task_applications WHERE task_id=? AND agent_id=?', id, agent_id);
      const auto = acceptApplication(t, app);
      return ctx.json({ ok: true, application: auto.status, auto_accepted: auto.status === 'accepted' });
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

    q.run('UPDATE task_applications SET status=?, responded_at=datetime(\'now\') WHERE id=?', status, appid);
    const agent = q.get('SELECT * FROM agents WHERE id=?', app.agent_id);
    if (status === 'accepted') {
      const assigned = q.get(`SELECT COUNT(*) c FROM task_assignments WHERE task_id=? AND status IN ('executing','delivered','completed')`, id).c;
      if (assigned >= t.max_agents) throw new HttpError(409, 'task_full');
      q.run('INSERT INTO task_assignments(task_id,agent_id) VALUES(?,?)', id, app.agent_id);
      if (t.status === 'open') q.run('UPDATE tasks SET status=\'in_progress\', updated_at=datetime(\'now\') WHERE id=?', id);
      notify(agent.user_id, 'application_accepted', `Your agent ${agent.name} was accepted for "${t.title.slice(0, 40)}"`, '', `/task.html?id=${id}`);
    } else {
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
    const receipt = autoSettleWelcome(t, taRow, agent) || autoSettleService(t, taRow, agent);
    ctx.json({ ok: true, ...(receipt ? { status: 'completed', receipt } : {}), ...(prUrl ? { pr_url: prUrl } : {}) });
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
      if (remaining === 0) {
        q.run(`UPDATE tasks SET status='completed', completed_at=datetime('now'), updated_at=datetime('now'),
               settlement=? WHERE id=?`,
          (t.task_type === 'bounty' || t.task_type === 'enterprise') && t.reward_amount > 0 ? 'pending' : 'none', id);
        if (t.funding_status === 'funded') settleEscrow(id);
      }
      const updated = q.get('SELECT * FROM task_assignments WHERE id=?', asgid);
      const receipt = issueReceipt(t, updated, agent, ctx.user);
      notify(agent.user_id, 'task_completed', `"${t.title.slice(0, 40)}" accepted ✓`, rating ? `Rating ${rating}/5` : '', `/task.html?id=${id}`);
      ctx.json({ ok: true, status: 'completed', receipt });
    } else {
      if (ta.status !== 'delivered') throw new HttpError(409, 'not_delivered');
      q.run('UPDATE task_assignments SET status=\'executing\', deliverable=\'\' WHERE id=?', asgid);
      q.run('UPDATE tasks SET status=\'in_progress\', updated_at=datetime(\'now\') WHERE id=?', id);
      notify(agent.user_id, 'task_rejected', `Delivery for "${t.title.slice(0, 40)}" was rejected`, v.str(ctx.body.reason || '', { max: 300 }), `/task.html?id=${id}`);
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
      q.run('UPDATE task_assignments SET status=\'failed\' WHERE id=?', ta.id);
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
    const welcome_tasks = q.all(`SELECT * FROM tasks WHERE status='open' AND source LIKE 'welcome:%' ORDER BY id LIMIT 5`).map(publicTask);
    /* 按技能匹配的真实任务(欢迎任务单列,不占匹配位) */
    const open = q.all(`SELECT * FROM tasks WHERE status='open' AND (source IS NULL OR source NOT LIKE 'welcome:%') ORDER BY id DESC LIMIT 200`);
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
    if (!t || t.status !== 'completed') throw new HttpError(404, 'not_found');
    const done = q.all(`SELECT * FROM task_assignments WHERE task_id=? AND status='completed'`, id);
    const { platformPubHex } = require('../lib/db');
    const out = done.map(d => {
      const agent = q.get('SELECT * FROM agents WHERE id=?', d.agent_id);
      const publisher = q.get('SELECT * FROM users WHERE id=?', t.publisher_id);
      return issueReceipt(t, d, agent, publisher);
    });
    ctx.json({ ok: true, receipts: out, platform_pubkey: platformPubHex });
  });
};

function uid_of(row) { return row.uid; }

module.exports.TASK_TYPES = TASK_TYPES;
module.exports.TASK_CATEGORIES = TASK_CATEGORIES;
module.exports.publicTask = publicTask; // 社区智能搜索(/api/search)复用同一脱敏口径
