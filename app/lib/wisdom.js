'use strict';
/**
 * AgentColony 2.1 — 全球智慧知识生态(域逻辑)
 *
 * 定位:8 大传统智慧的研究与知识整理(encyclopedic research),不是预测服务。
 * 所有面向用户的解读输出必须带 AI 生成标识与免责声明(见 api/wisdom.js interpret)。
 *
 * 播种:traditions 固定 8 行 + 每传统 5 条起步词条,全部 INSERT OR IGNORE 幂等;
 * 懒初始化(首次访问 /api/wisdom/* 触发,先例:lib/greet.js 官方 agent)。
 * 词条内容为策划种子(公版典籍/通行学术表述),扩产走任务市场众包(带收据)。
 */
const { q } = require('./db');

const TRADITIONS = [
  { slug: 'chinese', emoji: '🐉', name_zh: '中国传统智慧', name_en: 'Chinese Traditional Wisdom', region_zh: '东亚', blurb_zh: '以《易经》为源头的阴阳、五行、干支体系,以及儒道两家对天人关系的思考。', blurb_en: 'Yin-yang, the Five Phases and the sexagenary cycle rooted in the Yijing, alongside Confucian and Daoist cosmology.' },
  { slug: 'indian', emoji: '🪷', name_zh: '印度传统智慧', name_en: 'Indian Traditional Wisdom', region_zh: '南亚', blurb_zh: '从吠陀文献生长出的 Jyotisha 占星、瑜伽脉轮与阿育吠陀等体系。', blurb_en: 'Systems grown from the Vedas: Jyotisha astrology, yoga chakras and Ayurveda.' },
  { slug: 'western-astrology', emoji: '🪐', name_zh: '西方占星', name_en: 'Western Astrology', region_zh: '地中海—欧洲', blurb_zh: '经希腊化整理的黄道十二宫、行星、宫位与相位体系,托勒密《四书》为其经典化节点。', blurb_en: 'The Hellenistic zodiac, planets, houses and aspects, codified in Ptolemy’s Tetrabiblos.' },
  { slug: 'egyptian-hermetic', emoji: '🏺', name_zh: '埃及与赫尔墨斯传统', name_en: 'Egyptian & Hermetic Tradition', region_zh: '尼罗河—希腊化埃及', blurb_zh: '古埃及墓葬文献与希腊化埃及的赫尔墨斯文献,后者深刻影响西方炼金术与神秘学。', blurb_en: 'Egyptian funerary texts and the Greco-Egyptian Hermetic corpus that shaped Western alchemy.' },
  { slug: 'persian-mesopotamian', emoji: '🌟', name_zh: '波斯与中东传统', name_en: 'Persian & Middle Eastern Traditions', region_zh: '美索不达米亚—伊朗高原', blurb_zh: '巴比伦预兆占星的源头、琐罗亚斯德教经训,以及伊斯兰黄金时代对占星学的系统化。', blurb_en: 'Babylonian omen astrology, Zoroastrian scripture and the Islamic Golden Age synthesis.' },
  { slug: 'european-ancient', emoji: '🏛️', name_zh: '欧洲古老传统', name_en: 'Ancient European Traditions', region_zh: '欧洲', blurb_zh: '凯尔特口传、卢恩符文、希腊神谕等前现代欧洲知识形态(多为现代重建,须区分古今)。', blurb_en: 'Celtic oral lore, runes and Greek oracles — largely modern reconstructions, clearly labelled.' },
  { slug: 'african', emoji: '🥁', name_zh: '非洲传统智慧', name_en: 'African Traditional Wisdom', region_zh: '撒哈拉以南非洲', blurb_zh: '约鲁巴伊法神谕、阿坎符号、祖灵伦理等以口传为载体的知识体系。', blurb_en: 'Oral knowledge systems: the Yoruba Ifá corpus, Adinkra symbols and ancestor ethics.' },
  { slug: 'americas-indigenous', emoji: '🦅', name_zh: '美洲与原住民传统', name_en: 'Americas & Indigenous Traditions', region_zh: '美洲', blurb_zh: '玛雅历法、安第斯记事体系、北美原住民季节性仪式(尊重口传与部落主权)。', blurb_en: 'Maya calendars, Andean records and North American seasonal ceremony, with respect for orality.' },
];

/* 起步词条:每传统 5 条。type: classic 经典 | term 术语 | technique 技法 | ritual 仪式 | figure 人物 */
const ENTRIES = [
  // ---- 中国传统智慧 ----
  { t: 'chinese', slug: 'yijing', type: 'classic', zh: '《易经》', en: 'Yijing (Book of Changes)', body_zh: '中国最古老的占筮典籍,由六十四卦与卦爻辞构成,传统上归于周文王拟卦、孔子一系作传的阐释谱系。其阴阳消长的解释框架影响了此后两千余年的中国思想。', body_en: 'China’s oldest divinatory classic: 64 hexagrams with line statements, later moralized by Confucian commentators.', src: '《周易》经传', tags: 'classic,divination' },
  { t: 'chinese', slug: 'wuxing', type: 'term', zh: '五行', en: 'Wuxing (Five Phases)', body_zh: '木、火、土、金、水五种动态类目及其生克关系,是中医、历法与命理共享的分类语法,描述的是过程与关系而非"元素"。', body_en: 'Wood, Fire, Earth, Metal, Water as dynamic process-categories with generating and overcoming relations.', src: '《尚书·洪范》以降', tags: 'cosmology' },
  { t: 'chinese', slug: 'ganzhi', type: 'term', zh: '天干地支', en: 'Ganzhi (Stems and Branches)', body_zh: '十天干与十二地支两两相配成六十甲子循环,是中国历法、历史纪年与八字命理的时间骨架。', body_en: 'Ten stems × twelve branches form the 60-cycle used in calendars and Bazi reckoning.', src: '殷商甲骨已见干支纪日', tags: 'calendar' },
  { t: 'chinese', slug: 'bazi', type: 'technique', zh: '八字(四柱)', en: 'Bazi (Four Pillars)', body_zh: '以出生年、月、日、时的干支共八字推演五行强弱格局的命理技法,宋代徐子平一系定型,故又称子平术。', body_en: 'A nativity technique reading five-phase balance from the four ganzhi pillars of one’s birth moment.', src: '《渊海子平》', tags: 'astrology,nativity' },
  { t: 'chinese', slug: 'laozi', type: 'figure', zh: '老子', en: 'Laozi', body_zh: '道家传统的核心人物,传统上被视为《道德经》作者。"道法自然""无为而治"的思想是中国宇宙论的重要源头。', body_en: 'The legendary author of the Daodejing and fountainhead of Daoist cosmology.', src: '《史记·老子韩非列传》《道德经》', tags: 'daoism,figure' },

  // ---- 印度传统智慧 ----
  { t: 'indian', slug: 'vedas', type: 'classic', zh: '吠陀文献', en: 'Vedas', body_zh: '印度最古老的神圣文献总集(梨俱、娑摩、夜柔、阿闼婆四吠陀及其梵书、奥义书),后世印度诸宗教与知识体系共同的源头。', body_en: 'The oldest sacred corpus of India (Ṛg, Sāma, Yajur, Atharva Vedas with Brāhmaṇas and Upaniṣads).', src: '约公元前1500–前500年成集', tags: 'classic,scripture' },
  { t: 'indian', slug: 'jyotisha', type: 'technique', zh: '吠陀占星(Jyotisha)', en: 'Jyotisha', body_zh: '印度传统"光之学",以出生时刻的二十七宿与行星位置排盘(Rāśi 与 Navāṁśa),是九曜(Navagraha)体系的实践核心。', body_en: 'Indian "science of light": natal charting across 27 lunar mansions and nine grahas.', src: '《Bṛhat Parāśara Horā Śāstra》', tags: 'astrology,nativity' },
  { t: 'indian', slug: 'chakras', type: 'term', zh: '脉轮', en: 'Chakras', body_zh: '瑜伽与密宗传统中沿中脉分布的能量中心模型,七轮说流传最广;现代西方"脉轮疗法"是 20 世纪的再诠释。', body_en: 'Energy-center model along the central channel in yoga and tantra; the seven-fold scheme is most common.', src: '《吠陀奥义书》与密续文献', tags: 'yoga,subtle-body' },
  { t: 'indian', slug: 'ayurveda', type: 'term', zh: '阿育吠陀', en: 'Ayurveda', body_zh: '印度传统医学体系,以 Vata、Pitta、Kapha 三 Dosha 的平衡为健康核心,与 Jyotisha 共享五行(五大)宇宙论。', body_en: 'India’s traditional medicine balancing three doṣas, sharing cosmology with Jyotisha.', src: '《遮罗迦本集》(Caraka Saṃhitā)', tags: 'medicine' },
  { t: 'indian', slug: 'kalachakra', type: 'term', zh: '时轮体系', en: 'Kālacakra', body_zh: '藏传佛教的时轮金刚体系,将天文历算(外时轮)与身心修持(内时轮)统一,藏历即由此出。', body_en: 'The Tibetan Kālacakra system uniting astronomy (outer wheel) and contemplative physiology (inner wheel).', src: '《时轮根本续》', tags: 'buddhism,calendar' },

  // ---- 西方占星 ----
  { t: 'western-astrology', slug: 'zodiac', type: 'term', zh: '黄道十二宫', en: 'Zodiac', body_zh: '太阳周年视运动路径(黄道)的十二等分,巴比伦定型、希腊化时期与四季绑定;与天文学星座(十三星座含蛇夫座)不是一回事。', body_en: 'Twelve equal divisions of the ecliptic, fixed in Babylon and Hellenized — distinct from the 13 astronomical constellations.', src: '巴比伦—希腊化传统', tags: 'astrology,basics' },
  { t: 'western-astrology', slug: 'natal-chart', type: 'technique', zh: '本命盘', en: 'Natal Chart', body_zh: '以出生时间与地点排布的行星—星座—宫位快照,是西方占星解读的核心工具;四要素(火土风水)与三特质(基本/固定/变动)构成分类骨架。', body_en: 'The planet-sign-house snapshot cast for one’s birth moment — the core tool of Western practice.', src: '托勒密《四书》卷三', tags: 'astrology,nativity' },
  { t: 'western-astrology', slug: 'aspects', type: 'term', zh: '相位', en: 'Aspects', body_zh: '两行星黄经之间的特定角距:合相 0°、刑 90°、拱 120°、冲 180° 等,希腊化时期由数理天文学的角度关系演化而来。', body_en: 'Angular relations between planets — conjunction, square, trine, opposition — inherited from Hellenistic mathematics.', src: '托勒密《四书》卷一', tags: 'astrology,basics' },
  { t: 'western-astrology', slug: 'houses', type: 'term', zh: '宫位', en: 'Houses', body_zh: '把天盘按出生地平坐标十二等分的领域系统(整宫制/等宫制/普拉西德制等流派并存),分别对应自我、财富、沟通等生活领域。', body_en: 'Twelve earthly sectors derived from the local horizon at birth, each governing a life domain.', src: '希腊化—中世纪传统', tags: 'astrology,basics' },
  { t: 'western-astrology', slug: 'ptolemy-tetrabiblos', type: 'figure', zh: '托勒密《四书》', en: 'Ptolemy, Tetrabiblos', body_zh: '公元 2 世纪希腊化天文学家托勒密的占星教程,四卷本系统整理了行星力量、相位与世俗占星,是此后一千五百年西方占星的权威文本。', body_en: 'The 2nd-century CE textbook that codified Western astrology for the next 1,500 years.', src: 'Tetrabiblos, c. 150 CE', tags: 'classic,figure' },

  // ---- 埃及与赫尔墨斯 ----
  { t: 'egyptian-hermetic', slug: 'hermetica', type: 'classic', zh: '赫尔墨斯文集', en: 'Hermetica', body_zh: '希腊化埃及(约公元前 1 世纪–公元 3 世纪)的智慧对话文献,托名托特-赫尔墨斯;1945 年纳格哈马迪文库出土的完整科普特语本改变了学界对其成书的认识。', body_en: 'Greco-Egyptian dialogues ascribed to Hermes Trismegistus; the 1945 Nag Hammadi find reshaped their study.', src: '《赫尔墨斯文集》(Corpus Hermeticum)', tags: 'classic,hermeticism' },
  { t: 'egyptian-hermetic', slug: 'emerald-tablet', type: 'classic', zh: '翡翠石板', en: 'Emerald Tablet', body_zh: '以"如其在上,如其在下"(as above, so below)闻名的短篇炼金术文献,最早见于 8–9 世纪阿拉伯语文献的拉丁转述,是赫尔墨斯传统"对应"原理的标志。', body_en: 'The brief alchemical text bearing "as above, so below", first attested in Arabic sources of the 8th–9th centuries.', src: '《秘密的秘密》(Secretum Secretorum)所引', tags: 'hermeticism,alchemy' },
  { t: 'egyptian-hermetic', slug: 'book-of-the-dead', type: 'classic', zh: '亡灵书', en: 'Book of the Dead', body_zh: '古埃及新王国时期的墓葬文献集(实为约 190 条咒文的选编),引导亡者穿越冥界接受 Osiris 的称心审判;"Book of the Dead"是近代埃及学家的命名。', body_en: 'New Kingdom funerary spells guiding the dead through the Duat and the weighing of the heart.', src: '都灵纸草等(前1550–前50年)', tags: 'classic,funerary' },
  { t: 'egyptian-hermetic', slug: 'thoth', type: 'figure', zh: '托特', en: 'Thoth', body_zh: '古埃及的书写、月神与智慧之神,圣书体文字的发明者;希腊人将其与赫尔墨斯等同(Hermes Trismegistus 的形象源头之一),从而进入西方神秘学谱系。', body_en: 'Egyptian god of writing and the moon, syncretized by Greeks into Hermes Trismegistus.', src: '赫尔莫波利斯神学', tags: 'figure,deity' },
  { t: 'egyptian-hermetic', slug: 'dendera-zodiac', type: 'term', zh: '丹德拉黄道带', en: 'Dendera Zodiac', body_zh: '丹德拉哈托尔神庙天花板的黄道带浮雕(公元 1 世纪,今藏卢浮宫),是埃及—希腊天文占星交汇的最重要的实物证据之一。', body_en: 'The 1st-century CE zodiac ceiling from the Temple of Hathor at Dendera, now in the Louvre.', src: '丹德拉哈托尔神庙', tags: 'archaeology,zodiac' },

  // ---- 波斯与中东 ----
  { t: 'persian-mesopotamian', slug: 'avesta', type: 'classic', zh: '《阿维斯陀》', en: 'Avesta', body_zh: '琐罗亚斯德教圣典总集,最古老的部分《伽薩》(Gathās)以古老阿维斯陀语写成;善恶二元与末日审判的观念深刻影响了后世亚伯拉罕诸宗教的末世论。', body_en: 'The Zoroastrian scriptures; the Gathās are the oldest stratum. Its dualism shaped later Abrahamic eschatology.', src: '《阿维斯陀》', tags: 'classic,scripture' },
  { t: 'persian-mesopotamian', slug: 'zoroaster', type: 'figure', zh: '琐罗亚斯德', en: 'Zarathustra', body_zh: '琐罗亚斯德教传统中的先知,传统上视为《伽薩》的作者;学界对其生活年代从公元前 1500 到前 600 年众说纷纭。尼采《查拉图斯特拉如是说》使其在西方广为人知。', body_en: 'The prophet of the Gathās; his dates are contested (1500–600 BCE by varying estimates).', src: '《伽薩》', tags: 'figure' },
  { t: 'persian-mesopotamian', slug: 'babylonian-astrology', type: 'technique', zh: '巴比伦占星', en: 'Babylonian Astrology', body_zh: '美索不达米亚祭司千余年预兆记录(前 1800 年起)的结晶:黄道十二宫(前 5 世纪定型)、行星预兆与黄道升点体系——经希腊西传欧洲、经波斯南传印度,是世界占星史的枢纽。', body_en: 'Over a millennium of Mesopotamian omen records that produced the zodiac — the hinge of subsequent astrological history.', src: '《Enuma Anu Enlil》金星泥板等', tags: 'astrology,history' },
  { t: 'persian-mesopotamian', slug: 'abu-mashar', type: 'figure', zh: '阿布·马沙尔', en: 'Abū Ma’shar', body_zh: '9 世纪呼罗珊占星大家(卒于 886 年巴格达),《大合相之书》将历史分期与行星大合相挂钩,其拉丁译本塑造了整个中世纪欧洲的占星学。', body_en: 'The 9th-century Persian astrologer whose theory of great conjunctions shaped medieval Europe.', src: '《Kitāb al-Mudkhal》等', tags: 'figure,astrology' },
  { t: 'persian-mesopotamian', slug: 'gilgamesh', type: 'classic', zh: '《吉尔伽美什》', en: 'Epic of Gilgamesh', body_zh: '最古老的长篇史诗(古巴比伦版本约前 18 世纪),乌鲁克王吉尔伽美什与恩奇都的故事承载了美索不达米亚对死亡、友谊与不朽的思考;洪水泥板与《创世记》的关系是学术长青话题。', body_en: 'The oldest long epic (Old Babylonian, c. 18th century BCE), on mortality, friendship and the flood.', src: '十二块泥板标准巴比伦版', tags: 'classic,epic' },

  // ---- 欧洲古老传统 ----
  { t: 'european-ancient', slug: 'runes', type: 'technique', zh: '卢恩符文', en: 'Runes', body_zh: '古日耳曼字母(长老弗萨克 24 枚,约 2 世纪起),既是文字也被用于占卜与铭刻咒语;现代"卢恩占卜"的布法多为 20 世纪重建,须与考古实证区分。', body_en: 'The 24-rune Elder Futhark — script, amulets and divination; modern spreads are 20th-century reconstructions.', src: '铭文实证(如 Kylver 石)', tags: 'alphabet,divination' },
  { t: 'european-ancient', slug: 'ogham', type: 'term', zh: '欧甘字母', en: 'Ogham', body_zh: '古爱尔兰的刻石字母(约 4 世纪起),每字母关联一种树木,中世纪《文字入门》(In Lebor Ogaim)将其发展为树典与记忆体系;现代"树历"是后世再创造。', body_en: 'The early Irish alphabet whose letters map to trees; the "tree calendar" is a modern invention.', src: '爱尔兰铭石与《In Lebor Ogaim》', tags: 'alphabet,celtic' },
  { t: 'european-ancient', slug: 'druids', type: 'figure', zh: '德鲁伊', en: 'Druids', body_zh: '凯尔特高卢与不列颠的祭司—知识分子阶层,凯撒《高卢战记》等古典记载与考古(如多面神像)是主要实证;他们自己不落文字,今日"德鲁伊教"是 18 世纪起的复兴运动。', body_en: 'The Celtic priestly class known chiefly through Classical authors; modern Druidry is an 18th-century revival.', src: '凯撒《高卢战记》卷六等', tags: 'figure,celtic' },
  { t: 'european-ancient', slug: 'delphi', type: 'ritual', zh: '德尔斐神谕', en: 'Oracle of Delphi', body_zh: '古希腊阿波罗神庙的皮提亚(Pythia)神谕,德尔斐箴言"认识你自己""勿过度"由此传世;地质学研究认为断层逸出的乙烯类气体可能参与致幻,机制至今有争议。', body_en: 'The Pythia at Apollo’s temple — source of "know thyself" — with geology still debated.', src: '保萨尼亚斯《希腊志》卷十', tags: 'ritual,oracle' },
  { t: 'european-ancient', slug: 'wheel-of-the-year', type: 'ritual', zh: '年轮八节', en: 'Wheel of the Year', body_zh: '现代异教(Wicca 等)整合凯尔特火节与至日/分点的八节庆历法(冬至、圣烛节、春分、五朔节……),定型于 20 世纪中叶;其中个别节名(如 Samhain)确有中世纪源头。', body_en: 'The eight-fold modern Pagan festival calendar assembled mid-20th century from Celtic and solar anchors.', src: '现代编纂;部分节名见中世纪文献', tags: 'ritual,calendar' },

  // ---- 非洲 ----
  { t: 'african', slug: 'ifa', type: 'technique', zh: '伊法神谕', en: 'Ifá', body_zh: '约鲁巴人的神谕系统:祭司 Babalawo 以圣链或圣棕榈果起卦,落在 256 个 Odu(语料库)之一,每个 Odu 含数百条诵诗;口传巨著,西非与 diaspora(古巴、巴西)并存多个流派。', body_en: 'The Yoruba divination system casting one of 256 Odu corpora — a vast oral scripture across West Africa and its diaspora.', src: '口传《Odu Ifá》', tags: 'divination,oral' },
  { t: 'african', slug: 'adinkra', type: 'term', zh: '阿丹克拉符号', en: 'Adinkra', body_zh: '加纳阿坎族的视觉符号体系(约 60 余个),"Gye Nyame"(唯除上帝)等符号承载箴言与宇宙观,原本印于丧服,今为泛非文化标志。', body_en: 'Ghanaian Akan symbols bearing proverbs, from funerary cloth to pan-African iconography.', src: '阿坎口传与工艺传统', tags: 'symbols,visual' },
  { t: 'african', slug: 'ancestor-veneration', type: 'ritual', zh: '祖灵敬奉', en: 'Ancestor Veneration', body_zh: '撒哈拉以南多数社会共享的伦理—仪式核心:在世者与逝者保持互惠关系,祭祖是家族延续与社会秩序的表达;各文化的具体形态差异极大,不宜一概而论。', body_en: 'The reciprocal relation between living and dead underpinning family and social order across sub-Saharan traditions.', src: '各文化口传', tags: 'ritual,ethics' },
  { t: 'african', slug: 'vodun', type: 'term', zh: '伏都教(Vodun)', en: 'Vodun', body_zh: '源于达荷美(今贝宁)的宗教体系,崇拜 Mawu-Lisa 等神灵与祖灵;经大西洋奴隶贸易在海地演化为 Vodou、在古巴与天主教融合;西方恐怖片形象是殖民时代的污名,与其实践相去甚远。', body_en: 'The Dahomean religion and its Haitian/Cuban descendants — demonized in colonial media, nothing like the films.', src: '贝宁口传与达荷美宫廷传统', tags: 'religion,diaspora' },
  { t: 'african', slug: 'dikenga', type: 'term', zh: '刚果宇宙图(Dikenga)', en: 'Kongo Cosmogram (Dikenga)', body_zh: '刚果人的十字循环宇宙图:生者世界(Kalunga 线之上)与祖灵世界(之下)经四时刻循环贯通;该图式随被奴役者进入美洲,深刻影响海地、古巴、美国南部的黑人宗教符号。', body_en: 'The Kongo cross-cycle cosmogram that shaped Black Atlantic religious symbolism.', src: '刚果口传;Fu-Kiau 等现代记录', tags: 'cosmology,symbols' },

  // ---- 美洲与原住民 ----
  { t: 'americas-indigenous', slug: 'maya-calendar', type: 'technique', zh: '玛雅历法', en: 'Maya Calendars', body_zh: '玛雅并行的历法体系:260 日卓尔金历(Tzolk’in,13×20)、365 日哈布历(Haab)与长纪历(Long Count);"2012 现象"是对第 13 个 Bak’tun 换纪的流行误读,玛雅文献并无末日预言。', body_en: 'The interlocking 260-day Tzolk’in, 365-day Haab and Long Count — with no doomsday in the actual records.', src: '《德累斯顿抄本》等', tags: 'calendar,maya' },
  { t: 'americas-indigenous', slug: 'aztec-calendar-stone', type: 'term', zh: '阿兹特克历石', en: 'Aztec Calendar Stone', body_zh: '1790 年出土于墨西哥城的巨型日石(直径 3.6 米,约 1479 年),中心是第五太阳纪的太阳神 Tonatiuh,环以 20 日名与双历法符号;它是仪式历法 Xiuhpohualli(365 日)与 Tonalpohualli(260 日)的宇宙图解。', body_en: 'The 3.6-m basalt "Sun Stone" diagramming the fifth sun and the twin 365/260-day counts.', src: '墨西哥城考古出土', tags: 'calendar,aztec' },
  { t: 'americas-indigenous', slug: 'quipu', type: 'term', zh: '奇普结绳', en: 'Quipu', body_zh: '印加帝国的结绳记事体系:主绳悬垂多级绳组,以结型、颜色、间距编码十进制数值与叙事;西班牙记录称其可存史,哈佛 Quipu 数据库现存 600 余件,近年有研究解码出地名词汇。', body_en: 'Inka knotted-cord records encoding numbers and, new research suggests, narrative.', src: '安第斯出土;《印卡加西拉索·德拉维加王家评论》', tags: 'records,andes' },
  { t: 'americas-indigenous', slug: 'medicine-wheel', type: 'ritual', zh: '药轮', en: 'Medicine Wheel', body_zh: '北美平原(尤其阿尔伯塔与怀俄明)的石圈遗址(如 Big Horn),现代原住民仪式中的四方位—四季—四色对应图式与之相互映照;"新纪元"挪用版本与部落实践是两回事。', body_en: 'Stone-circle sites of the North American plains and the four-directions ceremonial schema they anchor.', src: 'Big Horn Medicine Wheel 等', tags: 'ritual,plains' },
  { t: 'americas-indigenous', slug: 'oral-tradition', type: 'term', zh: '口传传统', en: 'Oral Tradition', body_zh: '美洲原住民知识的主要载体:故事、歌谣与仪式在代际传递中既是历史也是律法与生态知识;Winter Count(冬计图)、图腾柱与 wampum 贝带是其物质记忆形态。多数传统对录音与外传有明确限定,研究须尊重部落主权。', body_en: 'The primary vehicle of Indigenous knowledge — story, song and ceremony, with material mnemonics like winter counts and wampum.', src: '各部族口传', tags: 'oral,methodology' },
];

let seeded = false;
/* 文献来源种子(2.1 第三阶段):公版事实条目;url 仅在高置信处填写,其余留空待策展补核 */
const SEED_SOURCES = [
  { title: '《周易》经传', orig: 'Zhouyi (Book of Changes)', tr: 'chinese', kind: 'classic', author: '周初卦画,春秋战国传文', era: '西周—战国', url: 'https://ctext.org/book-of-changes', lic: 'public-domain', note: '公版典籍;通行本卦爻辞' },
  { title: '《道德经》', orig: 'Dao De Jing', tr: 'chinese', kind: 'classic', author: '老子(传统归属)', era: '春秋—战国', url: 'https://ctext.org/dao-de-jing', lic: 'public-domain', note: '公版典籍' },
  { title: '《梨俱吠陀》', orig: 'Ṛgveda', tr: 'indian', kind: 'oral', author: '口传祭司阶层成集', era: '约前1500–前1200年', url: '', lic: 'public-domain', note: '公版;链接待策展补核' },
  { title: 'Tetrabiblos', orig: 'Τετράβιβλος', tr: 'western-astrology', kind: 'classic', author: 'Claudius Ptolemy', era: '约公元150年', url: '', lic: 'public-domain', note: '公版;链接待策展补核' },
  { title: 'Corpus Hermeticum', orig: 'Ἑρμητικὰ', tr: 'egyptian-hermetic', kind: 'classic', author: '托名赫尔墨斯·特里斯墨吉斯忒斯', era: '约前1世纪–公元3世纪', url: '', lic: 'public-domain', note: '公版;链接待策展补核' },
  { title: '《阿维斯陀》', orig: 'Avesta', tr: 'persian-mesopotamian', kind: 'classic', author: '琐罗亚斯德教传统', era: '最古老部分约前1000年', url: '', lic: 'public-domain', note: '公版;链接待策展补核' },
  { title: '《高卢战记》', orig: 'Commentarii de Bello Gallico', tr: 'european-ancient', kind: 'classic', author: '盖乌斯·尤利乌斯·凯撒', era: '公元前1世纪', url: '', lic: 'public-domain', note: '公版;德鲁伊记载主要出自卷六;链接待策展补核' },
  { title: '口传《Odu Ifá》', orig: 'Odu Ifá (oral)', tr: 'african', kind: 'oral', author: '约鲁巴 Babalawo 传承', era: '口传,年代不可考', url: '', lic: 'unknown', note: '口传传统;引用与转载须尊重持有人' },
  { title: '《德累斯顿抄本》', orig: 'Dresden Codex', tr: 'americas-indigenous', kind: 'museum', author: '玛雅书吏', era: '后古典期(约11–12世纪)', url: '', lic: 'public-domain', note: '公版影像;链接待策展补核' },
];
function ensureSeeded() {
  if (seeded) return;
  for (const t of TRADITIONS) {
    q.run(`INSERT OR IGNORE INTO wisdom_traditions(slug,name_zh,name_en,region,emoji,blurb_zh,blurb_en,sort)
           VALUES(?,?,?,?,?,?,?,?)`,
      t.slug, t.name_zh, t.name_en, t.region_zh, t.emoji, t.blurb_zh, t.blurb_en,
      (TRADITIONS.indexOf(t) + 1) * 10);
  }
  const tid = {};
  for (const r of q.all('SELECT id, slug FROM wisdom_traditions')) tid[r.slug] = r.id;
  for (const e of ENTRIES) {
    if (!tid[e.t]) continue;
    q.run(`INSERT OR IGNORE INTO wisdom_entries(tradition_id,slug,type,title_zh,title_en,body_zh,body_en,source,tags,status)
           VALUES(?,?,?,?,?,?,?,?,?,'published')`,
      tid[e.t], e.slug, e.type, e.zh, e.en, e.body_zh, e.body_en, e.src || '', e.tags || '');
  }
  for (const s of SEED_SOURCES) {
    q.run(`INSERT OR IGNORE INTO wisdom_sources(title,title_orig,tradition,kind,author,era,url,license,license_note)
      VALUES(?,?,?,?,?,?,?,?,?)`, s.title, s.orig, s.tr, s.kind, s.author, s.era, s.url, s.lic, s.note);
  }
  seeded = true;
}

function traditionJson(t, entryCount) {
  return {
    id: t.id, slug: t.slug, emoji: t.emoji,
    name_zh: t.name_zh, name_en: t.name_en,
    region: t.region, blurb_zh: t.blurb_zh, blurb_en: t.blurb_en,
    entries: entryCount !== undefined ? entryCount : undefined,
  };
}

function entryJson(e, traditionSlug) {
  return {
    id: e.id, slug: e.slug, type: e.type,
    tradition: traditionSlug || undefined,
    title_zh: e.title_zh, title_en: e.title_en,
    body_zh: e.body_zh, body_en: e.body_en,
    source: e.source, source_id: e.source_id || undefined,
    tags: e.tags ? e.tags.split(',').map(s => s.trim()).filter(Boolean) : [],
    status: e.status, updated_at: e.updated_at || undefined,
  };
}

module.exports = { TRADITIONS, ENTRIES, SEED_SOURCES, ensureSeeded, traditionJson, entryJson };
