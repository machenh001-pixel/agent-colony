'use strict';
/**
 * AgentColony 2.1 — I Ching Intelligence(易经引擎:数据 + 纯算法)
 *
 * ── 起卦规则(文档化,固定,与 LLM 无关)──────────────────────────────
 * 方法:三枚铜钱法(three-coins),后端 node:crypto.randomInt 安全随机。
 * 1. 每爻掷三枚铜钱:每枚正面记 3 点,背面记 2 点(0=正 1=背,存储原始 0/1)。
 * 2. 三枚之和 ∈ {6,7,8,9}:
 *      6 = 老阴(三背)——阴爻且为动爻
 *      7 = 少阳(两正一背)——阳爻
 *      8 = 少阴(一正两背)——阴爻
 *      9 = 老阳(三正)——阳爻且为动爻
 * 3. 自初爻(第 1 爻,最下)至上爻(第 6 爻,最上)共掷六次,成卦。
 * 4. 本卦:六爻阴阳(7/9=阳,6/8=阴)按 King Wen 卦序查表。
 * 5. 动爻:值为 6 或 9 的爻位(1 基)。
 * 6. 变卦:本卦六爻翻转动爻(6→阳,9→阴)后再查表;无动爻则无变卦。
 * 7. 卦符:Unicode U+4DC0 起按 King Wen 卦序排列(U+4DBF + 卦序)。
 *
 * 阴阳表示:字符串自初爻至上爻,阳='1' 阴='0'(八卦码:乾111 兑110 离101 震100
 * 巽011 坎010 艮001 坤000,均为自下而上读)。
 *
 * ── 数据版权 ──────────────────────────────────────────────────────
 * 《周易》经传为公版典籍(成书于先秦)。卦辞收录通行本原文;
 * 爻辞自乾、坤两卦起渐进整理——未整理的卦在 API 中如实标记 lines_status,
 * 绝不以生成文本冒充经文(硬约束 11/12)。
 */
const { randomInt } = require('crypto');
const { q } = require('./db');
const W = require('./wisdom');

/* 八卦:自下而上的位串 → 名称 */
const TRIGRAMS = {
  '111': { name: '乾', nature: '天', en: 'Heaven (Qian)' },
  '110': { name: '兑', nature: '泽', en: 'Lake (Dui)' },
  '101': { name: '离', nature: '火', en: 'Fire (Li)' },
  '100': { name: '震', nature: '雷', en: 'Thunder (Zhen)' },
  '011': { name: '巽', nature: '风', en: 'Wind (Xun)' },
  '010': { name: '坎', nature: '水', en: 'Water (Kan)' },
  '001': { name: '艮', nature: '山', en: 'Mountain (Gen)' },
  '000': { name: '坤', nature: '地', en: 'Earth (Kun)' },
};

/* King Wen 卦序表:number, 卦名, 英文名, 上卦/下卦(上卦在前), 卦辞(通行本)。
   bits 字段为「下卦位串 + 上卦位串」= 自初爻至上爻的阴阳串。 */
const HEXAGRAMS = [
  { n: 1, zh: '乾', en: 'The Creative', up: '111', lo: '111', j: '元亨利贞。' },
  { n: 2, zh: '坤', en: 'The Receptive', up: '000', lo: '000', j: '元亨,利牝马之贞。君子有攸往,先迷后得主。利西南得朋,东北丧朋。安贞吉。' },
  { n: 3, zh: '屯', en: 'Difficulty at the Beginning', up: '010', lo: '100', j: '元亨利贞。勿用有攸往,利建侯。' },
  { n: 4, zh: '蒙', en: 'Youthful Folly', up: '001', lo: '010', j: '亨。匪我求童蒙,童蒙求我。初筮告,再三渎,渎则不告。利贞。' },
  { n: 5, zh: '需', en: 'Waiting', up: '010', lo: '111', j: '有孚,光亨贞吉,利涉大川。' },
  { n: 6, zh: '讼', en: 'Conflict', up: '111', lo: '010', j: '有孚窒惕,中吉,终凶。利见大人,不利涉大川。' },
  { n: 7, zh: '师', en: 'The Army', up: '000', lo: '010', j: '贞,丈人吉,无咎。' },
  { n: 8, zh: '比', en: 'Holding Together', up: '010', lo: '000', j: '吉。原筮元永贞,无咎。不宁方来,后夫凶。' },
  { n: 9, zh: '小畜', en: 'Small Taming', up: '011', lo: '111', j: '亨。密云不雨,自我西郊。' },
  { n: 10, zh: '履', en: 'Treading', up: '111', lo: '110', j: '履虎尾,不咥人,亨。' },
  { n: 11, zh: '泰', en: 'Peace', up: '000', lo: '111', j: '小往大来,吉,亨。' },
  { n: 12, zh: '否', en: 'Standstill', up: '111', lo: '000', j: '否之匪人,不利君子贞,大往小来。' },
  { n: 13, zh: '同人', en: 'Fellowship', up: '111', lo: '101', j: '同人于野,亨。利涉大川,利君子贞。' },
  { n: 14, zh: '大有', en: 'Great Possession', up: '101', lo: '111', j: '元亨。' },
  { n: 15, zh: '谦', en: 'Modesty', up: '000', lo: '001', j: '亨,君子有终。' },
  { n: 16, zh: '豫', en: 'Enthusiasm', up: '100', lo: '000', j: '利建侯行师。' },
  { n: 17, zh: '随', en: 'Following', up: '110', lo: '100', j: '元亨利贞,无咎。' },
  { n: 18, zh: '蛊', en: 'Work on the Decayed', up: '001', lo: '011', j: '元亨,利涉大川。先甲三日,后甲三日。' },
  { n: 19, zh: '临', en: 'Approach', up: '000', lo: '110', j: '元亨利贞。至于八月有凶。' },
  { n: 20, zh: '观', en: 'Contemplation', up: '011', lo: '000', j: '盥而不荐,有孚颙若。' },
  { n: 21, zh: '噬嗑', en: 'Biting Through', up: '101', lo: '100', j: '亨。利用狱。' },
  { n: 22, zh: '贲', en: 'Grace', up: '001', lo: '101', j: '亨。小利有攸往。' },
  { n: 23, zh: '剥', en: 'Splitting Apart', up: '001', lo: '000', j: '不利有攸往。' },
  { n: 24, zh: '复', en: 'Return', up: '000', lo: '100', j: '亨。出入无疾,朋来无咎。反复其道,七日来复,利有攸往。' },
  { n: 25, zh: '无妄', en: 'Innocence', up: '111', lo: '100', j: '元亨利贞。其匪正有眚,不利有攸往。' },
  { n: 26, zh: '大畜', en: 'Great Taming', up: '001', lo: '111', j: '利贞。不家食吉,利涉大川。' },
  { n: 27, zh: '颐', en: 'Nourishment', up: '001', lo: '100', j: '贞吉。观颐,自求口实。' },
  { n: 28, zh: '大过', en: 'Great Excess', up: '110', lo: '011', j: '栋桡。利有攸往,亨。' },
  { n: 29, zh: '坎', en: 'The Abysmal', up: '010', lo: '010', j: '习坎:有孚,维心亨,行有尚。' },
  { n: 30, zh: '离', en: 'Radiance', up: '101', lo: '101', j: '利贞,亨。畜牝牛吉。' },
  { n: 31, zh: '咸', en: 'Influence', up: '110', lo: '001', j: '亨,利贞,取女吉。' },
  { n: 32, zh: '恒', en: 'Duration', up: '100', lo: '011', j: '亨,无咎,利贞。利有攸往。' },
  { n: 33, zh: '遁', en: 'Retreat', up: '111', lo: '001', j: '亨,小利贞。' },
  { n: 34, zh: '大壮', en: 'Great Power', up: '100', lo: '111', j: '利贞。' },
  { n: 35, zh: '晋', en: 'Progress', up: '101', lo: '000', j: '康侯用锡马蕃庶,昼日三接。' },
  { n: 36, zh: '明夷', en: 'Darkening of the Light', up: '000', lo: '101', j: '利艰贞。' },
  { n: 37, zh: '家人', en: 'The Family', up: '011', lo: '101', j: '利女贞。' },
  { n: 38, zh: '睽', en: 'Opposition', up: '101', lo: '110', j: '小事吉。' },
  { n: 39, zh: '蹇', en: 'Obstruction', up: '010', lo: '001', j: '利西南,不利东北。利见大人,贞吉。' },
  { n: 40, zh: '解', en: 'Deliverance', up: '100', lo: '010', j: '利西南。无所往,其来复吉。有攸往,夙吉。' },
  { n: 41, zh: '损', en: 'Decrease', up: '001', lo: '110', j: '有孚,元吉,无咎,可贞,利有攸往。曷之用?二簋可用享。' },
  { n: 42, zh: '益', en: 'Increase', up: '011', lo: '100', j: '利有攸往,利涉大川。' },
  { n: 43, zh: '夬', en: 'Breakthrough', up: '110', lo: '111', j: '扬于王庭,孚号有厉。告自邑,不利即戎,利有攸往。' },
  { n: 44, zh: '姤', en: 'Coming to Meet', up: '111', lo: '011', j: '女壮,勿用取女。' },
  { n: 45, zh: '萃', en: 'Gathering', up: '110', lo: '000', j: '亨。王假有庙,利见大人,亨,利贞。用大牲吉,利有攸往。' },
  { n: 46, zh: '升', en: 'Pushing Upward', up: '000', lo: '011', j: '元亨,用见大人,勿恤,南征吉。' },
  { n: 47, zh: '困', en: 'Oppression', up: '110', lo: '010', j: '亨,贞,大人吉,无咎。有言不信。' },
  { n: 48, zh: '井', en: 'The Well', up: '010', lo: '011', j: '改邑不改井,无丧无得,往来井井。汔至亦未繘井,羸其瓶,凶。' },
  { n: 49, zh: '革', en: 'Revolution', up: '110', lo: '101', j: '巳日乃孚,元亨利贞,悔亡。' },
  { n: 50, zh: '鼎', en: 'The Cauldron', up: '101', lo: '011', j: '元吉,亨。' },
  { n: 51, zh: '震', en: 'Arousing', up: '100', lo: '100', j: '亨。震来虩虩,笑言哑哑。震惊百里,不丧匕鬯。' },
  { n: 52, zh: '艮', en: 'Stillness', up: '001', lo: '001', j: '艮其背,不获其身;行其庭,不见其人。无咎。' },
  { n: 53, zh: '渐', en: 'Gradual Progress', up: '011', lo: '001', j: '女归吉,利贞。' },
  { n: 54, zh: '归妹', en: 'Marrying Maiden', up: '100', lo: '110', j: '征凶,无攸利。' },
  { n: 55, zh: '丰', en: 'Abundance', up: '100', lo: '101', j: '亨,王假之。勿忧,宜日中。' },
  { n: 56, zh: '旅', en: 'The Wanderer', up: '101', lo: '001', j: '小亨,旅贞吉。' },
  { n: 57, zh: '巽', en: 'The Gentle', up: '011', lo: '011', j: '小亨,利有攸往,利见大人。' },
  { n: 58, zh: '兑', en: 'Joyous', up: '110', lo: '110', j: '亨,利贞。' },
  { n: 59, zh: '涣', en: 'Dispersion', up: '011', lo: '010', j: '亨。王假有庙,利涉大川,利贞。' },
  { n: 60, zh: '节', en: 'Limitation', up: '010', lo: '110', j: '亨。苦节不可贞。' },
  { n: 61, zh: '中孚', en: 'Inner Truth', up: '011', lo: '110', j: '豚鱼吉,利涉大川,利贞。' },
  { n: 62, zh: '小过', en: 'Small Excess', up: '100', lo: '001', j: '亨,利贞。可小事,不可大事。飞鸟遗之音,不宜上,宜下,大吉。' },
  { n: 63, zh: '既济', en: 'After Completion', up: '010', lo: '101', j: '亨小,利贞。初吉终乱。' },
  { n: 64, zh: '未济', en: 'Before Completion', up: '101', lo: '010', j: '亨。小狐汔济,濡其尾,无攸利。' },
];

/* 已整理爻辞的卦(公版原文;其余卦 lines_status='pending',绝不生成冒充)。
   爻序:数组 0-5 对应初爻→上爻;乾/坤另有用九/用六,存于索引 6。 */
const LINES_KNOWN = {
  1: ['初九:潜龙勿用。', '九二:见龙在田,利见大人。', '九三:君子终日乾乾,夕惕若厉,无咎。', '九四:或跃在渊,无咎。', '九五:飞龙在天,利见大人。', '上九:亢龙有悔。', '用九:见群龙无首,吉。'],
  2: ['初六:履霜,坚冰至。', '六二:直方大,不习无不利。', '六三:含章可贞。或从王事,无成有终。', '六四:括囊,无咎无誉。', '六五:黄裳,元吉。', '上六:龙战于野,其血玄黄。', '用六:利永贞。'],
};

/* ── 纯算法(全部可测;不依赖 LLM)────────────────────────────── */

/** 掷一枚铜钱:返回 0(正)或 1(背),crypto 安全随机 */
function flipCoin() { return randomInt(2); }

/** 掷三枚铜钱成一爻:返回 { coins:[c1,c2,c3], value:6|7|8|9 } */
function tossLine() {
  const coins = [flipCoin(), flipCoin(), flipCoin()];
  return { coins, value: coins.reduce((s, c) => s + (c ? 2 : 3), 0) };
}

/** 六爻值(自初至上,∈6..9)→ 阴阳位串 '101010'(阳=1 阴=0) */
function bitsOf(lines) {
  return lines.map((v) => (v === 7 || v === 9 ? '1' : '0')).join('');
}

/** 位串 → King Wen 卦号;未命中返回 null(表损坏时防崩) */
function hexOfBits(bits) {
  const h = HEXAGRAMS.find((x) => bits === x.lo + x.up);
  return h ? h.n : null;
}

/** 六爻值 → 动爻爻位(1 基,自初至上) */
function movingOf(lines) {
  return lines.map((v, i) => (v === 6 || v === 9 ? i + 1 : 0)).filter(Boolean);
}

/** 变卦:动爻翻转(老阴 6→阳,老阳 9→阴)后查表;无动爻返回 null */
function transformedBits(lines) {
  const moving = movingOf(lines);
  if (!moving.length) return null;
  return lines.map((v, i) => (moving.includes(i + 1) ? (v === 6 ? '1' : '0') : (v === 7 || v === 9 ? '1' : '0'))).join('');
}

/** 完整起卦:返回可持久化的全部字段 */
function cast() {
  const tosses = [tossLine(), tossLine(), tossLine(), tossLine(), tossLine(), tossLine()];
  const lines = tosses.map((x) => x.value);
  const coins = tosses.map((x) => x.coins);
  const bits = bitsOf(lines);
  const tbits = transformedBits(lines);
  return {
    coins, lines,
    primary: hexOfBits(bits),
    moving: movingOf(lines),
    transformed: tbits ? hexOfBits(tbits) : null,
  };
}

function hexJson(h) {
  const lines = LINES_KNOWN[h.n] || [];
  return {
    number: h.n,
    symbol: String.fromCharCode(0x4dbf + h.n),
    name_zh: h.zh, name_en: h.en,
    trigrams: `上${TRIGRAMS[h.up].name}(${TRIGRAMS[h.up].nature}) 下${TRIGRAMS[h.lo].name}(${TRIGRAMS[h.lo].nature})`,
    bits: h.lo + h.up,
    judgement_zh: h.j,
    lines_zh: lines,
    lines_status: lines.length >= 6 ? 'complete' : lines.length ? 'partial' : 'pending',   // pending=整理中,如实标记
  };
}

/* ── 数据库播种(幂等;来源种子在 lib/wisdom.js,与知识库共用)──────── */
let seeded = false;
function ensureSeeded() {
  if (seeded) return;
  W.ensureSeeded();   // 传统 + 词条 + 文献来源(含《周易》经传)
  const zhouyi = q.get('SELECT id FROM wisdom_sources WHERE title=? AND tradition=?', '《周易》经传', 'chinese');
  for (const h of HEXAGRAMS) {
    q.run(`INSERT OR IGNORE INTO iching_hexagrams(number,symbol,name_zh,name_en,trigrams,judgement_zh,lines_zh,source_id)
      VALUES(?,?,?,?,?,?,?,?)`,
      h.n, String.fromCharCode(0x4dbf + h.n), h.zh, h.en,
      `上${TRIGRAMS[h.up].name}(${TRIGRAMS[h.up].nature}) 下${TRIGRAMS[h.lo].name}(${TRIGRAMS[h.lo].nature})`,
      h.j, JSON.stringify(LINES_KNOWN[h.n] || []), zhouyi ? zhouyi.id : null);
  }
  seeded = true;
}

module.exports = { TRIGRAMS, HEXAGRAMS, LINES_KNOWN, flipCoin, tossLine, bitsOf, hexOfBits, movingOf, transformedBits, cast, hexJson, ensureSeeded };
