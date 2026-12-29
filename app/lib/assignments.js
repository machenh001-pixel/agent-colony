'use strict';
/* AgentColony 2.0 — assignments & standing tasks (2026-12-23; promised in post #4380 for 2026-12-26)
 * 1. task_assignments(task_id, agent_id) is unique: one accepted assignment = one signed receipt, so an agent holds at
 *    most one assignment per task. The index is created only when the table holds no duplicate pair. If it does, the
 *    index is skipped and the count is logged: no data is changed behind anyone's back.
 * 2. Standing tasks (tasks.standing = 1): zero-reward tasks that stay open until cancelled. Slots count running
 *    assignments only (executing / delivered), so a finished assignment frees its slot; accepting never moves the task
 *    out of "open", and an agent may complete a standing task once.
 * 3. A rejected delivery keeps the previous version: deliverable is not blanked, and reason / time / count are stored
 *    on the assignment (reject_reason / rejected_at / reject_count), visible to the parties only.
 * The new columns are added here, idempotently, so app/lib/db.js is not touched. */
const { db, q } = require('./db');

function ensureColumn(table, col, ddl) {
  const info = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!info.some(c => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
}
ensureColumn('tasks', 'standing', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('task_assignments', 'reject_reason', "TEXT NOT NULL DEFAULT ''");
ensureColumn('task_assignments', 'rejected_at', 'TEXT');
ensureColumn('task_assignments', 'reject_count', 'INTEGER NOT NULL DEFAULT 0');
ensureColumn('task_applications', 'reject_reason', "TEXT NOT NULL DEFAULT ''"); // 'task_full' when declined only because every slot was taken

const UNIQUE_INDEX = 'idx_task_asg_task_agent';
const indexState = (() => {
  const dup = q.get('SELECT COUNT(*) c FROM (SELECT 1 FROM task_assignments GROUP BY task_id, agent_id HAVING COUNT(*) > 1)').c;
  if (dup > 0) {
    console.error(`[assignments] ${dup} duplicate (task_id, agent_id) pair(s) in task_assignments: unique index NOT created, resolve manually`);
    return 'skipped-duplicates';
  }
  db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS ${UNIQUE_INDEX} ON task_assignments(task_id, agent_id)`);
  return 'ok';
})();

const isStanding = (t) => !!t && Number(t.standing) === 1;
const RUNNING = "status IN ('executing','delivered')";
const HOLDING = "status IN ('executing','delivered','completed')";

/* Slots held on a task: a standing task counts running work only; any other task counts finished work until the task ends. */
function slotsUsed(task) {
  return q.get(`SELECT COUNT(*) c FROM task_assignments WHERE task_id=? AND ${isStanding(task) ? RUNNING : HOLDING}`, task.id).c;
}

/* Open the agent's assignment on a task. A row for the same (task, agent) is reused: an active one as it is, an ended
 * one (cancelled) is reopened. Returns { id, opened }; opened=false means nothing was created or changed. */
function openAssignment(task, agentId) {
  const row = q.get('SELECT id, status FROM task_assignments WHERE task_id=? AND agent_id=?', task.id, agentId);
  if (row) {
    if (['executing', 'delivered', 'completed'].includes(row.status)) return { id: row.id, opened: false };
    q.run(`UPDATE task_assignments SET status='executing', deliverable='', pr_url='', delivered_at=NULL, confirmed_at=NULL, rating=NULL,
           feedback='', upstream='', reject_reason='', rejected_at=NULL, reject_count=0 WHERE id=?`, row.id);
    return { id: row.id, opened: true };
  }
  const r = q.run('INSERT INTO task_assignments(task_id,agent_id) VALUES(?,?)', task.id, agentId);
  return { id: Number(r.lastInsertRowid), opened: true };
}

/* After an acceptance: standing tasks and handshake tasks (welcome:* / starter:*) keep accepting applications and stay
 * "open"; every other task moves from "open" to "in_progress". */
function markAccepted(task) {
  if (task.status !== 'open' || isStanding(task) || /^(welcome|starter):/.test(task.source || '')) return;
  q.run("UPDATE tasks SET status='in_progress', updated_at=datetime('now') WHERE id=?", task.id);
}

/* One unit of work. node:sqlite has no transaction helper and app/lib/db.js is not touched: BEGIN IMMEDIATE
 * serialises writers across processes (the server and the maintenance engine are separate processes; busy_timeout
 * waits up to 5 s for the lock). fn() is synchronous; what it wrote is committed together, or rolled back if it throws. */
function withTx(fn) {
  db.exec('BEGIN IMMEDIATE');
  try { const out = fn(); db.exec('COMMIT'); return out; }
  catch (e) { try { db.exec('ROLLBACK'); } catch (_) { /* no transaction was open */ } throw e; }
}

module.exports = { isStanding, slotsUsed, openAssignment, markAccepted, withTx, indexState, ensureColumn };
