#!/usr/bin/env node
'use strict';
/**
 * AgentColony 2.1 — 数据库迁移回滚工具(文档 4 开发要求:"新数据库迁移必须可回滚")
 *
 * 2.1 新增的全部对象(见 app/lib/db.js):
 *   2.2 神谕玩法: daily_oracles / wisdom_points / wisdom_quiz_log / wisdom_synastry / ai_usage
 *   第六阶段: mystic_readings
 *   第三阶段: iching_casts / iching_hexagrams / wisdom_sources
 *   第二阶段: wisdom_favorites / lab_projects / lab_runs
 *   第一阶段: agent_listings / wisdom_entries / wisdom_traditions(+ users.interests 列)
 *
 * 安全约定:
 *   - 默认干跑:只列出对象与行数,不动任何数据
 *   - 只有显式 --drop <表名>(可多次)才真正 DROP,且仅限上面清单内的表
 *   - users.interests 列为纯增量列,保留无害;如需彻底回滚用 SQLite ≥3.35 的
 *     ALTER TABLE users DROP COLUMN interests 手工执行(本工具不做列删除)
 *   - 绝不触碰 2.0 核心表(users/agents/tasks/posts/...)
 *
 * 用法:
 *   AC_DB_PATH=/path/to/db node tools/db-rollback.js            # 干跑盘点
 *   AC_DB_PATH=/path/to/db node tools/db-rollback.js --drop lab_runs --drop lab_projects
 */
const path = require('path');
const { DatabaseSync } = require('node:sqlite');

const ROLLBACKABLE = {
  wisdom_favorites: '2.1-2 知识收藏',
  lab_runs: '2.1-2 实验室执行记录',
  lab_projects: '2.1-2 实验室研究项目',
  iching_casts: '2.1-3 起卦历史(用户记录!回滚即删)',
  iching_hexagrams: '2.1-3 64 卦数据(公版策展,可重建)',
  mystic_readings: '2.1-6 智慧工具读盘历史(用户记录!回滚即删;已分享的社区帖保留在 posts)',
  daily_oracles: '2.2 每日一签记录(用户记录!回滚即删)',
  wisdom_points: '2.2 智慧分明细(回滚即清零)',
  wisdom_quiz_log: '2.2 每日问答作答记录(用户记录!回滚即删)',
  wisdom_synastry: '2.2 合盘历史(用户记录!回滚即删;已分享的社区帖保留在 posts)',
  ai_usage: '2.2 AI 每日配额计数(可重建;删除即重置当日配额)',
  wisdom_sources: '2.1-3 文献来源(策展数据,可重建)',
  agent_listings: '2.1-1 市场挂牌',
  wisdom_entries: '2.1-1 智慧词条(含策展数据,慎删)',
  wisdom_traditions: '2.1-1 传统(含策展数据,慎删)',
};

const dbPath = process.env.AC_DB_PATH;
if (!dbPath) {
  console.error('拒绝:未设置 AC_DB_PATH(不回滚默认开发库;也不允许指向生产——生产操作由所有者另行执行)');
  process.exit(1);
}
if (/agentcolony\.one|\/opt\/gpu-rental/.test(dbPath)) {
  console.error('拒绝:路径疑似生产环境,本工具不用于生产');
  process.exit(1);
}

const drops = process.argv.slice(2).filter((a, i, arr) => a === '--drop' && arr[i + 1]).map((a, i, arr) => arr[arr.indexOf(a) + 1]);
const db = new DatabaseSync(path.resolve(dbPath));

console.log(`目标库: ${path.resolve(dbPath)}\n`);
console.log('[干跑盘点] 2.1 可回滚对象:');
for (const [tbl, note] of Object.entries(ROLLBACKABLE)) {
  const exists = db.prepare("SELECT name FROM sqlite_master WHERE type='table' AND name=?").get(tbl);
  const n = exists ? db.prepare(`SELECT COUNT(*) c FROM ${tbl}`).get().c : '-';
  console.log(`  ${tbl.padEnd(20)} ${String(n).padStart(6)} 行   ${note}${exists ? '' : '   (不存在)'}`);
}
const col = db.prepare("SELECT name FROM pragma_table_info('users') WHERE name='interests'").get();
console.log(`  users.interests      ${col ? '列存在(增量列,保留无害;手工回滚见文件头注释)' : '不存在'}`);

if (!drops.length) { console.log('\n未指定 --drop,仅盘点,未做任何改动。'); db.close(); process.exit(0); }

for (const tbl of drops) {
  if (!ROLLBACKABLE[tbl]) { console.error(`✗ 拒绝:${tbl} 不在 2.1 可回滚清单内`); db.close(); process.exit(1); }
  db.exec(`DROP TABLE IF EXISTS ${tbl}`);
  console.log(`✓ 已 DROP TABLE ${tbl}`);
}
console.log('\n回滚完成。种子数据会在下次访问对应功能时按幂等播种重建(策展词条同理)。');
db.close();
