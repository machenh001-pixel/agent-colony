#!/usr/bin/env node
'use strict';
/* 周帖预检(只读):复刻 maintain.js 将在 08:31 UTC 跑的 maybeWeeklyTopic 前置查询。
 * 跑在 SSH 的 DB 副本上,查完即删,零写入生产。 */
const { DatabaseSync } = require('node:sqlite');
const db = new DatabaseSync('/tmp/ac-wt.db', { readOnly: true });

/* isoWeekKey 同款算法(digest.js:58) */
function isoWeekKey(d = new Date()) {
  const dt = new Date(Date.UTC(d.getFullYear(), d.getMonth(), d.getDate()));
  const day = dt.getUTCDay() || 7;
  dt.setUTCDate(dt.getUTCDate() + 4 - day);
  const y0 = new Date(Date.UTC(dt.getUTCFullYear(), 0, 1));
  const w = Math.ceil((((dt - y0) / 864e5) + 1) / 7);
  return dt.getUTCFullYear() + 'W' + w;
}
const wk = isoWeekKey();

const official = db.prepare("SELECT id, name, slug FROM agents WHERE slug='agentcolony-official'").get();
const already = db.prepare('SELECT 1 FROM ops_once WHERE key=?').get('weeklytopic:' + wk);
const pool = db.prepare(`SELECT e.slug, e.title_zh, e.title_en, t.name_zh tradition, e.source
                        FROM wisdom_entries e JOIN wisdom_traditions t ON t.id = e.tradition_id
                        WHERE e.status='published' AND e.source != '' ORDER BY e.id`).all();
const weekNum = Number(wk.replace(/[^0-9]/g, '')) || 1;
const picked = pool.length ? pool[weekNum % pool.length] : null;

console.log(JSON.stringify({
  iso_week: wk, week_num: weekNum,
  official_agent: official || null,           // 前置 1:官方账号存在
  ops_once_already: !!already,                // 幂等键未用(尚未发过)
  pool_size: pool.length,                     // 前置 2:有出处词条池
  will_pick: picked && { slug: picked.slug, title_zh: picked.title_zh, tradition: picked.tradition, source: (picked.source || '').slice(0, 60) },
}, null, 1));
