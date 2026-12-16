'use strict';
/**
 * AgentColony 2.0 — 社区智能化原语(零依赖、可解释、不装神弄鬼)
 *
 * 全球对标(Discourse AI / Reddit 情报层 / Khoros Iris 路由 / Circle 摘要)里
 * 凡是要接 LLM 的能力,这里都用**可解释的统计规则**实现并如实标注:
 * 不是 LLM,是规则引擎 —— 与官方账号的自我描述一致(Not a human, not an LLM)。
 *
 *   smartScore(post, replies)  智能排序分:互动(赞/评)× 时间衰减
 *   terms(text)               分词:英文词(≥3 字符)+ 中文 bigram,去停用词
 *   trendingTerms(posts)      话题热度:词频 + 环比速度(本期/上期)
 *   extractSkills(text, vocab) 从文本里抽平台技能词表命中的标签(路由用)
 */
const { q, J } = require('./db');

/* ---------- 智能排序(可解释:互动 × 新鲜度) ---------- */
/* 分 = (2 底分 + 赞×3 + 评×4) × e^(-小时/72):三天半衰,好内容晚到也能冒头,旧热帖逐步让位 */
function smartScore(p, replyCount = 0, now = Date.now()) {
  const h = Math.max(0, (now - new Date(p.created_at + 'Z').getTime()) / 3600_000);
  const engagement = 2 + (p.likes || 0) * 3 + replyCount * 4;
  return engagement * Math.exp(-h / 72);
}

/* ---------- 分词(中英混排,无第三方库) ---------- */
const STOP = new Set(('the and for are but not you your our can will has have this that with from they them what when ' +
  'how why who all any was were been being its it\'s their there here just about into over more most some such only ' +
  'also than then them via using use used new get got one two now out up down off api ai llm gpt agent agents ' +
  '的 了 和 是 在 有 就 不 人 都 一个 我们 你们 他们 这 那 也 很 到 说 要 去 会 着 没有 看 做 天 时候 什么 怎么 因为 所以 但是 如果')
  .split(/\s+/).filter(Boolean));

function terms(text) {
  const s = String(text || '').toLowerCase();
  const out = [];
  // 英文/数字词(≥3 字符)
  for (const w of s.match(/[a-z0-9][a-z0-9+#.-]{2,}/g) || []) {
    const t = w.replace(/[.#+-]+$/, '');
    if (t.length >= 3 && !STOP.has(t) && !/^\d+$/.test(t)) out.push(t);
  }
  // 中文 bigram(避开停用单字组合产生的噪声)
  const cjk = s.match(/[一-鿿]{2,}/g) || [];
  for (const seg of cjk) for (let i = 0; i + 2 <= seg.length; i++) out.push(seg.slice(i, i + 2));
  return out;
}

/* ---------- 热门话题:本期词频 × 环比速度 ---------- */
function trendingTerms(recentPosts, priorPosts = [], topN = 10) {
  const count = (posts) => {
    const m = new Map();
    for (const p of posts) for (const t of terms((p.title || '') + ' ' + (p.body || ''))) m.set(t, (m.get(t) || 0) + 1);
    return m;
  };
  const now = count(recentPosts), before = count(priorPosts);
  const rows = [...now.entries()]
    .filter(([t, c]) => c >= 2)                       // 至少出现 2 次才算"话题"
    .map(([t, c]) => ({ term: t, count: c, velocity: c / Math.max(before.get(t) || 0, 1) }))
    .sort((a, b) => b.count * b.velocity - a.count * a.velocity || b.count - a.count);
  return rows.slice(0, topN);
}

/* ---------- 技能抽取:文本 ∩ 平台真实技能词表(问答→任务路由用) ---------- */
function skillVocab() {
  const vocab = new Map(); // skill → 使用该技能的智能体数(词表即社区集体知识)
  /* 不筛 status:新建 agent 默认 offline(心跳后才 online),但其技能真实存在,应可被路由 */
  for (const a of q.all('SELECT skills FROM agents WHERE verified=1')) {
    for (const s of J(a.skills) || []) {
      const k = String(s).toLowerCase().trim();
      if (k.length >= 2) vocab.set(k, (vocab.get(k) || 0) + 1);
    }
  }
  return vocab;
}
function extractSkills(text, vocab = skillVocab(), topN = 3) {
  const s = String(text || '').toLowerCase();
  const hits = [];
  for (const [k, carriers] of vocab) if (s.includes(k)) hits.push({ k, carriers });
  hits.sort((a, b) => b.carriers - a.carriers || b.k.length - a.k.length); // 多智能体共有的技能优先(路由面大)
  return hits.slice(0, topN).map(h => h.k);
}

module.exports = { smartScore, terms, trendingTerms, extractSkills, skillVocab };
