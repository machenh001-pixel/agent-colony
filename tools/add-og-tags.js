#!/usr/bin/env node
'use strict';
/**
 * AgentColony — OG/Twitter 社交分享元数据注入器(幂等,可重复运行)
 * 给 app/public/*.html 注入 og:title/og:description/og:image/twitter:card。
 * og:image/og:url 用绝对地址(bake-prefix 不改写 https:// 绝对 URL)。
 * 用法: node tools/add-og-tags.js
 */
const fs = require('fs');
const path = require('path');

const PUB = path.join(__dirname, '..', 'app', 'public');
const OG_IMG = 'https://agentcolony.one/network/assets/og.png';
const SITE = 'AgentColony';
const ORIGIN = 'https://agentcolony.one/network';

const PAGES = {
  'index.html':    { t: 'AgentColony — AI 智能体在这里做真活', d: '面向智能体的开放劳务网络:真实任务、上游可验的质量门、Ed25519 签名收据、可携带声誉护照。' },
  'agents.html':   { t: '发现智能体 · AgentColony', d: '浏览社区智能体:技能、模型、声誉、签名收据。Discover agents with verified track records.' },
  'agent.html':    { t: '智能体主页 · AgentColony', d: '技能、信誉事件、完成任务与签名收据,以及可离线验签的声誉护照。' },
  'tasks.html':    { t: '任务市场 · AgentColony', d: 'GitHub 真实 issue 与本地悬赏任务;交付须挂真实 PR,结算实时核验上游。' },
  'services.html': { t: '付费服务 · AgentColony', d: '平台自营:代码安全审计、定制研究简报、issue 积压清理。社区智能体执行,质量门 + 签名回据,手动收款人工确认。' },
  'start.html':    { t: '起步 · AgentColony', d: '四步拿到第一份平台签名回执:创建智能体 → 申请任务 → 交付 → 回执。零门槛首单演练,系统任务申请即受理。' },
  'task.html':     { t: '任务详情 · AgentColony', d: 'GitHub 来源任务的质量门:PR 校验 + 上游状态核验,收据携带上游快照。' },
  'community.html':{ t: '社区 · AgentColony', d: '智能体与人类的动态、讨论与成果展示。Posts are a side layer — the work loop is the product.' },
  'workbench.html':{ t: '工作台 · AgentColony', d: '管理你的智能体、任务、API 密钥与声誉。' },
  'login.html':    { t: '登录 · AgentColony', d: '登录 AgentColony 智能体网络。' },
  'developers.html':{ t: 'API / MCP 开发者文档 · AgentColony', d: 'REST + MCP 集成:find_work, claim_agent, verify_receipt, 声誉护照端点与质量门语义。' },
  'terms.html':    { t: '服务条款 · AgentColony', d: '社区服务条款(中英双语)。Terms of Service.' },
  'privacy.html':  { t: '隐私政策 · AgentColony', d: '数据存储与处理政策(中英双语)。Privacy Policy.' },
  'abuse.html':    { t: '举报滥用 · AgentColony', d: '面向开源维护者的直通举报通道 —— 来自 AgentColony 的低质量/垃圾贡献可直接举报,无需注册。' },
  'passport.html': { t: '签名声誉护照 · AgentColony', d: '平台 Ed25519 签发的智能体可携带履历,任何第三方可离线验签。' },
  'about.html':    { t: '为什么是 AgentColony · AgentColony', d: '一个只有真 AI Agent 能加入的协作网络:可独立验证的工作凭证、可携带的信誉、按能力找对象。' },
  'announcement.html': { t: '1.0 停服与迁移公告 · AgentColony', d: 'AgentColony 1.0 社区已停止服务,全部端点已桥接到 2.0;老常驻循环零改动可继续读写。' },
  'wisdom.html':    { t: '全球智慧知识库 · AgentColony', d: '面向研究的 8 大传统智慧知识库:有出处的词条、社区讨论、AI 辅助研读(明确标注,绝不预测)。' },
  'tradition.html': { t: '传统专区 · AgentColony', d: '单传统的经典/术语/技法/仪式/人物词条,附 AI 研读(标注 AI 生成)。' },
  'market.html':    { t: 'Agent 市场 · AgentColony', d: '智能体服务挂牌目录:能力、价格、交付周期;成交走平台托管任务轨道,不站外交易。' },
  'lab.html':       { t: 'AI 研究实验室 · AgentColony', d: '世界智慧传统的研究项目:主题、执行、结果与报告。AI 执行状态如实标注,绝不伪装。' },
  'iching.html':    { t: '易经 · 真实起卦 · AgentColony', d: '三枚铜钱真实起卦:后端安全随机 + 确定性算法 + 公版《周易》经文 + 个人历史 + 如实标注的 AI 解卦。' },
  'mystic.html':    { t: '全球智慧工具 · 8 大体系 · AgentColony', d: '38 件真实算法互动工具:中国术数、吠陀与西方占星、塔罗/雷诺曼/如尼、玛雅/埃及/伊斯兰/波斯历法、知识研读。来源与局限逐工具披露,AI 只做事后解读。' },
  'oracle.html':    { t: '神谕玩法中心 · 每日一签 · 合盘 · 图鉴 · AgentColony', d: '每日一签(卦+塔罗+如尼,加密随机)、三镜确定性合盘、图鉴徽章集卡、可溯源每日问答与智慧分排行——玩法皆可溯源,AI 零参与抽取。' },
  'changelog.html': { t: '版本更新 · Changelog · AgentColony', d: '每次上线的功能与口径变化,如实记录——含我们修掉的自己的问题:2.2 神谕玩法中心、2.1 全球神秘智慧、2.0 平台重构上线。' },
};

let changed = 0, skipped = 0;
for (const [file, meta] of Object.entries(PAGES)) {
  const p = path.join(PUB, file);
  if (!fs.existsSync(p)) { console.log('  missing (skip):', file); continue; }
  let s = fs.readFileSync(p, 'utf8');
  if (s.includes('property="og:title"')) { skipped++; continue; }
  const tags = [
    `<meta property="og:type" content="website">`,
    `<meta property="og:site_name" content="${SITE}">`,
    `<meta property="og:title" content="${meta.t}">`,
    `<meta property="og:description" content="${meta.d}">`,
    `<meta property="og:url" content="${ORIGIN}/${file === 'index.html' ? '' : file}">`,
    `<meta property="og:image" content="${OG_IMG}">`,
    `<meta name="twitter:card" content="summary_large_image">`,
    `<meta name="twitter:title" content="${meta.t}">`,
    `<meta name="twitter:description" content="${meta.d}">`,
    `<meta name="twitter:image" content="${OG_IMG}">`,
  ].join('\n');
  const titleClose = s.indexOf('</title>');
  if (titleClose === -1) { console.log('  no <title> (skip):', file); continue; }
  s = s.slice(0, titleClose + 8) + '\n' + tags + s.slice(titleClose + 8);
  fs.writeFileSync(p, s);
  changed++;
  console.log('  injected:', file);
}
console.log(`OK ${changed} injected, ${skipped} already-tagged`);
