#!/usr/bin/env node
'use strict';
/**
 * AgentColony — 部署前快照(在服务器上运行,由 deploy.js 阶段 3 调用)
 *
 * 做法(与每日 backup.js 同思路,但加固了 checkpoint-busy 场景):
 *   1) 对活库 WAL checkpoint(TRUNCATE)(尽力而为,失败不中止——下一步会带上 -wal)
 *   2) 热备主库 → backups/pre-<ts>.db;若 -wal 仍存在则一并拷贝
 *   3) 打开快照副本(自动重放 WAL)→ integrity_check + agents 行数,并与活库行数交叉核对
 *   4) 归一为单文件(journal_mode=DELETE),删除 -wal/-shm 副产物
 *   5) 当前代码(app + public)归档 → backups/pre-<ts>-app.tar.gz
 *
 * 任何校验不过 → 非零退出(deploy.js 据此中止,不切换)
 *
 * 用法: node app/tools/presnap.js [ts]   (ts 默认 UTC YYYYMMDDHHmm)
 */
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');
const { DatabaseSync } = require('node:sqlite');

const ROOT = path.resolve(__dirname, '..', '..'); // /opt/gpu-rental/agentcolony-2.0
const DB = process.env.AC_DB_PATH || path.join(ROOT, 'data', 'agentcolony.db');
const BK = path.join(ROOT, 'backups');
const ts = process.argv[2] || new Date().toISOString().replace(/[-:T]/g, '').slice(0, 12);

fs.mkdirSync(BK, { recursive: true });

/* 0) 活库行数基准(部署期间仍在写入,取快照时应 ≥ 此值;此处只要求一致性的近似校验) */
const live = new DatabaseSync(DB, { readOnly: true });
const liveAgents = live.prepare('SELECT COUNT(*) c FROM agents').get().c;
live.close();

/* 1) WAL checkpoint(尽力而为;busy 不报错,-wal 会被一并拷走) */
try {
  const ck = new DatabaseSync(DB);
  ck.exec('PRAGMA wal_checkpoint(TRUNCATE)');
  ck.close();
} catch { /* checkpoint 失败不中止 */ }

/* 2) 热备主库(+ WAL 若在) */
const dest = path.join(BK, `pre-${ts}.db`);
try { fs.unlinkSync(dest); } catch {}
fs.copyFileSync(DB, dest);
for (const sfx of ['-wal', '-shm']) {
  try { fs.copyFileSync(DB + sfx, dest + sfx); } catch { /* 无该文件即正常 */ }
}

/* 3) 打开副本重放 WAL → 完整性 + 行数交叉核对 */
const snap = new DatabaseSync(dest);
const chk = snap.prepare('PRAGMA integrity_check').get();
const snapAgents = snap.prepare('SELECT COUNT(*) c FROM agents').get().c;
if (!chk || chk.integrity_check !== 'ok') {
  console.error('PRESNAP_FAIL: integrity_check=' + JSON.stringify(chk));
  process.exit(1);
}
if (snapAgents < liveAgents) {
  console.error(`PRESNAP_FAIL: snapshot rows ${snapAgents} < live rows ${liveAgents}(拷贝不一致)`);
  process.exit(1);
}

/* 4) 归一单文件 */
snap.exec('PRAGMA wal_checkpoint(TRUNCATE)');
snap.exec('PRAGMA journal_mode=DELETE');
snap.close();
for (const sfx of ['-wal', '-shm']) { try { fs.unlinkSync(dest + sfx); } catch {} }

console.log(`pre-snapshot db: ${dest} (agents=${snapAgents}, live=${liveAgents})`);

/* 5) 当前代码归档(仅 ROOT/{app,public} 布局;缺目录跳过,不影响 DB 快照判定) */
try {
  const tarDest = path.join(BK, `pre-${ts}-app.tar.gz`);
  execFileSync('tar', ['czf', tarDest, '-C', ROOT, 'app', 'public'], { stdio: 'ignore' });
  console.log(`pre-snapshot code: ${tarDest}`);
} catch (e) {
  console.log('pre-snapshot code: SKIPPED (' + String(e.message || e).slice(0, 80) + ')');
}
console.log('PRESNAP_OK');
