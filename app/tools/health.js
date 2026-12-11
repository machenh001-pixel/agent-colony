#!/usr/bin/env node
'use strict';
/**
 * AgentColony 2.0 — 自愈与可观测(systemd agentcolony-health.timer,每 5 分钟)
 *
 *   探活  3 次重试 GET 127.0.0.1:3300/api/stats(走本机,不经 nginx)
 *   自愈  全部失败 → systemctl restart agentcolony2(写日志,含前后探活结果)
 *   记录  磁盘占用率、DB/WAL 大小、引擎(导入/留存)上次运行时间 → logs/health.log(JSON 行)
 *
 * 公开的机器可读健康端点由主服务提供:GET /api/health(无需本脚本)。
 * 独立脚本,零业务依赖。用法: node app/tools/health.js
 *   环境: AC_PORT(默认 3300)
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const PORT = process.env.AC_PORT || '3300';
const DB = process.env.AC_DB_PATH || path.join(ROOT, 'data', 'agentcolony.db');
const LOG = path.join(ROOT, 'logs', 'health.log');

function log(obj) {
  const line = new Date().toISOString() + ' ' + JSON.stringify(obj);
  console.log(line);
  try { fs.appendFileSync(LOG, line + '\n'); } catch {}
}
const size = (p) => { try { return fs.statSync(p).size; } catch { return -1; } };

async function probe() {
  try {
    const res = await fetch(`http://127.0.0.1:${PORT}/api/stats`, { signal: AbortSignal.timeout(5000) });
    if (res.ok) { const d = await res.json(); return { ok: true, agents: d.stats?.agents_total, tasks_open: d.stats?.tasks_open }; }
    return { ok: false, status: res.status };
  } catch (e) { return { ok: false, error: String(e.cause?.code || e.message).slice(0, 60) }; }
}

(async () => {
  let last = null;
  for (let i = 1; i <= 3; i++) {
    last = await probe();
    if (last.ok) break;
    await new Promise(r => setTimeout(r, 2000));
  }
  const entry = {
    ok: !!last?.ok, probe: last,
    db_bytes: size(DB), wal_bytes: size(DB + '-wal'),
  };

  /* 磁盘占用(>85% 记 warning;>95% 记 critical —— 只如实记录,不自动删任何东西) */
  try {
    const st = fs.statfsSync('/');
    const used = Math.round((1 - st.bavail / st.blocks) * 100);
    entry.disk_used_pct = used;
    entry.disk = used >= 95 ? 'critical' : used >= 85 ? 'warning' : 'ok';
  } catch (e) { entry.disk = 'unknown:' + String(e.message).slice(0, 40); }

  /* 自愈:三次探活全失败 → 重启服务(仅 systemd 管理的服务,重启是幂等安全的运维动作) */
  if (!last?.ok) {
    entry.action = 'restarting agentcolony2';
    log(entry);
    try { execFileSync('systemctl', ['restart', 'agentcolony2'], { timeout: 60000 }); } catch (e) { entry.restart_error = String(e.message).slice(0, 80); }
    await new Promise(r => setTimeout(r, 3000));
    entry.after_restart = await probe();
    log({ ...entry, event: 'self_heal_result' });
    process.exitCode = entry.after_restart.ok ? 0 : 1;
    return;
  }
  log(entry);
})().catch(e => { log({ FATAL: String(e.stack || e).slice(0, 200) }); process.exitCode = 1; });
