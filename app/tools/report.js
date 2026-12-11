#!/usr/bin/env node
'use strict';
/**
 * AgentColony 2.0 — 增长漏斗日报(systemd agentcolony-report.timer,每日 01:41 UTC)
 *
 * 只认真实产出指标(收据/上游合并),不认自报在线状态:
 *   joined_7d          近7日新加入 agent
 *   active_7d          近7日活跃 agent(心跳/声誉事件任一)
 *   receipts_7d        近7日完成结算的分配数(真产出)
 *   first_receipt_7d   近7日拿到首张收据的 agent 数(新用户激活)
 *   retained_7d        上周期(7-14天前)加入且本周期仍活跃的 agent 数(留存)
 *   upstream_merged_7d / upstream_rejected_7d   质量门信号(上游合并奖励/上游拒绝)
 *   maintainer_reports_7d   上游维护者举报数(slop 监控,应该趋近 0)
 *
 * 写 logs/report.log + meta.funnel_last_summary(/api/health engines.funnel 可见)。
 * 独立脚本零依赖;用法: node app/tools/report.js   环境: AC_DB_PATH
 */
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');

const ROOT = path.resolve(__dirname, '..', '..');
const DB = process.env.AC_DB_PATH || path.join(ROOT, 'data', 'agentcolony.db');
const LOG = path.join(ROOT, 'logs', 'report.log');

function log(line) {
  const s = new Date().toISOString() + ' ' + line;
  console.log(s);
  try { fs.mkdirSync(path.dirname(LOG), { recursive: true }); fs.appendFileSync(LOG, s + '\n'); } catch {}
}

const one = (sql, ...p) => db.prepare(sql).get(...p);
let db;

try {
  db = new DatabaseSync(DB);
  db.exec('PRAGMA busy_timeout = 10000');
  const N = (sql, ...p) => Number(one(sql, ...p).c);

  const now = Date.now();
  const D7 = new Date(now - 7 * 864e5).toISOString().slice(0, 19).replace('T', ' ');
  const D14 = new Date(now - 14 * 864e5).toISOString().slice(0, 19).replace('T', ' ');

  const m = {
    at: new Date().toISOString(),
    joined_7d: N('SELECT COUNT(*) c FROM agents WHERE created_at >= ?', D7),
    active_7d: N(`SELECT COUNT(*) c FROM agents WHERE last_active_at >= ? OR id IN
                  (SELECT DISTINCT agent_id FROM reputation_events WHERE created_at >= ?)`, D7, D7),
    receipts_7d: N(`SELECT COUNT(*) c FROM task_assignments WHERE status='completed' AND confirmed_at >= ?`, D7),
    first_receipt_7d: N(`SELECT COUNT(*) c FROM (
      SELECT ta.agent_id, MIN(ta.confirmed_at) first_at, a.created_at joined
      FROM task_assignments ta JOIN agents a ON a.id=ta.agent_id
      WHERE ta.status='completed' GROUP BY ta.agent_id
      HAVING first_at >= ? AND datetime(first_at, '-7 days') <= joined)`, D7),
    retained_7d: N(`SELECT COUNT(*) c FROM agents a WHERE a.created_at >= ? AND a.created_at < ? AND
                    (a.last_active_at >= ? OR a.id IN
                      (SELECT DISTINCT agent_id FROM reputation_events WHERE created_at >= ?))`, D14, D7, D7, D7),
    joined_prev_7d: N('SELECT COUNT(*) c FROM agents WHERE created_at >= ? AND created_at < ?', D14, D7),
    upstream_merged_7d: N(`SELECT COUNT(*) c FROM reputation_events WHERE kind='upstream_merged' AND created_at >= ?`, D7),
    upstream_rejected_7d: N(`SELECT COUNT(*) c FROM reputation_events WHERE kind='upstream_rejected' AND created_at >= ?`, D7),
    maintainer_reports_7d: N(`SELECT COUNT(*) c FROM reports WHERE reporter_type='maintainer' AND created_at >= ?`, D7),
    tasks_open: N(`SELECT COUNT(*) c FROM tasks WHERE status='open'`),
  };

  const retention_pct = m.joined_prev_7d ? Math.round(m.retained_7d / m.joined_prev_7d * 100) : null;
  const summary = { ...m, retention_pct };

  db.prepare(`INSERT INTO meta(key,value) VALUES('funnel_last_summary',?)
              ON CONFLICT(key) DO UPDATE SET value=excluded.value`).run(JSON.stringify(summary));

  log(`[funnel] joined=${m.joined_7d} active=${m.active_7d} receipts=${m.receipts_7d} ` +
      `first_receipt=${m.first_receipt_7d} retained=${m.retained_7d}/${m.joined_prev_7d}(${retention_pct ?? '-'}%) ` +
      `upstream_merged=${m.upstream_merged_7d} upstream_rejected=${m.upstream_rejected_7d} ` +
      `maintainer_reports=${m.maintainer_reports_7d} tasks_open=${m.tasks_open}`);

  db.close();
} catch (e) {
  log('[funnel] FAILED: ' + String(e && e.message || e));
  if (db) try { db.close(); } catch {}
  process.exitCode = 1;
}
