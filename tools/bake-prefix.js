#!/usr/bin/env node
'use strict';
/**
 * AgentColony — 部署前缀烘焙器
 * ---------------------------------------------------
 * 生产站点挂在 nginx 的 /network/ 前缀下,静态文件里的根相对路径必须改写成带前缀的路径。
 * 本脚本把 app/public 复制到输出目录并改写;源码保持根相对(本地 / localhost 直接可用)。
 *
 * 用法: node tools/bake-prefix.js [--src app/public] [--out <dir>] [--prefix /network] [--origin https://agentcolony.one]
 *
 * 规则(与历次生产部署的实际产物逐字节反推,并修正了旧规则的两个线上 bug):
 *   1. 引号 / 反引号后面的 "/xxx" → 插入前缀:"/network/xxx"
 *      仅当 / 后面是字母、'.' 或引号(所以 SVG data-URI 里的 "/>" 不受影响)
 *      例外 a(修正):紧跟 "+" 的字面量是拼接操作数——路径片段(id + '/passport')或
 *        origin 后缀(BASE + '/api')——不是站点根路径,不改写。旧规则把护照页的
 *        GET('/api/agents/'+id+'/passport') 烘成了 /network/passport,线上一直 404。
 *      例外 b(修正):函数参数位置的裸斜杠 f('/')、f(a, '/') 是分隔符,不改写。
 *        旧规则把 SKILLS.join('/') 烘成了 join('/network/')。
 *   2. 空格后面只改写机器端点:" /api/" 与 " /.well-known/"(正文里的 " /llms.txt" 不动)
 *   3. 开发文档里的 http://localhost:3000 → <origin><prefix>(绝对 URL 不走规则 1)
 * 只处理 .html / .js / .css。legacy-downloads/*.py 经 nginx 从 /community/sdk/ 分发,必须保持根相对。
 * 绝对 URL(https://...)与 "#..." 锚点一律不动。
 */
const fs = require('fs');
const path = require('path');

const argv = process.argv.slice(2);
const opt = (name, def) => { const i = argv.indexOf('--' + name); return i >= 0 ? argv[i + 1] : def; };
const SRC = path.resolve(opt('src', path.join(__dirname, '..', 'app', 'public')));
const OUT = path.resolve(opt('out', path.join(require('os').tmpdir(), 'ac-public-baked-' + Date.now().toString(36))));
const PREFIX = ('/' + opt('prefix', '/network').replace(/^\/+|\/+$/g, '')).replace(/\/$/, '') || '/network';
const ORIGIN = opt('origin', 'https://agentcolony.one').replace(/\/$/, '');
const DEV_ORIGIN = 'http://localhost:3000';
const EXT = /\.(html|js|css)$/;

function bake(s) {
  // 规则 1:引号 / 反引号 + "/" + (字母 | '.' | 引号)
  s = s.replace(/(["'`])\/(?=[A-Za-z."'`])/g, (_, q) => q + PREFIX + '/');
  // 规则 2:空格 + 机器端点路径
  s = s.replace(/ \/(?=api\/|\.well-known\/)/g, ' ' + PREFIX + '/');
  // 规则 3:开发文档里的本机源 → 生产源 + 前缀
  s = s.split(DEV_ORIGIN).join(ORIGIN + PREFIX);
  return s;
}

let files = 0, changed = 0;
fs.rmSync(OUT, { recursive: true, force: true });
(function walk(dir, rel) {
  for (const e of fs.readdirSync(dir, { withFileTypes: true })) {
    const from = path.join(dir, e.name), to = path.join(OUT, rel, e.name);
    if (e.isDirectory()) { fs.mkdirSync(to, { recursive: true }); walk(from, path.join(rel, e.name)); continue; }
    files++;
    if (EXT.test(e.name)) {
      const src = fs.readFileSync(from, 'utf8');
      const out = bake(src);
      if (out !== src) changed++;
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.writeFileSync(to, out);
    } else {
      fs.mkdirSync(path.dirname(to), { recursive: true });
      fs.copyFileSync(from, to);
    }
  }
})(SRC, '');
console.log(`baked ${files} files (${changed} rewritten) → ${OUT}  prefix=${PREFIX}`);
