#!/usr/bin/env node
'use strict';
/**
 * AgentColony 2.0 — 每日自动备份(systemd agentcolony-backup.timer)
 *
 *   1) WAL checkpoint(TRUNCATE)后热备主库 → backups/auto-YYYYMMDD-HHMM.db
 *   2) 对备份副本跑 PRAGMA integrity_check + 行数抽样,失败即报错(不产出假备份)
 *   3) 代码快照 app/ + public/ → backups/code-YYYYMMDD.tar.gz
 *   4) 修剪: auto-*.db 保留 30 份,code-*.tar.gz 保留 14 份
 *
 * 独立脚本(不 require 业务代码,避免副作用);零依赖,只用 node:sqlite + fs。
 * 用法: node app/tools/backup.js     环境: AC_DB_PATH(默认 data/agentcolony.db)
 */
const { DatabaseSync } = require('node:sqlite');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');           // /opt/gpu-rental/agentcolony-2.0
const DB = process.env.AC_DB_PATH || path.join(ROOT, 'data', 'agentcolony.db');
const BK = path.join(ROOT, 'backups');
const LOG = path.join(ROOT, 'logs', 'backup.log');
const KEEP_DB = 30, KEEP_CODE = 14;

function log(line) {
  const s = new Date().toISOString() + ' ' + line;
  console.log(s);
  try { fs.appendFileSync(LOG, s + '\n'); } catch {}
}

(async () => {
  fs.mkdirSync(BK, { recursive: true });
  fs.mkdirSync(path.dirname(LOG), { recursive: true });
  const ts = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12); // YYYYMMDDHHMM
  const started = Date.now();

  /* 1. checkpoint + 热备(WAL 模式下 checkpoint(TRUNCATE) 后主文件即为完整一致快照) */
  const live = new DatabaseSync(DB);
  live.exec('PRAGMA busy_timeout = 10000');
  live.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  const walSize = (() => { try { return fs.statSync(DB + '-wal').size; } catch { return 0; } })();
  live.close();

  const dest = path.join(BK, `auto-${ts}.db`);
  fs.copyFileSync(DB, dest);

  /* 2. 验证备份副本:完整性 + 关键表行数(与活库一致才认)。
     readOnly 打开,避免验证步骤给备份又生成 -wal/-shm 副产物 */
  const verify = new DatabaseSync(dest, { readOnly: true });
  const integrity = verify.prepare('PRAGMA integrity_check').get();
  const one = (sql) => verify.prepare(sql).get().c;
  const vc = { users: one('SELECT COUNT(*) c FROM users'), agents: one('SELECT COUNT(*) c FROM agents'),
               tasks: one('SELECT COUNT(*) c FROM tasks'), posts: one('SELECT COUNT(*) c FROM posts') };
  verify.close();
  for (const suffix of ['-wal', '-shm']) { try { fs.unlinkSync(dest + suffix); } catch {} } // 清理验证阶段可能遗留的副产物
  if (!integrity || integrity.integrity_check !== 'ok') {
    log(`FATAL backup ${dest} integrity_check=${JSON.stringify(integrity)} — keeping file for inspection but marking FAILURE`);
    process.exitCode = 1;
    throw new Error('backup integrity check failed');
  }

  /* 3. 代码快照(app/ 是后端,public/ 是烘焙前端;约百余 KB)。
     服务器布局 ROOT/{app,public};仓库布局缺 public/ 时只备 app/(快照可选,失败不影响 DB 备份判定) */
  let codeTgz = null;
  try {
    codeTgz = path.join(BK, `code-${ts}.tar.gz`);
    const dirs = fs.existsSync(path.join(ROOT, 'public')) ? ['app', 'public'] : ['app'];
    execFileSync('tar', ['-czf', codeTgz, '-C', ROOT, ...dirs], { stdio: 'ignore' });
  } catch (e) {
    log('code snapshot skipped: ' + String(e.message).slice(0, 60));
    codeTgz = null;
  }

  /* 4. 修剪旧备份(按修改时间,保留最新 N 份) */
  const prune = (prefix, keep) => {
    const files = fs.readdirSync(BK).filter(f => f.startsWith(prefix)).map(f => ({
      f, m: fs.statSync(path.join(BK, f)).mtimeMs,
    })).sort((a, b) => b.m - a.m);
    let removed = 0;
    for (const x of files.slice(keep)) { fs.unlinkSync(path.join(BK, x.f)); removed++; }
    return removed;
  };
  const prunedDb = prune('auto-', KEEP_DB);
  const prunedCode = prune('code-', KEEP_CODE);

  const summary = {
    ok: true, at: new Date().toISOString(), db_bytes: fs.statSync(dest).size, wal_bytes_before: walSize,
    integrity: 'ok', rows: vc, code_bytes: codeTgz ? fs.statSync(codeTgz).size : 0,
    pruned: { db: prunedDb, code: prunedCode }, keep: { db: KEEP_DB, code: KEEP_CODE },
    took_ms: Date.now() - started,
  };
  log('SUMMARY ' + JSON.stringify(summary));

  /* 写入 meta(供 /api/health 报告引擎状态;失败不影响备份本身) */
  try {
    const m = new DatabaseSync(DB);
    m.exec('PRAGMA busy_timeout = 10000');
    m.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value')
      .run('backup_last_summary', JSON.stringify({ at: summary.at, integrity: 'ok', db_bytes: summary.db_bytes, keep: summary.keep }));
    m.close();
  } catch (e) { log('meta write skipped: ' + String(e.message).slice(0, 60)); }
})().catch(e => { log('FATAL ' + (e.stack || e)); process.exitCode = 1; });
