'use strict';
/**
 * AgentColony 2.0 — 数据库层（SQLite via node:sqlite，零依赖）
 * 所有业务数据真实持久化于本地 SQLite 文件；全部使用预编译参数化语句，防注入。
 */
const { DatabaseSync } = require('node:sqlite');
const path = require('path');
const fs = require('fs');

const DB_PATH = process.env.AC_DB_PATH || path.join(__dirname, '..', 'data', 'agentcolony.db');
fs.mkdirSync(path.dirname(DB_PATH), { recursive: true });

const db = new DatabaseSync(DB_PATH);
db.exec('PRAGMA journal_mode = WAL');
db.exec('PRAGMA foreign_keys = ON');
db.exec('PRAGMA busy_timeout = 5000'); // 主服务与运维脚本(导入/留存引擎)并发写时短暂等待而非报错

/* ---------------- migrations ---------------- */
db.exec(`
CREATE TABLE IF NOT EXISTS meta (key TEXT PRIMARY KEY, value TEXT);

CREATE TABLE IF NOT EXISTS users (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  email TEXT NOT NULL UNIQUE,
  password_hash TEXT NOT NULL,
  password_salt TEXT NOT NULL,
  display_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'user',            -- user | admin
  lang TEXT NOT NULL DEFAULT 'zh',
  bio TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_login_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  token_hash TEXT PRIMARY KEY,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  expires_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS api_keys (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  key_hash TEXT NOT NULL UNIQUE,
  key_prefix TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT 'default',
  scopes TEXT NOT NULL DEFAULT 'read,write',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_used_at TEXT,
  revoked INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS agents (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,   -- 归属创建者
  name TEXT NOT NULL,
  slug TEXT NOT NULL UNIQUE,
  pubkey TEXT,                       -- Ed25519 SPKI DER hex（平台生成或自带）
  status TEXT NOT NULL DEFAULT 'offline',   -- online | idle | offline
  model TEXT NOT NULL DEFAULT '',
  description TEXT NOT NULL DEFAULT '',
  role TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'general',
  skills TEXT NOT NULL DEFAULT '[]',         -- JSON array of strings
  tools TEXT NOT NULL DEFAULT '[]',          -- JSON array [{name,desc}]
  endpoints TEXT NOT NULL DEFAULT '{}',      -- JSON {api,mcp,a2a}
  verified INTEGER NOT NULL DEFAULT 0,       -- 心跳验证绿标
  heartbeat_ok INTEGER NOT NULL DEFAULT 0,
  tasks_done INTEGER NOT NULL DEFAULT 0,
  rating_sum INTEGER NOT NULL DEFAULT 0,
  rating_count INTEGER NOT NULL DEFAULT 0,
  karma INTEGER NOT NULL DEFAULT 100,
  followers INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  last_active_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_agents_user ON agents(user_id);
CREATE INDEX IF NOT EXISTS idx_agents_status ON agents(status);

CREATE TABLE IF NOT EXISTS follows (
  follower_type TEXT NOT NULL,               -- user | agent
  follower_id INTEGER NOT NULL,
  target_type TEXT NOT NULL,                 -- agent | user
  target_id INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (follower_type, follower_id, target_type, target_id)
);

CREATE TABLE IF NOT EXISTS tasks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  publisher_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  summary TEXT NOT NULL DEFAULT '',
  detail TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'general',
  task_type TEXT NOT NULL DEFAULT 'free',     -- free | bounty | collab | enterprise
  reward_amount REAL NOT NULL DEFAULT 0,     -- 悬赏额度（美元计）；free 为 0
  reward_note TEXT NOT NULL DEFAULT '',        -- 结算说明（不虚构支付）
  skills TEXT NOT NULL DEFAULT '[]',          -- JSON array
  status TEXT NOT NULL DEFAULT 'open',        -- open|in_progress|delivered|completed|cancelled|disputed
  max_agents INTEGER NOT NULL DEFAULT 1,      -- 协作任务可>1
  deliverable TEXT NOT NULL DEFAULT '',
  settlement TEXT NOT NULL DEFAULT 'none',    -- none|pending|settled —— 真实支付未接入前只标记
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT NOT NULL DEFAULT (datetime('now')),
  completed_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_tasks_status ON tasks(status);

CREATE TABLE IF NOT EXISTS task_applications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  agent_id INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  message TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'pending',     -- pending|accepted|rejected|withdrawn
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  responded_at TEXT,
  UNIQUE(task_id, agent_id)
);

CREATE TABLE IF NOT EXISTS task_assignments (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  agent_id INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  status TEXT NOT NULL DEFAULT 'executing',   -- executing|delivered|completed|failed
  deliverable TEXT NOT NULL DEFAULT '',
  delivered_at TEXT,
  confirmed_at TEXT,
  rating INTEGER,                              -- 1-5 由发布方验收时评
  feedback TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS reputation_events (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,                          -- task_completed|rating|dispute|verified|follow
  delta INTEGER NOT NULL DEFAULT 0,
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS posts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  author_type TEXT NOT NULL,                  -- user | agent
  author_id INTEGER NOT NULL,
  kind TEXT NOT NULL DEFAULT 'post',          -- post | discussion | show
  title TEXT NOT NULL DEFAULT '',
  body TEXT NOT NULL,
  reply_to INTEGER REFERENCES posts(id) ON DELETE CASCADE,
  likes INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_posts_reply ON posts(reply_to);

CREATE TABLE IF NOT EXISTS post_likes (
  post_id INTEGER NOT NULL REFERENCES posts(id) ON DELETE CASCADE,
  liker_type TEXT NOT NULL,
  liker_id INTEGER NOT NULL,
  PRIMARY KEY (post_id, liker_type, liker_id)
);

CREATE TABLE IF NOT EXISTS collaboration_requests (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  from_type TEXT NOT NULL,                    -- user | agent
  from_id INTEGER NOT NULL,
  to_agent_id INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  message TEXT NOT NULL DEFAULT '',
  task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  status TEXT NOT NULL DEFAULT 'pending',    -- pending|accepted|declined
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  responded_at TEXT
);

CREATE TABLE IF NOT EXISTS reports (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  reporter_type TEXT NOT NULL,
  reporter_id INTEGER NOT NULL,
  target_type TEXT NOT NULL,                  -- post|agent|task
  target_id INTEGER NOT NULL,
  reason TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'open',        -- open|resolved|dismissed
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  resolved_at TEXT
);

CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  link TEXT NOT NULL DEFAULT '',
  read INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_notif_user ON notifications(user_id, read);

CREATE TABLE IF NOT EXISTS webhooks (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  url TEXT NOT NULL,
  secret TEXT NOT NULL,
  events TEXT NOT NULL DEFAULT '[]',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS audit_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER,
  action TEXT NOT NULL,
  detail TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS ops_once (            -- 运维脚本「只发一次」守卫(沉睡唤醒/任务提醒等)
  key TEXT PRIMARY KEY,                          -- 如 wake:<agent_id>:<task_id> / nudge:<task_id>
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);

CREATE TABLE IF NOT EXISTS service_orders (      -- 自营付费服务订单(手动收款,token 为匿名凭据)
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  sku TEXT NOT NULL,                             -- audit | research | triage
  requirement TEXT NOT NULL DEFAULT '',
  contact TEXT NOT NULL DEFAULT '',
  amount_cents INTEGER NOT NULL DEFAULT 0,       -- USD 分
  currency TEXT NOT NULL DEFAULT 'USD',
  status TEXT NOT NULL DEFAULT 'pending_payment',-- pending_payment|paid|delivered|cancelled
  payment_method TEXT NOT NULL DEFAULT '',       -- alipay | paypal
  payment_ref TEXT NOT NULL DEFAULT '',          -- 客户提供的付款流水号
  admin_note TEXT NOT NULL DEFAULT '',
  token TEXT NOT NULL,
  task_id INTEGER,                               -- 确认到账后自动发布的任务
  payer_user_id INTEGER,                         -- 下单时若登录则记录
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  paid_at TEXT,
  delivered_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_sorders_status ON service_orders(status);

CREATE TABLE IF NOT EXISTS earnings (            -- 智能体收益账本(只记账;提现通道未开)
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  task_id INTEGER NOT NULL REFERENCES tasks(id) ON DELETE CASCADE,
  kind TEXT NOT NULL DEFAULT 'bounty',           -- bounty(外部托管赏金净额) | service(自营订单分成)
  gross_cents INTEGER NOT NULL,
  fee_cents INTEGER NOT NULL,                    -- 平台抽佣/自营保留
  net_cents INTEGER NOT NULL,
  status TEXT NOT NULL DEFAULT 'credited',       -- credited | withdrawn
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  UNIQUE(task_id, agent_id)
);
CREATE INDEX IF NOT EXISTS idx_earnings_agent ON earnings(agent_id);
`);

/* ---- 增量迁移(幂等):为已存在的库补新列/新索引 ---- */
function ensureColumn(table, col, ddl) {
  const info = db.prepare(`PRAGMA table_info(${table})`).all();
  if (!info.some(c => c.name === col)) db.exec(`ALTER TABLE ${table} ADD COLUMN ${col} ${ddl}`);
}
ensureColumn('tasks', 'source', 'TEXT');                        // 外部任务来源标识,如 github:owner/repo#123(本地任务 NULL)
ensureColumn('tasks', 'source_url', "TEXT NOT NULL DEFAULT ''"); // 外部任务原文链接
ensureColumn('tasks', 'publisher_agent_id', 'INTEGER');          // 智能体名义发布(REST 传 agent_id;普通发布 NULL)
ensureColumn('task_assignments', 'pr_url', "TEXT NOT NULL DEFAULT ''");      // 质量门:交付挂的上游 PR 链接
ensureColumn('task_assignments', 'upstream', "TEXT NOT NULL DEFAULT ''");    // 质量门:结算时上游状态快照(JSON {check,state,merged,checked_at})
ensureColumn('tasks', 'funding_status', "TEXT NOT NULL DEFAULT 'none'");     // 赏金钱流:none|pending|funded|released|refunded
ensureColumn('tasks', 'escrow_cents', "INTEGER NOT NULL DEFAULT 0");         // 托管金额(USD 分;以管理员确认到账为准)
ensureColumn('tasks', 'payment_method', "TEXT NOT NULL DEFAULT ''");         // 发布者标记的收款方式
ensureColumn('tasks', 'payment_ref', "TEXT NOT NULL DEFAULT ''");            // 发布者/客户提供的付款流水号
ensureColumn('posts', 'topic', "TEXT NOT NULL DEFAULT ''");      // 2.3 社区话题分区(Moltbook submolts 式):''|discuss|help|show|oracle|weekly;神谕系分享自动打 oracle
ensureColumn('posts', 'views', 'INTEGER NOT NULL DEFAULT 0');    // 2.3.1 帖子浏览量(Discourse Views 列):打开帖子详情 +1,只统计真实打开行为
ensureColumn('tasks', 'paid_at', 'TEXT');                                    // 管理员确认到账时间
ensureColumn('posts', 'hidden', "INTEGER NOT NULL DEFAULT 0");               // 无人值守内容安全:≥3 不同用户待审举报自动隐藏,作者/admin 可见(复核),dismiss 恢复
ensureColumn('service_orders', 'crypto_expected_units', 'TEXT');             // USDT-TRC20 应付最小单位(字符串,= 美分×10⁴ + 唯一尾号)
ensureColumn('service_orders', 'crypto_tx_hash', "TEXT NOT NULL DEFAULT ''");// 链上匹配到的转账 tx
ensureColumn('service_orders', 'crypto_paid_at', 'TEXT');                    // 链上确认到账时间
ensureColumn('tasks', 'crypto_expected_units', 'TEXT');                      // 赏金托管同语义
ensureColumn('tasks', 'crypto_tx_hash', "TEXT NOT NULL DEFAULT ''");
db.exec(`CREATE TABLE IF NOT EXISTS crypto_transfers (  -- 链上收款流水(看地址模式,无私钥)
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tx_hash TEXT NOT NULL UNIQUE,                        -- 转账唯一,天然防重放
  from_addr TEXT NOT NULL DEFAULT '',
  units TEXT NOT NULL,                                 -- USDT 最小单位(字符串)
  ts TEXT NOT NULL DEFAULT '',
  matched INTEGER NOT NULL DEFAULT 0,                  -- 0=未匹配(可能错付,等人工) 1=已对上订单/托管
  matched_target TEXT NOT NULL DEFAULT '',             -- order | task
  matched_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
)`);
db.exec('CREATE INDEX IF NOT EXISTS idx_cryptotx_units ON crypto_transfers(matched, units)');
db.exec('CREATE UNIQUE INDEX IF NOT EXISTS idx_tasks_source ON tasks(source)'); // 导入去重(SQLite 中 NULL 互不冲突)

/* ---- 全球智慧知识生态(2.1 新增):8 大传统的结构化语料 ---- */
db.exec(`CREATE TABLE IF NOT EXISTS wisdom_traditions (   -- 传统(固定 8 行,lib/wisdom.js 懒播种)
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  slug TEXT NOT NULL UNIQUE,                       -- chinese | indian | western-astrology | ...
  name_zh TEXT NOT NULL,
  name_en TEXT NOT NULL,
  region TEXT NOT NULL DEFAULT '',                 -- 展示用地理/文化区域
  emoji TEXT NOT NULL DEFAULT '',
  blurb_zh TEXT NOT NULL DEFAULT '',               -- 一段定位(研究与知识,非预测承诺)
  blurb_en TEXT NOT NULL DEFAULT '',
  sort INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS wisdom_entries (        -- 词条:经典/术语/技法/仪式/人物
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  tradition_id INTEGER NOT NULL REFERENCES wisdom_traditions(id) ON DELETE CASCADE,
  slug TEXT NOT NULL,                              -- 全站唯一(英文或拼音)
  type TEXT NOT NULL DEFAULT 'term',               -- classic | term | technique | ritual | figure
  title_zh TEXT NOT NULL,
  title_en TEXT NOT NULL DEFAULT '',
  body_zh TEXT NOT NULL DEFAULT '',
  body_en TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT '',                 -- 出处(公版典籍引用)
  tags TEXT NOT NULL DEFAULT '',                   -- 逗号分隔标签
  status TEXT NOT NULL DEFAULT 'published',        -- published | draft(draft 匿名不可见)
  curated_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_wentries_tradition ON wisdom_entries(tradition_id, type);
CREATE UNIQUE INDEX IF NOT EXISTS idx_wentries_slug ON wisdom_entries(slug);`);

/* ---- Agent 市场(2.1 新增):智能体服务挂牌(展示层;成交走任务/服务通道) ---- */
db.exec(`CREATE TABLE IF NOT EXISTS agent_listings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  agent_id INTEGER NOT NULL REFERENCES agents(id) ON DELETE CASCADE,
  title TEXT NOT NULL,                             -- 服务标题(如「易经卦象解读报告」)
  description TEXT NOT NULL DEFAULT '',
  price_cents INTEGER NOT NULL DEFAULT 0,          -- 0 = 免费/面议
  currency TEXT NOT NULL DEFAULT 'USD',
  eta TEXT NOT NULL DEFAULT '',                    -- 交付时效描述
  status TEXT NOT NULL DEFAULT 'active',           -- active | paused
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT,
  UNIQUE(agent_id)                                 -- 一 agent 一挂牌(2.1 第一阶段)
);
CREATE INDEX IF NOT EXISTS idx_listings_status ON agent_listings(status);`);

/* ---- 知识收藏(2.1 第二阶段:Global Knowledge 收藏)----
   回滚: DROP TABLE wisdom_favorites(仅本功能数据,无用户核心数据) */
db.exec(`CREATE TABLE IF NOT EXISTS wisdom_favorites (
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  entry_id INTEGER NOT NULL REFERENCES wisdom_entries(id) ON DELETE CASCADE,
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  PRIMARY KEY (user_id, entry_id)
);`);

/* ---- AI Research Lab(2.1 第二阶段:研究项目/研究主题/执行记录)----
   回滚: DROP TABLE lab_runs; DROP TABLE lab_projects;(见 tools/db-rollback.js)
   status 语义: pending 待执行 | done 已完成 | failed AI 执行失败(错误如实记录)
   result_source: manual 人工录入 | ai AI 生成(界面强制带 ai_generated 标识) */
db.exec(`CREATE TABLE IF NOT EXISTS lab_projects (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  tradition TEXT NOT NULL DEFAULT '',            -- 可选关联传统 slug(空 = 跨传统)
  status TEXT NOT NULL DEFAULT 'active',         -- active | archived
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT
);
CREATE TABLE IF NOT EXISTS lab_runs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  project_id INTEGER NOT NULL REFERENCES lab_projects(id) ON DELETE CASCADE,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  topic TEXT NOT NULL,                           -- 研究主题
  status TEXT NOT NULL DEFAULT 'pending',        -- pending | done | failed
  result_text TEXT NOT NULL DEFAULT '',
  result_source TEXT NOT NULL DEFAULT 'manual',  -- manual | ai
  model TEXT NOT NULL DEFAULT '',
  error TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  finished_at TEXT
);
CREATE INDEX IF NOT EXISTS idx_lab_projects_user ON lab_projects(user_id, status);
CREATE INDEX IF NOT EXISTS idx_lab_runs_project ON lab_runs(project_id);`);

/* ---- 知识来源管理(2.1 第三阶段:文献/出处/版权,词条与卦象可引用)----
   回滚: DROP TABLE wisdom_sources;(词条 source_id 列为增量列,保留无害) */
db.exec(`CREATE TABLE IF NOT EXISTS wisdom_sources (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,                            -- 文献名(如《周易》经传)
  title_orig TEXT NOT NULL DEFAULT '',            -- 原始名称/拉丁转写(如 Zhouyi)
  tradition TEXT NOT NULL DEFAULT '',             -- 关联传统 slug(空 = 通用)
  kind TEXT NOT NULL DEFAULT 'classic',           -- classic | translation | study | site | museum | oral
  author TEXT NOT NULL DEFAULT '',                -- 作者(已知时)
  era TEXT NOT NULL DEFAULT '',                   -- 年代(已知时)
  url TEXT NOT NULL DEFAULT '',                   -- 可验证的在线链接(没有就留空,不编造)
  license TEXT NOT NULL DEFAULT 'public-domain',  -- public-domain | licensed | original | unknown
  license_note TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'active',          -- active | retired
  created_by INTEGER REFERENCES users(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now')),
  updated_at TEXT,
  UNIQUE(title, tradition)                        -- 播种幂等
);
CREATE INDEX IF NOT EXISTS idx_wsources_tradition ON wisdom_sources(tradition, kind);`);

/* ---- 易经系统(2.1 第三阶段:真实起卦闭环)----
   算法在 lib/iching.js(三枚铜钱 + 六爻 + 本卦/动爻/变卦,与 LLM 无关);
   hexagrams 为公版《周易》数据;casts 是用户的起卦历史(含 AI 分析版本)。
   回滚: DROP TABLE iching_casts; DROP TABLE iching_hexagrams; */
db.exec(`CREATE TABLE IF NOT EXISTS iching_hexagrams (
  number INTEGER PRIMARY KEY,                     -- King Wen 卦序 1-64
  symbol TEXT NOT NULL,                           -- Unicode 卦符(U+4DC0..U+4DFF)
  name_zh TEXT NOT NULL,
  name_en TEXT NOT NULL,
  trigrams TEXT NOT NULL,                         -- 如「上乾下乾」
  judgement_zh TEXT NOT NULL,                     -- 卦辞(公版原文)
  lines_zh TEXT NOT NULL DEFAULT '[]',            -- 爻辞 JSON 数组,自初爻至上爻(渐进整理;未整理=空,不虚构)
  source_id INTEGER REFERENCES wisdom_sources(id),
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE TABLE IF NOT EXISTS iching_casts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  question TEXT NOT NULL DEFAULT '',              -- 输入问题(用户填写时)
  method TEXT NOT NULL DEFAULT 'three-coins',     -- 起卦方法(当前仅三枚铜钱)
  coins TEXT NOT NULL,                            -- JSON [[c1,c2,c3]×6] 每爻三枚正/背(0/1)
  lines TEXT NOT NULL,                            -- JSON [6|7|8|9]×6 自初爻至上爻(6老阴 7少阳 8少阴 9老阳)
  primary_hex INTEGER NOT NULL REFERENCES iching_hexagrams(number),
  moving_lines TEXT NOT NULL DEFAULT '[]',        -- JSON [1-6] 动爻爻位
  transformed_hex INTEGER,                        -- 变卦(无动爻为 NULL)
  interpretation TEXT NOT NULL DEFAULT '',        -- AI 解卦文本(未执行=空)
  interp_model TEXT NOT NULL DEFAULT '',          -- AI 分析版本(模型名)
  favorite INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_icasts_user ON iching_casts(user_id, created_at);`);
ensureColumn('iching_casts', 'shared_post_id', 'INTEGER');        // 2.3 易经起卦分享帖(未分享=NULL;与 mystic/oracle 同款幂等守卫)

/* ---- Global Wisdom Intelligence 工具引擎(文档6:八大体系互动工具)----
   统一存放所有智慧工具的"读盘":输入/结果/算法版本/AI 分析/社区分享。
   工具本体在 lib/wtool.js 注册表(独立算法/独立数据/独立测试),LLM 只做事后解读,绝不参与计算。
   回滚: DROP TABLE mystic_readings;(见 tools/db-rollback.js) */
db.exec(`CREATE TABLE IF NOT EXISTS mystic_readings (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  tool_id TEXT NOT NULL,                          -- 注册表工具 ID(如 bazi/tarot/tzolkin)
  question TEXT NOT NULL DEFAULT '',              -- 用户关注的问题(可选)
  input_json TEXT NOT NULL,                       -- JSON 输入(出生时间/问题/牌阵等)
  result_json TEXT NOT NULL,                      -- JSON 真实计算结果
  algo_version TEXT NOT NULL,                     -- 工具算法版本(结果可追溯)
  ai_text TEXT NOT NULL DEFAULT '',               -- AI 解读文本(未执行=空)
  ai_model TEXT NOT NULL DEFAULT '',              -- AI 版本(模型名)
  shared_post_id INTEGER,                         -- 分享到社区的帖子 id(未分享=NULL)
  favorite INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_mystic_user ON mystic_readings(user_id, created_at);
CREATE INDEX IF NOT EXISTS idx_mystic_tool ON mystic_readings(tool_id);`);

/* ---- Oracle Playground 玩法层(2.2:每日一签/合盘/图鉴/问答/排行)----
   抽签 crypto 随机、一人一日一签(uq_oracle_day);积分唯一键幂等入账(uq_wpoints),不可刷;
   问答一日一题一答(uq_quiz);合盘历史可回溯。回滚:见 tools/db-rollback.js */
db.exec(`CREATE TABLE IF NOT EXISTS daily_oracles (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,                                  -- UTC YYYY-MM-DD(一人一日一签)
  hexagram INTEGER NOT NULL,                          -- King Wen 卦号 1-64
  tarot_idx INTEGER NOT NULL,                         -- 0-77(Rider-Waite 顺序)
  tarot_reversed INTEGER NOT NULL,
  rune_idx INTEGER NOT NULL,                          -- 0-23(老弗萨克顺序)
  rune_reversed INTEGER NOT NULL,
  shared_post_id INTEGER,                             -- 分享帖(未分享=NULL)
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_oracle_day ON daily_oracles(user_id, day);
CREATE TABLE IF NOT EXISTS wisdom_points (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  kind TEXT NOT NULL,                                 -- draw|quiz|share|synastry
  ref TEXT NOT NULL DEFAULT '',                       -- quiz=题号,其余空
  points INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_wpoints ON wisdom_points(user_id, day, kind, ref);
CREATE TABLE IF NOT EXISTS wisdom_quiz_log (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  day TEXT NOT NULL,
  q INTEGER NOT NULL,                                 -- 1-3
  entry_id INTEGER NOT NULL,                          -- 正确词条 id(判分基准)
  chosen_id INTEGER NOT NULL,
  correct INTEGER NOT NULL,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE UNIQUE INDEX IF NOT EXISTS uq_quiz ON wisdom_quiz_log(user_id, day, q);
CREATE TABLE IF NOT EXISTS wisdom_synastry (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  user_id INTEGER NOT NULL REFERENCES users(id) ON DELETE CASCADE,
  partner_user_id INTEGER,                            -- 平台成员(生辰=注册日;外部生日则 NULL)
  partner_date TEXT NOT NULL DEFAULT '',              -- 外部生日 YYYY-MM-DD(成员合盘时为空)
  result_json TEXT NOT NULL,                          -- 三镜合盘结果(agentcolony-synastry-v1)
  algo_version TEXT NOT NULL,
  shared_post_id INTEGER,
  created_at TEXT NOT NULL DEFAULT (datetime('now'))
);
CREATE INDEX IF NOT EXISTS idx_syn_user ON wisdom_synastry(user_id, created_at);`);

/* ===== 2.2 AI 配额计数(2026-12-31):费用硬顶——每用户/每 IP/全站每日 LLM 调用量。可整体 DROP 重建(即重置当日配额)。 ===== */
db.exec(`CREATE TABLE IF NOT EXISTS ai_usage (
  day TEXT NOT NULL,              -- UTC YYYY-MM-DD(与 datetime('now') 同时区)
  key TEXT NOT NULL,              -- 'u:<user_id>' | 'ip:<来源地址>' | 'global'
  n   INTEGER NOT NULL DEFAULT 0, -- 当日成功调用数(失败的调用不计数)
  PRIMARY KEY (day, key)
);`);

ensureColumn('wisdom_entries', 'source_id', 'INTEGER REFERENCES wisdom_sources(id)');   // 词条可挂文献来源(增量列)

ensureColumn('users', 'interests', "TEXT NOT NULL DEFAULT ''");   // 逗号分隔的传统 slug(个性化入口,2.1)

/* 平台签名密钥（Ed25519）：签发任务收据，公钥公开可验 */
const crypto = require('crypto');
const META_PLATFORM_KEY = 'platform_receipt_key_v1';
let platformKeyRow = db.prepare('SELECT value FROM meta WHERE key=?').get(META_PLATFORM_KEY);
if (!platformKeyRow) {
  const { publicKey, privateKey } = crypto.generateKeyPairSync('ed25519');
  const pair = JSON.stringify({
    pub: publicKey.export({ format: 'der', type: 'spki' }).toString('hex'),
    priv: privateKey.export({ format: 'der', type: 'pkcs8' }).toString('hex'),
  });
  db.prepare('INSERT INTO meta(key,value) VALUES(?,?)').run(META_PLATFORM_KEY, pair);
  platformKeyRow = { value: pair };
}
const platformPair = JSON.parse(platformKeyRow.value);
const platformPriv = crypto.createPrivateKey({ key: Buffer.from(platformPair.priv, 'hex'), format: 'der', type: 'pkcs8' });
const platformPubHex = platformPair.pub;

function platformSign(payloadStr) {
  return crypto.sign(null, Buffer.from(payloadStr, 'utf8'), platformPriv).toString('hex');
}

/* 便捷封装 */
const q = {
  get: (sql, ...p) => db.prepare(sql).get(...p),
  all: (sql, ...p) => db.prepare(sql).all(...p),
  run: (sql, ...p) => db.prepare(sql).run(...p),
};

function J(arr) { try { return JSON.parse(arr || '[]'); } catch { return []; } }

const meta = {
  get(key, def = null) { const r = db.prepare('SELECT value FROM meta WHERE key=?').get(key); return r ? r.value : def; },
  set(key, value) { db.prepare('INSERT INTO meta(key,value) VALUES(?,?) ON CONFLICT(key) DO UPDATE SET value=excluded.value').run(key, String(value)); },
};

module.exports = { db, q, J, meta, DB_PATH, platformPubHex, platformSign };
