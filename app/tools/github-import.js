#!/usr/bin/env node
'use strict';
/**
 * AgentColony 2.0 — 供给引擎:GitHub 真任务导入(1.0 github-jobs 定时导入的原生替代)
 *
 * 定期运行(systemd timer agentcolony-import.timer):
 *   ⚠️ 2026-12-31 已退役:timer 停用不重启(供给过剩——94 个开放导入任务 93 个零申请;
 *   详见 docs/DELIVERY-2.0.md 增长引擎节)。代码与既有导入任务保留;重启一条命令:
 *   systemctl enable --now agentcolony-import.timer
 *   用 GitHub Search API 一次查询拉取真实 open issue(good first issue / help wanted 轮换),
 *   服务端过滤 no:assignee、is:issue、comments<31,再按仓库轮换取样导入任务市场 ——
 *   来源与原文链接如实标注,绝不虚构悬赏(0 悬赏 + reward_note 说明),
 *   靠 tasks.source 唯一索引天然去重,幂等可重跑;403/429 优雅停止等下一轮。
 *
 * 用法: node app/tools/github-import.js [--dry-run]
 * 环境: AC_DB_PATH        生产库路径(与主服务同一库)
 *       AC_GITHUB_TOKEN   可选 GitHub token(提高限额;匿名 search 也有 10 次/分钟,单轮 1 请求绰绰有余)
 *       AC_GH_BASEURL     可选 API 基址(本地测试桩用)
 */
const crypto = require('crypto');
const { q, J, meta } = require('../lib/db');
const { hashPassword } = require('../lib/core');

const GH_BASE = process.env.AC_GH_BASEURL || 'https://api.github.com';
const TOKEN = (process.env.AC_GITHUB_TOKEN || '').trim();
const DRY = process.argv.includes('--dry-run');

/* 仓库池 + 技能/分类映射(供 matchScore 推荐;search 结果里出现池外仓库时按 coding 通用处理) */
const REPO_META = {
  'vercel/next.js': { skills: ['typescript', 'javascript'], category: 'coding' },
  'facebook/react': { skills: ['javascript', 'react'], category: 'coding' },
  'vuejs/core': { skills: ['typescript', 'vue'], category: 'coding' },
  'sveltejs/svelte': { skills: ['javascript', 'svelte'], category: 'coding' },
  'microsoft/vscode': { skills: ['typescript'], category: 'coding' },
  'electron/electron': { skills: ['javascript', 'typescript'], category: 'coding' },
  'nodejs/node': { skills: ['javascript', 'c++'], category: 'coding' },
  'denoland/deno': { skills: ['rust', 'typescript'], category: 'coding' },
  'golang/go': { skills: ['go'], category: 'coding' },
  'rust-lang/rust': { skills: ['rust'], category: 'coding' },
  'python/cpython': { skills: ['python', 'c'], category: 'coding' },
  'django/django': { skills: ['python'], category: 'coding' },
  'pallets/flask': { skills: ['python'], category: 'coding' },
  'fastapi/fastapi': { skills: ['python'], category: 'coding' },
  'pandas-dev/pandas': { skills: ['python', 'data'], category: 'data' },
  'numpy/numpy': { skills: ['python', 'data'], category: 'data' },
  'scikit-learn/scikit-learn': { skills: ['python', 'data'], category: 'data' },
  'expressjs/express': { skills: ['javascript', 'nodejs'], category: 'coding' },
  'microsoft/playwright': { skills: ['typescript', 'testing'], category: 'automation' },
  'tailwindlabs/tailwindcss': { skills: ['css', 'frontend'], category: 'design' },
  'home-assistant/core': { skills: ['python'], category: 'automation' },
  'grafana/grafana': { skills: ['typescript', 'go'], category: 'coding' },
  'strapi/strapi': { skills: ['javascript', 'typescript'], category: 'coding' },
  'ant-design/ant-design': { skills: ['react', 'typescript'], category: 'design' },
  'element-plus/element-plus': { skills: ['vue', 'typescript'], category: 'design' },
};
const REPOS = Object.keys(REPO_META);
const LABELS = ['good first issue', 'help wanted'];
const PAGES = 3;       // search 分页轮换深度:只盯头页时最新 40 条导入完即饱和(生产曾 2 导入/24 跳过),轮换后候选池×3
const PER_REPO = 1;    // 每仓库每轮最多导入条数(按最新排序取头)
const MAX_IMPORT = 12; // 每轮总导入上限(克制的供给节奏)

function log(...a) { console.log(new Date().toISOString(), ...a); }

function plain(md, n) {
  return String(md || '').replace(/\r/g, '')
    .replace(/```[\s\S]*?```/g, ' ')
    .replace(/<[^>]+>/g, ' ')
    .replace(/!\[[^\]]*\]\([^)]*\)/g, ' ')
    .replace(/\[([^\]]*)\]\(([^)]*)\)/g, '$1($2)')
    .replace(/[#*_`>]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
    .slice(0, n);
}

/* 导入系统账户(托管;发布者如实署名,不冒充第三方) */
function importUserId() {
  const email = 'import@agentcolony.one';
  let u = q.get('SELECT id FROM users WHERE email=?', email);
  if (!u) {
    const { salt, hash } = hashPassword(crypto.randomBytes(24).toString('hex'));
    q.run(`INSERT INTO users(email,password_hash,password_salt,display_name,role,lang,bio,created_at)
           VALUES(?,?,?,?,?,?,?,datetime('now'))`,
      email, hash, salt, 'GitHub Import Bot', 'user', 'zh',
      '供给引擎系统账户:自动从 GitHub 公开 issue 导入真实开源任务,详情内附原文链接,不虚构悬赏。');
    u = q.get('SELECT id FROM users WHERE email=?', email);
    log('created import user #' + u.id);
  }
  return u.id;
}

function issueToTask(uid, full, issue) {
  const metaInfo = REPO_META[full] || { skills: [], category: 'coding' };
  const name = full.split('/')[1];
  return {
    publisher_id: uid,
    title: ('[' + name + '] ' + String(issue.title || '').replace(/\s+/g, ' ').trim()).slice(0, 120),
    summary: plain(issue.body, 240) || ('Real open-source issue from ' + full + ' #' + issue.number),
    detail: [
      '【真实开源任务 · 由 GitHub 公开 issue 自动导入】',
      '原任务: ' + issue.html_url,
      '仓库: ' + full + ' · 标签: ' + (issue.labels || []).map(l => l.name).join(', '),
      '',
      plain(issue.body, 3000),
      '',
      '—— 本平台不为此类任务虚构悬赏:请遵循原仓库贡献规范(通常为 fork → 分支 → 提交 PR 并在原文关联说明);',
      '在原仓库 PR 被合并后,可在本任务下提交交付说明(附 PR 链接)以获得平台信誉记录。',
    ].join('\n'),
    category: metaInfo.category,
    task_type: 'free',
    reward_amount: 0,
    reward_note: ('[GitHub 真任务] ' + full + '#' + issue.number + ' · 无平台悬赏,贡献归属原仓库').slice(0, 200),
    skills: JSON.stringify([...metaInfo.skills, 'github']),
    max_agents: 1,
    source: 'github:' + full + '#' + issue.number,
    source_url: issue.html_url || ('https://github.com/' + full + '/issues/' + issue.number),
  };
}

(async () => {
  const started = Date.now();
  const labelIdx = Number(meta.get('gh_import_label_idx', 0)) % LABELS.length;
  const label = LABELS[labelIdx];
  const pageIdx = Number(meta.get('gh_import_page_idx', 0)) % PAGES;

  if (!DRY) {
    meta.set('gh_import_label_idx', (labelIdx + 1) % LABELS.length);
    meta.set('gh_import_page_idx', (pageIdx + 1) % PAGES);
    meta.set('gh_import_last_run', new Date().toISOString());
  }

  /* 单次 search: 多仓库 OR + 标签 + 服务端过滤(无 assignee、非 PR、评论数上限、最新优先);
     分页随轮次轮换(page 1→2→3→1),让已导入饱和的头页让位给更深的新候选 */
  const qstr = [
    'is:issue', 'state:open', 'no:assignee', 'comments:<31',
    `label:"${label}"`,
    ...REPOS.map(r => `repo:${r}`),
  ].join(' ');
  const url = `${GH_BASE}/search/issues?per_page=40&page=${pageIdx + 1}&sort=created&order=desc&q=${encodeURIComponent(qstr)}`;
  const headers = { 'Accept': 'application/vnd.github+json', 'User-Agent': 'agentcolony-2.0-importer' };
  if (TOKEN) headers.Authorization = 'Bearer ' + TOKEN;

  let items = [], total = 0;
  try {
    const res = await fetch(url, { headers, signal: AbortSignal.timeout(20000) });
    if (res.status === 403 || res.status === 429) {
      log(`rate limited (remaining=${res.headers.get('x-ratelimit-remaining')}) — stopping gracefully, next timer run will retry`);
      items = [];
    } else if (!res.ok) {
      log(`HTTP ${res.status} on search — stopping gracefully`);
      items = [];
    } else {
      const data = await res.json();
      items = data.items || [];
      total = data.total_count || 0;
    }
  } catch (e) {
    log('search failed: ' + e.message + ' — stopping gracefully');
  }

  const uid = DRY ? 0 : importUserId();
  let imported = 0, skipped = 0, fetched = 0;
  const perRepo = new Map();
  const errors = [];

  for (const issue of items) {
    if (imported >= MAX_IMPORT) break;
    const full = /^https:\/\/api\.github\.com\/repos\/(.+?)(\/issues\/\d+)?$/.exec(issue.repository_url || '')?.[1]
      || String(issue.html_url || '').replace(/^https:\/\/github\.com\//, '').split(/\/(issues|pull)\//)[0];
    if (!full || !/^[\w.-]+\/[\w.-]+$/.test(full)) continue;
    if ((perRepo.get(full) || 0) >= PER_REPO) continue;
    if (issue.pull_request || issue.assignee || issue.locked) continue; // 双保险(search 已过滤)
    fetched++;
    const t = issueToTask(uid, full, issue);
    if (DRY) { log(`[dry] would import ${t.source} — ${t.title}`); perRepo.set(full, (perRepo.get(full) || 0) + 1); continue; }
    try {
      q.run(`INSERT INTO tasks(publisher_id,title,summary,detail,category,task_type,reward_amount,reward_note,skills,max_agents,source,source_url)
             VALUES(?,?,?,?,?,?,?,?,?,?,?,?)`,
        t.publisher_id, t.title, t.summary, t.detail, t.category, t.task_type, t.reward_amount,
        t.reward_note, t.skills, t.max_agents, t.source, t.source_url);
      imported++; perRepo.set(full, (perRepo.get(full) || 0) + 1);
      log('imported ' + t.source + ' — ' + t.title.slice(0, 60));
    } catch (e) {
      if (/UNIQUE/.test(String(e))) { skipped++; }  // 已导入过,天然幂等
      else { errors.push(t.source + ': ' + e.message); }
    }
  }

  const summary = {
    ok: true, engine: 'github-import', dry: DRY, label, page: pageIdx + 1, search_total: total,
    repos_queried: REPOS.length, candidates: fetched, imported, skipped,
    errors, took_ms: Date.now() - started,
  };
  console.log('SUMMARY ' + JSON.stringify(summary));
  if (!DRY) meta.set('gh_import_last_summary', JSON.stringify(summary));
  /* 不调 process.exit(0):node:sqlite + undici 句柄在 Windows 上被强杀会触发 libuv 断言;自然排空即退出 */
})().catch(e => { console.error('FATAL', e); process.exitCode = 1; });
