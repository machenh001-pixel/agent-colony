'use strict';
/**
 * AgentColony 2.2 — Oracle Playground 引擎(每日一签 / 合盘 / 图鉴 / 问答 / 排行榜)
 *
 * 设计原则(与 38 工具同一立场):
 *   - 抽签一律后端 crypto 安全随机,LLM 永不参与;
 *   - 合盘三镜(生肖/星座四要素/生命灵数)全部是可复算的确定性公式,逐镜披露来源;
 *   - 「评分」是本站约定的聚合口径(传统符号的趣味视角),如实标注,不冒充科学结论;
 *   - 每日一人一签:《蒙》"初筮告,再三渎,渎则不告"——同日重求返回同一签;
 *   - 每日问答从 wisdom_entries(published)确定性选题,全站同日同题(排行榜公平可比)。
 */
const crypto = require('crypto');
const { q } = require('./db');
const I = require('./iching');
const { TAROT, RUNES, LENORMAND } = require('./tools/divination');

const ALGO = 'oracle-v1';

/* ── 日期口径:全站按 UTC 日(YYYY-MM-DD),与 datetime('now') 一致 ────────── */
function today(now) { return new Date(now || Date.now()).toISOString().slice(0, 10); }
function dayShift(day, n) {
  const d = new Date(day + 'T00:00:00Z');
  d.setUTCDate(d.getUTCDate() + n);
  return d.toISOString().slice(0, 10);
}

/* FNV-1a 确定性哈希(选题用,非安全用途);必须 Math.imul——浮点乘超 2^53 丢低位会塌缩成碰撞 */
function fnv(str) {
  let h = 0x811c9dc5;
  for (let i = 0; i < str.length; i++) { h ^= str.charCodeAt(i); h = Math.imul(h, 0x01000193) >>> 0; }
  return h >>> 0;
}

/* ── 每日一签:三签一体(卦 + 塔罗 + 如尼),crypto 随机,一人一日 ────────── */
function drawLots() {
  return {
    hexagram: crypto.randomInt(1, 65),          // King Wen 1-64
    tarot_idx: crypto.randomInt(0, TAROT.length),
    tarot_reversed: crypto.randomInt(2),
    rune_idx: crypto.randomInt(0, RUNES.length),
    rune_reversed: crypto.randomInt(2),
  };
}
function lotsJson(row) {
  const hex = I.hexJson(I.HEXAGRAMS.find((h) => h.n === row.hexagram));
  const card = TAROT[row.tarot_idx];
  const rune = RUNES[row.rune_idx];
  const runeHasRev = rune[3] !== null;
  const cardRev = !!row.tarot_reversed;
  const runeRev = runeHasRev && !!row.rune_reversed;
  return {
    day: row.day,
    hexagram: {
      number: hex.number, symbol: hex.symbol, name_zh: hex.name_zh, name_en: hex.name_en,
      judgement_zh: hex.judgement_zh, trigrams: hex.trigrams,
    },
    tarot: {
      name_zh: card.name_zh, name_en: card.name_en, arcana: card.arcana,
      suit_zh: card.suit_zh || null, reversed: cardRev,
      meaning_zh: cardRev ? card.rev_zh : card.up_zh,
    },
    rune: {
      name_zh: rune[1], name_en: rune[0], reversed: runeRev,
      meaning_zh: runeRev ? rune[3] : rune[2],
    },
  };
}

/* 连击:从今天往回数连续有签的天数(今天没签则从昨天起算的连击仍保留展示为 best) */
function streakOf(userId, day) {
  const days = new Set(q.all('SELECT day FROM daily_oracles WHERE user_id=?', userId).map((r) => r.day));
  let streak = 0;
  let d = day;
  if (!days.has(d)) d = dayShift(d, -1);          // 今天还没求:昨天的连击照常展示
  while (days.has(d)) { streak++; d = dayShift(d, -1); }
  return streak;
}
function bestStreakOf(userId) {
  const days = q.all('SELECT day FROM daily_oracles WHERE user_id=? ORDER BY day', userId).map((r) => r.day);
  let best = 0, cur = 0, prev = null;
  for (const d of days) {
    cur = prev && dayShift(prev, 1) === d ? cur + 1 : 1;
    if (cur > best) best = cur;
    prev = d;
  }
  return best;
}

/* ── 积分:唯一键(user, day, kind, ref)幂等入账 ────────────────────────── */
const POINT_RULES = { draw: 5, quiz: 2, share: 1, synastry: 1 }; // quiz ref=题号;每日 draw/share/synastry 天然一次
function award(userId, day, kind, ref, points) {
  const r = q.run('INSERT OR IGNORE INTO wisdom_points(user_id,day,kind,ref,points) VALUES(?,?,?,?,?)',
    userId, day, kind, String(ref ?? ''), points);
  return Number(r.changes) === 1; // false = 已入账过(幂等)
}
function pointsTotal(userId, sinceDay) {
  const row = sinceDay
    ? q.get('SELECT COALESCE(SUM(points),0) s FROM wisdom_points WHERE user_id=? AND day>=?', userId, sinceDay)
    : q.get('SELECT COALESCE(SUM(points),0) s FROM wisdom_points WHERE user_id=?', userId);
  return row.s;
}

/* ── 合盘:三镜确定性公式(生日→生肖/星座/生命灵数) ────────────────────── */
const ZODIAC_CN = ['鼠', '牛', '虎', '兔', '龙', '蛇', '马', '羊', '猴', '鸡', '狗', '猪'];
const ZODIAC_EN = ['Rat', 'Ox', 'Tiger', 'Rabbit', 'Dragon', 'Snake', 'Horse', 'Goat', 'Monkey', 'Rooster', 'Dog', 'Pig'];
const LIUHE = { 0: 1, 1: 0, 2: 11, 11: 2, 3: 10, 10: 3, 4: 9, 9: 4, 5: 8, 8: 5, 6: 7, 7: 6 };        // 子丑 寅亥 卯戌 辰酉 巳申 午未
const SANHE = [[8, 0, 4], [2, 6, 10], [5, 9, 1], [11, 3, 7]];                                        // 申子辰 寅午戌 巳酉丑 亥卯未
const CHONG = { 0: 6, 6: 0, 1: 7, 7: 1, 2: 8, 8: 2, 3: 9, 9: 3, 4: 10, 10: 4, 5: 11, 11: 5 };         // 子午 丑未 寅申 卯酉 辰戌 巳亥

const SUN_SIGNS = [ // [星座, en, 起月.日, 元素](通行热带黄道约定日期;边界年际微差,已作局限披露)
  ['白羊', 'Aries', 3.21, 'fire'], ['金牛', 'Taurus', 4.20, 'earth'], ['双子', 'Gemini', 5.21, 'air'],
  ['巨蟹', 'Cancer', 6.22, 'water'], ['狮子', 'Leo', 7.23, 'fire'], ['处女', 'Virgo', 8.23, 'earth'],
  ['天秤', 'Libra', 9.23, 'air'], ['天蝎', 'Scorpio', 10.24, 'water'], ['射手', 'Sagittarius', 11.23, 'fire'],
  ['摩羯', 'Capricorn', 12.22, 'earth'], ['水瓶', 'Aquarius', 1.20, 'air'], ['双鱼', 'Pisces', 2.19, 'water'],
];
const ELEM_ZH = { fire: '火·行动', earth: '土·务实', air: '风·思维', water: '水·情感' };
const ELEM_PAIR = { // 同类相融;风助火/水土相养为传统通行说法;其余为本站约定的中性表述。键=两元素字母序
  same: { score: 90, zh: '同元素相融,节奏天然合拍' },
  'air-fire': { score: 80, zh: '风助火势——激发与表达互相成全' },
  'earth-water': { score: 80, zh: '水土相养——滋养与边界互相成全' },
  'earth-fire': { score: 55, zh: '火土相炼——热度与稳健需要磨合' },
  'fire-water': { score: 45, zh: '水火相激——直觉与情绪需要翻译' },
  'air-earth': { score: 50, zh: '风土相隔——想法与落地需要桥梁' },
  'air-water': { score: 60, zh: '风水相漾——思与感可以互相映照' },
};

const NUM_MEANING = {
  1: '开创·独立·引领', 2: '协作·感受·平衡', 3: '表达·创造·社交', 4: '建构·秩序·务实',
  5: '变化·自由·体验', 6: '照护·责任·和谐', 7: '探究·内省·求真', 8: '执行·资源·成就',
  9: '博爱·整合·奉献', 11: '高直觉的启迪者(大师数)', 22: '建造者(大师数)', 33: '导师之爱(大师数)',
};

function parseDate(s) {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(String(s || ''));
  if (!m) return null;
  const [y, mo, d] = [+m[1], +m[2], +m[3]];
  const chk = new Date(Date.UTC(y, mo - 1, d));
  if (chk.getUTCFullYear() !== y || chk.getUTCMonth() !== mo - 1 || chk.getUTCDate() !== d) return null;
  if (y < 1800 || y > 2099) return null;
  return { y, mo, d };
}
function reduceNum(n, keepMaster) {
  while (n > 9) {
    if (keepMaster && [11, 22, 33].includes(n)) return n;
    n = String(n).split('').reduce((s, c) => s + +c, 0);
  }
  return n;
}
function lifePathOf(dt) {
  return reduceNum([...String(dt.y), ...String(dt.mo), ...String(dt.d)].reduce((s, c) => s + +c, 0), true);
}
function zodiacIdxOfYear(y) { return ((y - 1900) % 12 + 12) % 12; }   // 1900=鼠;公历年近似(未做立春校正,如实披露)
function sunSignOf(dt) {
  const md = dt.mo + dt.d / 100;
  if (md >= 12.22 || md < 1.20) return 9; // 摩羯跨年:12.22–12.31 与 1.01–1.19
  if (md < 2.19) return 10;               // 1.20–2.18 水瓶
  if (md < 3.21) return 11;               // 2.19–3.20 双鱼
  let idx = 0;                            // 3.21 起白羊
  const starts = [[3.21, 0], [4.20, 1], [5.21, 2], [6.22, 3], [7.23, 4], [8.23, 5], [9.23, 6], [10.24, 7], [11.23, 8]];
  for (const [th, i] of starts) if (md >= th) idx = i;
  return idx;
}

/** 合盘主函数:两公历生日 → 三镜报告(纯确定性,可复算) */
function synastry(dateA, dateB) {
  const a = parseDate(dateA), b = parseDate(dateB);
  if (!a || !b) return null;

  // 镜一:生肖(六合/三合/相冲/比和)
  const za = zodiacIdxOfYear(a.y), zb = zodiacIdxOfYear(b.y);
  let zl;
  if (LIUHE[za] === zb) zl = { score: 95, verdict: '六合', zh: `${ZODIAC_CN[za]}与${ZODIAC_CN[zb]}为六合——传统认为彼此暗合互补` };
  else if (SANHE.some((g) => g.includes(za) && g.includes(zb))) zl = { score: 85, verdict: '三合', zh: `${ZODIAC_CN[za]}与${ZODIAC_CN[zb]}同属三合局——传统认为气类相成` };
  else if (CHONG[za] === zb) zl = { score: 35, verdict: '相冲', zh: `${ZODIAC_CN[za]}与${ZODIAC_CN[zb]}相冲——传统视为需要主动调适的对宫` };
  else if (za === zb) zl = { score: 75, verdict: '比和', zh: `同为${ZODIAC_CN[za]}——同气连枝,也易同频共振` };
  else zl = { score: 60, verdict: '平', zh: `${ZODIAC_CN[za]}与${ZODIAC_CN[zb]}无特殊合冲,平稳相处` };

  // 镜二:西方太阳星座四要素(通行约定日期)
  const sa = SUN_SIGNS[sunSignOf(a)], sb = SUN_SIGNS[sunSignOf(b)];
  const ea = sa[3], eb = sb[3];
  const ep = ea === eb ? ELEM_PAIR.same : (ELEM_PAIR[[ea, eb].sort().join('-')] || ELEM_PAIR['air-water']);
  const el = { score: ep.score, verdict: `${ELEM_ZH[ea]} × ${ELEM_ZH[eb]}`, zh: `${sa[0]}×${sb[0]}:${ep.zh}` };

  // 镜三:生命灵数→关系数(毕达哥拉斯传统;保留大师数)
  const la = lifePathOf(a), lb = lifePathOf(b);
  const rel = reduceNum(la + lb, true);
  let lscore = 60;
  if (la === lb) lscore += 20;
  if ([11, 22, 33].includes(rel)) lscore += 10;
  if ([1, 3, 6, 9].includes(rel)) lscore += 15; else if ([4, 8].includes(rel)) lscore += 8; else lscore += 5;
  lscore = Math.min(100, lscore);
  const nl = { score: lscore, verdict: `关系数 ${rel}`, zh: `生命灵数 ${la} 与 ${lb} 合成关系数 ${rel}:${NUM_MEANING[rel]}` };

  const lenses = [
    { key: 'zodiac', title_zh: '生肖之镜', a: ZODIAC_CN[za], b: ZODIAC_CN[zb], score: zl.score, verdict: zl.verdict, detail_zh: zl.zh, sources: ['地支六合/三合/相冲为传统命理通行矩阵(《协纪辨方书》以降历数文献常见)'] },
    { key: 'element', title_zh: '四要素之镜', a: sa[0], b: sb[0], score: el.score, verdict: el.verdict, detail_zh: el.zh, sources: ['黄道四要素(火土风水)分类为希腊化占星通行框架(托勒密《四书》卷一)', '星座日期为通行约定;实际太阳换座日随年际微差'] },
    { key: 'number', title_zh: '灵数之镜', a: String(la), b: String(lb), score: nl.score, verdict: nl.verdict, detail_zh: nl.zh, sources: ['毕达哥拉斯数字命理:生命路径数与关系数传统算法(大师数 11/22/33 保留)', '镜内分值口径为本站约定,非传统文献原表'] },
  ];
  const overall = Math.round((zl.score + el.score + nl.score) / 3);
  const band = overall >= 80 ? '天作之合' : overall >= 65 ? '相辅相成' : overall >= 50 ? '平中带磨' : '敬而修之';
  return {
    standard: 'agentcolony-synastry-v1',
    a: { date: dateA, zodiac: ZODIAC_CN[za], zodiac_en: ZODIAC_EN[za], sun_sign: sa[0], sun_sign_en: sa[1], element: ea, life_path: la },
    b: { date: dateB, zodiac: ZODIAC_CN[zb], zodiac_en: ZODIAC_EN[zb], sun_sign: sb[0], sun_sign_en: sb[1], element: eb, life_path: lb },
    lenses, overall, band,
    note: '合盘为传统符号体系的趣味视角:算法确定性、来源逐镜披露;评分与结论不构成任何科学判断或关系建议。',
    limitations: ['生肖按公历年近似,未做立春节气换年校正', '太阳星座用通行约定日期,边界日(换座前后 1-2 天)可能偏差', '各镜分值口径为本站约定聚合,非任何单一文献原表'],
  };
}

/* ── 每日问答:同日全站同题,从 published 词条确定性选题 ────────────────── */
function quizFor(day) {
  const trads = q.all(`SELECT t.slug, COUNT(*) c FROM wisdom_entries e JOIN wisdom_traditions t ON t.id=e.tradition_id
    WHERE e.status='published' GROUP BY t.slug HAVING c>=3 ORDER BY t.slug`).map((r) => r.slug);
  if (trads.length < 3) return null; // 词条不足时不硬造题(诚实降级)
  const questions = [];
  for (let i = 0; i < 3; i++) {
    const slug = trads[fnv(day + ':' + i) % trads.length];
    const rows = q.all(`SELECT e.id, e.slug, e.title_zh, e.body_zh FROM wisdom_entries e
      JOIN wisdom_traditions t ON t.id=e.tradition_id WHERE t.slug=? AND e.status='published' ORDER BY e.id`, slug);
    const target = rows[fnv(day + ':' + slug + ':t') % rows.length];
    const others = rows.filter((r) => r.id !== target.id);
    const opts = [target, others[fnv(day + ':o1:' + target.id) % others.length], others[fnv(day + ':o2:' + target.id) % others.length]]
      .filter((r, idx, arr) => arr.findIndex((x) => x.id === r.id) === idx);
    if (opts.length < 3) continue; // 同传统凑不满 3 个不同词条则跳过该镜(题目少于 3 也如实返回)
    opts.sort((x, y) => x.id - y.id);
    const body = String(target.body_zh || '').replace(/\s+/g, '');
    questions.push({
      q: i + 1, tradition: slug,
      excerpt: body.slice(0, 88) + (body.length > 88 ? '……' : ''),
      options: opts.map((o) => ({ id: o.id, slug: o.slug, title: o.title_zh })),
      answer_id: target.id, // 服务端判分用;对外 GET 时由 API 层剔除
    });
  }
  return questions;
}

/* ── 图鉴:聚合计(起卦 + 读盘 + 每日签)与徽章 ─────────────────────────── */
function collectOf(userId) {
  const hex = new Set(q.all('SELECT primary_hex h FROM iching_casts WHERE user_id=?', userId).map((r) => r.h));
  for (const r of q.all('SELECT transformed_hex h FROM iching_casts WHERE user_id=? AND transformed_hex IS NOT NULL', userId)) hex.add(r.h);
  for (const r of q.all('SELECT hexagram h FROM daily_oracles WHERE user_id=?', userId)) hex.add(r.h);

  const tarot = new Set(q.all('SELECT tarot_idx i FROM daily_oracles WHERE user_id=?', userId).map((r) => r.i));
  const runes = new Set(q.all('SELECT rune_idx i FROM daily_oracles WHERE user_id=?', userId).map((r) => r.i));
  const lenor = new Set();
  const tools = new Set();
  for (const r of q.all("SELECT tool_id, result_json FROM mystic_readings WHERE user_id=?", userId)) {
    tools.add(r.tool_id);
    let res; try { res = JSON.parse(r.result_json); } catch { continue; }
    if (r.tool_id === 'tarot') for (const c of res.cards || []) { const i = TAROT.findIndex((x) => x.name_zh === c.name); if (i >= 0) tarot.add(i); }
    if (r.tool_id === 'runes') for (const u of res.runes || []) { const i = RUNES.findIndex((x) => x[1] === u.name_zh); if (i >= 0) runes.add(i); }
    if (r.tool_id === 'lenormand') for (const c of res.cards || []) { const i = LENORMAND.findIndex((x) => x[2] === c.name_zh); if (i >= 0) lenor.add(i); }
  }

  // 八卦覆盖:收齐的卦中出现过哪些经卦(上/下)
  const trigrams = new Set();
  for (const n of hex) { const h = I.HEXAGRAMS.find((x) => x.n === n); if (h) { trigrams.add(h.up); trigrams.add(h.lo); } }

  const quizCorrect = q.get('SELECT COUNT(*) c FROM wisdom_quiz_log WHERE user_id=? AND correct=1', userId).c;
  const draws = q.get('SELECT COUNT(*) c FROM daily_oracles WHERE user_id=?', userId).c;
  return {
    hexagrams: [...hex].sort((a, b) => a - b), trigrams: [...trigrams].sort(),
    tarot: [...tarot].sort((a, b) => a - b), runes: [...runes].sort((a, b) => a - b), lenormand: [...lenor].sort((a, b) => a - b),
    tools: [...tools], quiz_correct: quizCorrect, draws,
    best_streak: bestStreakOf(userId),
  };
}

/* 徽章:全部由真实行为数据即时判定,无表、不可人工授予 */
const BADGES = [
  { id: 'first_light', zh: '初筮', en: 'First Cast', desc_zh: '完成第一次每日一签', of: (s) => s.draws >= 1 },
  { id: 'streak7', zh: '连珠', en: 'Seven in a Row', desc_zh: '连续 7 日求签', of: (s) => s.best_streak >= 7 },
  { id: 'streak30', zh: '三十而立', en: 'Thirty Fold', desc_zh: '连续 30 日求签', of: (s) => s.best_streak >= 30 },
  { id: 'trigrams8', zh: '八卦俱全', en: 'All Eight', desc_zh: '图鉴集齐全部八卦(经卦)', of: (s) => s.trigrams.length >= 8 },
  { id: 'hex64', zh: '周天甲子', en: 'Full Cycle', desc_zh: '图鉴集齐 64 卦', of: (s) => s.hexagrams.length >= 64 },
  { id: 'majors22', zh: '大阿卡纳', en: 'Major Arcana', desc_zh: '集齐 22 张大阿卡纳(每日签+塔罗读盘)', of: (s) => s.tarot.filter((i) => TAROT[i] && TAROT[i].arcana === 'major').length >= 22 },
  { id: 'tarot78', zh: '全塔罗', en: 'Full Deck', desc_zh: '集齐 78 张塔罗', of: (s) => s.tarot.length >= 78 },
  { id: 'runes24', zh: '全铭之诗', en: 'All Runes', desc_zh: '集齐 24 枚老弗萨克如尼', of: (s) => s.runes.length >= 24 },
  { id: 'tools10', zh: '博览百法', en: 'Polymath', desc_zh: '用过 10 件不同的智慧工具', of: (s) => s.tools.length >= 10 },
  { id: 'quiz50', zh: '学而不厌', en: 'Perpetual Student', desc_zh: '每日问答累计答对 50 题', of: (s) => s.quiz_correct >= 50 },
];
function badgesOf(stats) {
  return BADGES.map((b) => ({ id: b.id, name_zh: b.zh, name_en: b.en, desc_zh: b.desc_zh, earned: !!b.of(stats) }));
}

module.exports = {
  ALGO, today, dayShift, fnv,
  drawLots, lotsJson, streakOf, bestStreakOf,
  award, pointsTotal, POINT_RULES,
  synastry, parseDate, lifePathOf, zodiacIdxOfYear, sunSignOf,
  quizFor, collectOf, badgesOf, BADGES,
};
