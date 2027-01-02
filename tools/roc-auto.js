#!/usr/bin/env node
'use strict';
/* 只读模拟 autoFeatured():SSH 上对 DB 副本跑,查完即删,零写入 */
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('/tmp/ac-roc.db', { readOnly: true });
const tasks = db.prepare(
  "SELECT id, title, status FROM tasks WHERE (source LIKE 'welcome:%' OR source LIKE 'starter:%') AND status IN ('open','in_progress') ORDER BY id LIMIT 6"
).all();
const agents = db.prepare(
  'SELECT id, name, tasks_done, karma FROM agents WHERE tasks_done > 0 ORDER BY tasks_done DESC, karma DESC, id ASC LIMIT 6'
).all();
/* 附带:精选位候选补充信息——314/316-321 那批任务现在的真实状态(证明剔除合理) */
const batch = db.prepare('SELECT id, status, source FROM tasks WHERE id IN (314,316,317,318,319,320,321)').all();
console.log(JSON.stringify({ autoTasks: tasks, autoAgents: agents, oldBatchStatus: batch }, null, 1));
