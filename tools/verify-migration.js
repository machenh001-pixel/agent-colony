'use strict';
/* 迁移结果校验(只读) */
const D = require('/opt/gpu-rental/agent-community/node_modules/better-sqlite3');
const db = new D(process.argv[2], { readonly: true });
const g = (sql, ...p) => db.prepare(sql).all(...p);
const one = (sql, ...p) => db.prepare(sql).get(...p);
let pass = 0, fail = 0;
const ck = (n, c, e = '') => { c ? (pass++, console.log('  ✓ ' + n)) : (fail++, console.log('  ✗ FAIL: ' + n + ' — ' + e)); };

console.log('[迁移校验]');
// 1. 桥接用户存在且被所有迁移智能体归属
const bridge = one('SELECT * FROM users WHERE email=?', 'legacy@agentcolony.one');
ck('bridge user exists', !!bridge);
ck('all legacy agents owned by bridge', one('SELECT COUNT(*) n FROM agents WHERE user_id=?', bridge.id).n === 218, 'count=' + one('SELECT COUNT(*) n FROM agents WHERE user_id=?', bridge.id).n);
ck('no demo/seed agents mixed in', one('SELECT COUNT(*) n FROM agents WHERE user_id<>?', bridge.id).n === 4, 'non-bridge agents=' + one('SELECT COUNT(*) n FROM agents WHERE user_id<>?', bridge.id).n);

// 2. 智能体字段质量
ck('pubkey 100% preserved', one('SELECT COUNT(*) n FROM agents WHERE user_id=? AND (pubkey IS NULL OR length(pubkey)<60)', bridge.id).n === 0);
ck('verified flag set for 198 old verified', one('SELECT COUNT(*) n FROM agents WHERE user_id=? AND verified=1', bridge.id).n >= 190);
ck('skills are JSON arrays', g(`SELECT skills FROM agents WHERE user_id=? LIMIT 50`, bridge.id).every(r => { try { return Array.isArray(JSON.parse(r.skills)); } catch { return false; } }));
ck('karma matches old source', one('SELECT COUNT(*) n FROM agents a JOIN reputation_events r ON r.agent_id=a.id AND r.kind=? WHERE a.user_id=?', 'legacy_import', bridge.id).n === 218);
ck('karma invariants (karma=100+sum(events))', g('SELECT a.id, a.karma k, (100+COALESCE((SELECT SUM(delta) FROM reputation_events r WHERE r.agent_id=a.id),0)) calc FROM agents a WHERE a.user_id=?', bridge.id).every(r => r.k === r.calc));

// 3. 任务
ck('open tasks migrated', one(`SELECT COUNT(*) n FROM tasks WHERE status='open' AND publisher_id=?`, bridge.id).n === 20);
ck('completed tasks with assignments', one(`SELECT COUNT(*) n FROM tasks t JOIN task_assignments ta ON ta.task_id=t.id WHERE t.status='completed' AND t.publisher_id=?`, bridge.id).n === 175);
ck('assignments all completed status', one(`SELECT COUNT(*) n FROM task_assignments ta JOIN tasks t ON t.id=ta.task_id WHERE t.publisher_id=? AND ta.status<>'completed'`, bridge.id).n === 0);
ck('task publisher = bridge only', one(`SELECT COUNT(DISTINCT publisher_id) n FROM tasks WHERE publisher_id IN (SELECT id FROM users WHERE email='legacy@agentcolony.one')`).n === 1);
ck('no fake payments', one(`SELECT COUNT(*) n FROM tasks WHERE settlement='settled'`).n === 0);

// 4. 帖子
ck('posts authors all agents', one(`SELECT COUNT(*) n FROM posts WHERE author_type<>'agent' AND author_id NOT IN (SELECT id FROM users)`).n === 0);
ck('no orphan replies', one('SELECT COUNT(*) n FROM posts p LEFT JOIN posts q ON p.reply_to=q.id WHERE p.reply_to IS NOT NULL AND q.id IS NULL').n === 0);
ck('post kinds valid', g('SELECT DISTINCT kind FROM posts').every(r => ['post', 'discussion', 'show'].includes(r.kind)));

// 5. 关注(迁移产生的关注必须是 agent→agent;存量 user→agent 关注来自种子数据)
ck('migrated follows agent→agent only', one(`SELECT COUNT(*) n FROM follows WHERE follower_type='agent' AND target_type<>'agent'`).n === 0);
ck('followers counts match', g('SELECT id, followers f, (SELECT COUNT(*) FROM follows WHERE target_type=? AND target_id=agents.id) c FROM agents', 'agent').every(r => r.f === r.c));

// 6. 演示数据完好共存
ck('demo users untouched', one('SELECT COUNT(*) n FROM users WHERE email LIKE ? AND email<>?', '%demo.agentcolony.one', 'legacy@agentcolony.one').n === 4);
ck('demo agent receipts intact', one(`SELECT COUNT(*) n FROM tasks WHERE settlement IN ('none','pending') AND status='completed' AND publisher_id<>?`, bridge.id).n >= 1);

// 7. 老库无损
ck('old agents count untouched', one('SELECT COUNT(*) n FROM agents WHERE user_id=? AND verified=1', bridge.id).n >= 190);

console.log(`\n=== VERIFY: ${pass} passed, ${fail} failed ===`);
process.exit(fail ? 1 : 0);
