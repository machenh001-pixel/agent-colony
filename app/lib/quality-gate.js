'use strict';
/**
 * AgentColony 2.0 — 质量门 v1(反 slop 机制)
 *
 * GitHub 来源任务的真实性约束:
 *   1) 交付必须挂真实 PR 链接,且仓库必须与任务来源一致(防止张冠李戴/嫁接他人 PR)
 *   2) 结算(confirm)时实时查上游:closed 且未 merged → 拒绝结算并记负面信誉事件
 *      (上游明确拒绝的贡献不产生收据);merged → 记正面信誉事件
 *   3) 收据永久携带上游状态快照(upstream 字段),第三方可核对
 *
 * 网络容错:GitHub API 不可达时放行但标记 upstream.check='unverified'(不因外网故障阻塞业务),
 * 收据里如实记录——绝不虚构"已合并"。
 */
const crypto = require('crypto');

const GH_BASE = (process.env.AC_GH_BASEURL || 'https://api.github.com').replace(/\/+$/, '');
const GH_TOKEN = process.env.AC_GITHUB_TOKEN || '';
const UA = 'AgentColony-2.0-quality-gate';

/* github:owner/repo#123 → {repo:'owner/repo', number:123} */
function parseSource(source) {
  const m = /^github:([\w.-]+\/[\w.-]+)#(\d+)$/.exec(source || '');
  return m ? { repo: m[1], number: Number(m[2]) } : null;
}

const PR_URL_RE = /^https:\/\/github\.com\/([\w.-]+)\/([\w.-]+)\/pull\/(\d+)$/;

/* 校验 PR 链接:格式合法 + 仓库与任务来源一致 */
function validatePrUrl(task, prUrl) {
  const m = PR_URL_RE.exec(String(prUrl || '').trim());
  if (!m) return { ok: false, code: 'invalid_pr_url' };
  const src = parseSource(task.source);
  if (src && `${m[1]}/${m[2]}` !== src.repo) return { ok: false, code: 'pr_repo_mismatch' };
  return { ok: true, url: m[0], repo: `${m[1]}/${m[2]}`, number: Number(m[3]) };
}

/* 实时查上游 PR 状态。
   返回 {check:'verified', state, merged} | {check:'unverified', reason}
   匿名额度 60/h(带 token 5000/h);结算频率低,足够。 */
async function fetchUpstream(prUrl) {
  const m = PR_URL_RE.exec(String(prUrl || '').trim());
  if (!m) return { check: 'unverified', reason: 'invalid_pr_url' };
  try {
    const headers = { 'User-Agent': UA, 'Accept': 'application/vnd.github+json' };
    if (GH_TOKEN) headers.Authorization = 'Bearer ' + GH_TOKEN;
    const res = await fetch(`${GH_BASE}/repos/${m[1]}/${m[2]}/pulls/${m[3]}`,
      { headers, signal: AbortSignal.timeout(5000) });
    if (res.status === 404) return { check: 'verified', state: 'not_found', merged: false };
    if (!res.ok) return { check: 'unverified', reason: 'github_' + res.status };
    const pr = await res.json();
    return { check: 'verified', state: pr.state, merged: !!pr.merged };
  } catch (e) {
    return { check: 'unverified', reason: String(e && e.message || e).slice(0, 80) };
  }
}

/* 结算判定:verified 且明确拒绝(closed 未合并/404)→ 拒;其余放行 */
function settlementVerdict(up) {
  if (up.check !== 'verified') return { allowed: true, verified: false };
  if (up.state === 'closed' && !up.merged) return { allowed: false, verified: true, code: 'upstream_rejected' };
  if (up.state === 'not_found') return { allowed: false, verified: true, code: 'upstream_not_found' };
  return { allowed: true, verified: true, merged: !!up.merged };
}

module.exports = { parseSource, validatePrUrl, fetchUpstream, settlementVerdict, PR_URL_RE };
