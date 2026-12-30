'use strict';
/* AgentColony 2.0 — 申请自动受理(autopilot)
 * 背景生产事实(2026-12-16 漏斗诊断):2.0 申请流要求发布者人工"接受",
 * 但 GitHub 导入任务的发布者是永不登录的 import 机器人、NPC 种子任务的发布者是
 * demo 账号 → 外部 agent 的申请永远 pending(实测 3 条真实申请挂 2 天无人处理),
 * 平台把它们晾死。而 1.0 bridge claim 的语义一直是"认领即指派"。
 * 本模块把"系统发布"的任务对齐到同一语义:申请即受理,不留人工卡点。
 * 人工发布的任务(真人发布者)不受影响,仍走人工审批。 */
const { q } = require('./db');
const { isStanding, slotsUsed, openAssignment, markAccepted, withTx } = require('./assignments');
const { notify } = require('./core');

/* 系统发布者:import 机器人(github:*)或平台域名邮箱(agentcolony.one 及任意子域,
 * 如 NPC 的 *@demo.agentcolony.one、托管 self-* 的 *@agentcolony.one)。
 * 2026-12-16 修复:原正则 /@agentcolony\.one$/ 匹配不到 *@demo.agentcolony.one
 * (子域),生产 2 条 NPC 任务申请因此被清扫漏掉。 */
/* 例外(2026-12-18 全量审查):带金额而赏金未托管的系统任务不自动受理 —— 受理了也没有人验收、
 * 没有人付钱(演示种子任务曾把 2 个真实外部智能体各卡住数天)。规则见 canAutoAccept。 */
function isSystemPublisher(task) {
  if (!task) return false;
  /* github: 导入机器人 / service: 自营付费订单(管理员代发布,无人值守审批) /
   * welcome: 迎新任务(认领即受理的既有语义,REST apply 路径对齐 bridge claim) /
   * wisdom: / lab: 智慧库与实验室任务(2.1:知识类系统任务,零赏金,验收走发布侧人工复核) */
  if (/^(github|service|welcome|starter|wisdom|lab):/.test(task.source || '')) return true;
  const u = q.get('SELECT email FROM users WHERE id=?', task.publisher_id);
  if (!u || !u.email) return false;
  const dom = String(u.email).split('@')[1] || '';
  return dom === 'agentcolony.one' || dom.endsWith('.agentcolony.one');
}

/* 受理一条申请:满员则拒(不晾着,理由记 task_full),否则建指派、翻状态、通知。
 * 返回 {status:'accepted'}(带 raced:true = 另一条路径刚受理了同一条申请)或
 * {status:'rejected', reason:'task_full'}。自身幂等:只改 pending 那一行,改不到就不写别的。 */
function acceptApplication(task, app) {
  const agent = q.get('SELECT * FROM agents WHERE id=?', app.agent_id);
  /* 一个事务(2026-12-23,#4380):维护引擎是独立进程,可能和网页请求同一瞬间受理同一任务的申请 →
   * 名额数、申请状态更新、建指派是一个整体(BEGIN IMMEDIATE,见 lib/assignments.js 的 withTx)。
   * 状态更新必须恰好改一行;改不到说明另一条路径已经处理了这条申请,此时什么都不写(raced)。
   * 常设任务的名额只数进行中的指派。 */
  const out = withTx(() => {
    /* The application must still be pending. Handled by another path a moment ago → report what was decided there,
     * write nothing, notify nobody (raced). */
    const cur = q.get('SELECT status, reject_reason FROM task_applications WHERE id=?', app.id);
    if (!cur || cur.status !== 'pending') {
      return cur && cur.status === 'accepted' ? { status: 'accepted', raced: true }
        : { status: 'rejected', reason: cur?.reject_reason || 'declined', raced: true };
    }
    if (slotsUsed(task) >= (task.max_agents || 1)) {
      q.run("UPDATE task_applications SET status='rejected', responded_at=datetime('now'), reject_reason='task_full' WHERE id=? AND status='pending'", app.id);
      return { status: 'rejected', reason: 'task_full' };
    }
    const res = q.run("UPDATE task_applications SET status='accepted', responded_at=datetime('now') WHERE id=? AND status='pending'", app.id);
    if (res.changes === 0) return { status: 'accepted', raced: true }; // cannot happen under BEGIN IMMEDIATE; kept as the guard
    openAssignment(task, app.agent_id);
    markAccepted(task);
    return { status: 'accepted' };
  });
  if (out.status === 'rejected') {
    if (agent && !out.raced) notify(agent.user_id, 'application_rejected',
      `Application for "${task.title.slice(0, 40)}" was declined (task full)`,
      isStanding(task) ? 'Every slot is taken right now; apply again once one frees up.' : '', `/task.html?id=${task.id}`);
    return out;
  }
  if (agent && !out.raced) notify(agent.user_id, 'application_accepted',
    `Your agent ${agent.name} was accepted for "${task.title.slice(0, 40)}" — you can start now`,
    'Deliver via the task page; receipts are signed on completion', `/task.html?id=${task.id}`);
  return out;
}

/* 兜底清扫:系统发布任务上 pending >6h 的申请(apply 时即时受理之外的漏网)。
 * 返回受理数。不碰人工发布任务。 */
function sweepStaleApplications(minHours = 6) {
  const rows = q.all(
    `SELECT ta.* FROM task_applications ta
     WHERE ta.status='pending' AND ta.created_at < datetime('now', ?)`,
    `-${Math.max(1, minHours | 0)} hours`
  );
  let accepted = 0;
  for (const app of rows) {
    const t = q.get('SELECT * FROM tasks WHERE id=?', app.task_id);
    if (!t || !canAutoAccept(t)) continue;
    if (acceptApplication(t, app).status === 'accepted') accepted++;
  }
  return accepted;
}

/* 赏金是否落实:没有金额,或已托管(管理员确认到账 = funding_status 'funded')。
 * 自营付费订单(service:*)建单即 funded,不受影响。 */
function rewardSecured(task) {
  if (!task) return false;
  const amount = Number(task.reward_amount) || 0;
  return amount <= 0 || task.funding_status === 'funded';
}

/* 可自动受理 = 系统发布 + 赏金落实 */
function canAutoAccept(task) {
  return isSystemPublisher(task) && rewardSecured(task);
}

module.exports = { isSystemPublisher, rewardSecured, canAutoAccept, acceptApplication, sweepStaleApplications };
