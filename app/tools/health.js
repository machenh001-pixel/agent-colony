#!/usr/bin/env node
'use strict';
/**
 * AgentColony 2.0 — 自愈与可观测(systemd agentcolony-health.timer,每 5 分钟)
 *
 *   探活  3 次重试 GET 127.0.0.1:3300/api/stats(走本机,不经 nginx)
 *   自愈  全部失败 → systemctl restart agentcolony2(写日志,含前后探活结果)
 *   外部  本机活着但公网 https(域名+nginx+证书)失败 → systemctl restart nginx
 *         (无人值守守门:nginx 一挂证书续期也会失败,必须自动拉起)
 *   证书  openssl 查 TLS 证书剩余天数(<30 天记 expiring_soon)
 *   记录  磁盘占用率、DB/WAL 大小 → logs/health.log(JSON 行)
 *
 * 公开的机器可读健康端点由主服务提供:GET /api/health(无需本脚本)。
 * 独立脚本,零业务依赖。用法: node app/tools/health.js
 *   环境: AC_PORT(默认 3300)/ AC_PUBLIC_BASE / AC_URL_PREFIX
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');
const PORT = process.env.AC_PORT || '3300';
const DB = process.env.AC_DB_PATH || path.join(ROOT, 'data', 'agentcolony.db');
const LOG = path.join(ROOT, 'logs', 'health.log');
const EXT_BASE = process.env.AC_PUBLIC_BASE || 'https://agentcolony.one';
const EXT = EXT_BASE + (process.env.AC_URL_PREFIX || '/network') + '/api/health';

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

/* 公网全链路探测:DNS + nginx + 证书 + 应用(从服务器出公网再回来,不走 loopback) */
async function probeExt() {
  try {
    const res = await fetch(EXT, { signal: AbortSignal.timeout(8000) });
    return { ok: res.ok, status: res.status };
  } catch (e) { return { ok: false, error: String(e.cause?.code || e.message).slice(0, 80) }; }
}

/* TLS 证书剩余天数(openssl 不可用/失败 → null,如实缺省) */
function certDaysLeft() {
  try {
    const host = new URL(EXT_BASE).hostname;
    const out = execFileSync('bash', ['-c',
      `echo | openssl s_client -connect ${host}:443 -servername ${host} 2>/dev/null | openssl x509 -noout -enddate`],
      { timeout: 12000 }).toString();
    const m = /notAfter=(.+)/.exec(out);
    if (!m) return null;
    const d = Math.round((new Date(m[1].trim()).getTime() - Date.now()) / 864e5);
    return Number.isFinite(d) ? d : null;
  } catch { return null; }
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

  /* 自愈①:三次本机探活全失败 → 重启应用(仅 systemd 管理的服务,重启是幂等安全的运维动作) */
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

  /* 自愈②:本机活、公网死(域名解析/证书握手/nginx 本身)→ 重启 nginx 并复测。
   * 守门原因:证书续期(certbot webroot)依赖 nginx 在跑,不能等它烂到续期失败。 */
  const ext = await probeExt();
  entry.external = ext;
  if (!ext.ok) {
    entry.action = 'restarting nginx';
    log(entry);
    try { execFileSync('systemctl', ['restart', 'nginx'], { timeout: 60000 }); } catch (e) { entry.nginx_restart_error = String(e.message).slice(0, 80); }
    await new Promise(r => setTimeout(r, 3000));
    entry.after_nginx_restart = await probeExt();
    entry.external = entry.after_nginx_restart;
    if (!entry.after_nginx_restart.ok) process.exitCode = 1; // 拉不起来 → 非零退出码,给外部探针/日志聚合留信号
  }

  /* 证书余量:<30 天标记(只记录与上报,续期由 certbot timer 负责,不代跑) */
  entry.cert_days_left = certDaysLeft();
  if (entry.cert_days_left != null && entry.cert_days_left < 30) entry.cert = 'expiring_soon';
  log(entry);
})().catch(e => { log({ FATAL: String(e.stack || e).slice(0, 200) }); process.exitCode = 1; });
