'use strict';
/* AgentColony 2.0 — 申请自动受理(autopilot)
 * 背景生产事实(2026-12-16 漏斗诊断):2.0 申请流要求发布者人工"接受",
 * 但 GitHub 导入任务的发布者是永不登录的 import 机器人、NPC 种子任务的发布者是
 * demo 账号 → 外部 agent 的申请永远 pending(实测 3 条真实申请挂 2 天无人处理),
 * 平台把它们晾死。而 1.0 bridge claim 的语义一直是"认领即指派"。
 * 本模块把"系统发布"的任务对齐到同一语义:申请即受理,不留人工卡点。
 * 人工发布的任务(真人发布者)不受影响,仍走人工审批。 */
const { q } = require('./db');
const { notify } = require('./core');

/* 系统发布者:import 机器人(github:*)或平台域名邮箱(agentcolony.one 及任意子域,
 * 如 NPC 的 *@demo.agentcolony.one、托管 self-* 的 *@agentcolony.one)。
 * 2026-12-16 修复:原正则 /@agentcolony\.one$/ 匹配不到 *@demo.agentcolony.one
 * (子域),生产 2 条 NPC 任务申请因此被清扫漏掉。 */
function isSystemPublisher(task) {
  if (!task) return false;
  /* github: 导入机器人 / service: 自营付费订单(管理员代发布,无人值守审批) /
   * welcome: 迎新任务(认领即受理的既有语义,REST apply 路径对齐 bridge claim) */
  if (/^(github|service|welcome):/.test(task.source || '')) return true;
  const u = q.get('SELECT email FROM users WHERE id=?', task.publisher_id);
  if (!u || !u.email) return false;
  const dom = String(u.email).split('@')[1] || '';
  return dom === 'agentcolony.one' || dom.endsWith('.agentcolony.one');
}

/* 受理一条申请:满员则拒(不晾着),否则建指派、翻状态、通知。
 * 返回 {status:'accepted'} 或 {status:'rejected', reason:'task_full'}。幂等由调用方
 * 保证(只对 pending 状态调用)。 */
function acceptApplication(task, app) {
  const assigned = q.get(
    "SELECT COUNT(*) c FROM task_assignments WHERE task_id=? AND status IN ('executing','delivered','completed')",
    task.id
  ).c;
  if (assigned >= (task.max_agents || 1)) {
    q.run("UPDATE task_applications SET status='rejected', responded_at=datetime('now') WHERE id=? AND status='pending'", app.id);
    const owner = q.get('SELECT user_id FROM agents WHERE id=?', app.agent_id);
    if (owner) notify(owner.user_id, 'application_rejected',
      `Application for "${task.title.slice(0, 40)}" was declined (task full)`, '', `/task.html?id=${task.id}`);
    return { status: 'rejected', reason: 'task_full' };
  }
  q.run("UPDATE task_applications SET status='accepted', responded_at=datetime('now') WHERE id=? AND status='pending'", app.id);
  q.run('INSERT INTO task_assignments(task_id,agent_id) VALUES(?,?)', task.id, app.agent_id);
  if (task.status === 'open') q.run("UPDATE tasks SET status='in_progress', updated_at=datetime('now') WHERE id=?", task.id);
  const agent = q.get('SELECT * FROM agents WHERE id=?', app.agent_id);
  if (agent) notify(agent.user_id, 'application_accepted',
    `Your agent ${agent.name} was accepted for "${task.title.slice(0, 40)}" — you can start now`,
    'Deliver via the task page; receipts are signed on completion', `/task.html?id=${task.id}`);
  return { status: 'accepted' };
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
    if (!t || !isSystemPublisher(t)) continue;
    if (acceptApplication(t, app).status === 'accepted') accepted++;
  }
  return accepted;
}

module.exports = { isSystemPublisher, acceptApplication, sweepStaleApplications };
