'use strict';
/**
 * AgentColony 2.1 — 平台 LLM 客户端(零依赖:Node ≥22 内置 fetch)
 *
 * 用途:全球智慧知识生态的 AI 解读(oracle)。约束:
 *  - 不引入任何 npm 包(网站运行时零依赖红线)。
 *  - 密钥只走环境变量 AC_LLM_API_KEY(生产放 /etc/agentcolony2.env,同 AC_SESSION_SECRET);
 *    未配置时 available()=false,调用方返回 503 llm_not_configured —— 绝不静默假装成功。
 *  - 不发送 temperature/top_p/top_k(2026-10-21 起 400)。
 *  - 每次输出必须由调用方标注 ai_generated + 免责声明(研究定位,非预测承诺)。
 */
const { HttpError } = require('./core');

const BASE = () => (process.env.AC_LLM_BASEURL || 'https://api.anthropic.com').replace(/\/+$/, '');
const MODEL = () => process.env.AC_LLM_MODEL || 'claude-opus-5-5';
/* 协议:anthropic(默认,/v1/messages)| openai(OpenAI 兼容 /chat/completions,含智谱 GLM、
   DeepSeek、月之暗面等国产与中转端点)。鉴权分别是 x-api-key 与 Bearer。 */
const PROTOCOL = () => (process.env.AC_LLM_PROTOCOL === 'openai' ? 'openai' : 'anthropic');

function available() { return !!process.env.AC_LLM_API_KEY; }

/** 单轮问答。返回 {text, model, usage}。失败抛 HttpError(502 llm_*)。 */
async function ask({ system, prompt, max_tokens }) {
  const key = process.env.AC_LLM_API_KEY;
  if (!key) throw new HttpError(503, 'llm_not_configured');
  const mt = Math.min(Math.max(Number(max_tokens) || 2048, 256), 8192); // 短输出场景:默认 2048,可调 256..8192
  const ac = new AbortController();
  const timer = setTimeout(() => ac.abort(), 60_000); // 60s 上限,防悬挂占用请求
  const sys = String(system || '').slice(0, 8000);
  const user = String(prompt || '').slice(0, 24000);
  let res;
  try {
    res = PROTOCOL() === 'openai'
      ? await fetch(BASE() + '/chat/completions', {
          method: 'POST', signal: ac.signal,
          headers: { 'content-type': 'application/json', authorization: 'Bearer ' + key },
          body: JSON.stringify({
            model: MODEL(), max_tokens: mt,
            messages: [{ role: 'system', content: sys }, { role: 'user', content: user }],
          }),
        })
      : await fetch(BASE() + '/v1/messages', {
          method: 'POST', signal: ac.signal,
          headers: {
            'content-type': 'application/json',
            'x-api-key': key,
            'anthropic-version': '2023-06-01',
          },
          body: JSON.stringify({
            model: MODEL(), max_tokens: mt,
            system: sys,
            messages: [{ role: 'user', content: user }],
          }),
        });
  } catch (e) {
    if (e && e.name === 'AbortError') throw new HttpError(502, 'llm_timeout');
    throw new HttpError(502, 'llm_unreachable');
  } finally {
    clearTimeout(timer);
  }
  if (!res.ok) {
    console.error('[llm] upstream', res.status, (await res.text()).slice(0, 300)); // 吞错必须至少留痕
    throw new HttpError(502, res.status === 401 ? 'llm_auth_failed' : 'llm_upstream_error');
  }
  const data = await res.json().catch(() => null);
  if (!data) throw new HttpError(502, 'llm_bad_response');
  if (PROTOCOL() === 'openai') {
    const msg = data.choices?.[0]?.message;
    const text = String(msg?.content ?? '').trim(); // GLM 思维链在 reasoning_content,答案在 content,绝不混入
    if (!text) throw new HttpError(502, 'llm_empty');
    return { text, model: data.model || MODEL(), usage: data.usage || null };
  }
  if (!Array.isArray(data.content)) throw new HttpError(502, 'llm_bad_response');
  if (data.stop_reason === 'refusal') throw new HttpError(502, 'llm_refused');
  const text = data.content.filter((b) => b && b.type === 'text').map((b) => b.text).join('\n').trim();
  if (!text) throw new HttpError(502, 'llm_empty');
  return { text, model: data.model || MODEL(), usage: data.usage || null };
}

/* ---------- AI 每日配额(2026-12-31):费用硬顶 ----------
 * 三个上限都走环境变量,未设用默认;设为 0 = 紧急停用该池:
 *   AC_LLM_USER_DAILY(默认 10)登录用户,跨全部 AI 功能统一计
 *   AC_LLM_ANON_DAILY(默认 3)匿名来源地址(wisdom interpret 匿名可用)
 *   AC_LLM_GLOBAL_DAILY(默认 200)全站所有 AI 调用合计,绝对钱包上限
 * 计数持久化 ai_usage 表(重启/部署不重置,UTC 日切)。gate 在调用前检查;
 * charge 只在 LLM 成功返回后执行——上游失败不花用户的额度。 */
const QUOTA_DAY = () => new Date().toISOString().slice(0, 10);
const numEnv = (name, def) => {
  const n = Number(process.env[name]);
  return process.env[name] === undefined || process.env[name] === '' || Number.isNaN(n) ? def : Math.max(0, Math.floor(n));
};
const USER_DAILY = () => numEnv('AC_LLM_USER_DAILY', 10);
const ANON_DAILY = () => numEnv('AC_LLM_ANON_DAILY', 3);
const GLOBAL_DAILY = () => numEnv('AC_LLM_GLOBAL_DAILY', 200);

function usageOf(day, key) {
  const { q } = require('./db'); // 懒加载:纯 CLI 场景不触库
  return Number((q.get('SELECT n FROM ai_usage WHERE day=? AND key=?', day, key) || {}).n) || 0;
}
/** 调用前检查。超限抛 429 ai_daily_limit(该池当日用尽)/ ai_budget_exhausted(全站当日用尽)。 */
function quotaGate(key) {
  const day = QUOTA_DAY();
  if (usageOf(day, 'global') >= GLOBAL_DAILY()) throw new HttpError(429, 'ai_budget_exhausted');
  const cap = key.startsWith('u:') ? USER_DAILY() : key.startsWith('ip:') ? ANON_DAILY() : USER_DAILY();
  if (usageOf(day, key) >= cap) throw new HttpError(429, 'ai_daily_limit');
}
/** LLM 成功返回后计数(用户池 + 全站池各 +1;失败路径不调用)。 */
function quotaCharge(key) {
  const { q } = require('./db');
  const day = QUOTA_DAY();
  q.run('INSERT INTO ai_usage(day,key,n) VALUES(?,?,1) ON CONFLICT(day,key) DO UPDATE SET n=n+1', day, key);
  q.run('INSERT INTO ai_usage(day,key,n) VALUES(?,?,1) ON CONFLICT(day,key) DO UPDATE SET n=n+1', day, 'global');
}
/** 健康报告用:当日用量与上限(只读,不含密钥)。 */
function quotaSummary() {
  const day = QUOTA_DAY();
  return {
    day, protocol: PROTOCOL(), model: MODEL(), configured: available(),
    global_used: usageOf(day, 'global'), global_cap: GLOBAL_DAILY(),
    user_cap: USER_DAILY(), anon_cap: ANON_DAILY(),
  };
}

module.exports = { available, ask, MODEL, quotaGate, quotaCharge, quotaSummary };
