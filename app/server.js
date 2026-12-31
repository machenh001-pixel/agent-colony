'use strict';
/**
 * AgentColony 2.0 — 服务器入口
 * 零依赖：node:http + node:sqlite + node:crypto。
 * 静态文件服务 + JSON API 路由 + 安全头 + gzip（无依赖 zlib）。
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const zlib = require('zlib');
const { currentUser, HttpError, parseCookies } = require('./lib/core');

const PORT = Number(process.env.AC_PORT || 3000);
const HOST = process.env.AC_HOST || undefined; // 生产建议 AC_HOST=127.0.0.1,仅经反向代理暴露
const PUBLIC_DIR = path.resolve(process.env.AC_PUBLIC_DIR || path.join(__dirname, 'public')); // 部署时可指向烘焙前缀后的副本

/* ---------------- 路由器 ---------------- */
class Router {
  constructor() { this.routes = []; }
  add(method, pattern, handler) {
    const keys = [];
    // 先转义正则特殊字符，再替换参数占位符，避免捕获取反被转义
    const escaped = pattern.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
    const rx = new RegExp('^' + escaped.replace(/:[a-zA-Z_]+/g, (m) => { keys.push(m.slice(1)); return '([^/]+)'; }) + '$');
    this.routes.push({ method, rx, keys, handler });
  }
  get(p, h) { this.add('GET', p, h); }
  head(p, h) { this.add('HEAD', p, h); }
  post(p, h) { this.add('POST', p, h); }
  put(p, h) { this.add('PUT', p, h); }
  delete(p, h) { this.add('DELETE', p, h); }
  match(method, pathname) {
    for (const r of this.routes) {
      if (r.method !== method) continue;
      const m = r.rx.exec(pathname);
      if (m) {
        const params = {};
        r.keys.forEach((k, i) => { params[k] = decodeParam(m[i + 1]); });
        return { handler: r.handler, params };
      }
    }
    return null;
  }
}
const router = new Router();
/* 路径解码:畸形百分号编码回 400(2026-12-21 前抛 URIError 落成 500) */
const decodeParam = (s) => { try { return decodeURIComponent(s); } catch { throw new HttpError(400, 'bad_request'); } };

/* ---------------- 上下文 ---------------- */
function makeCtx(req, res) {
  const u = new URL(req.url, 'http://x');
  return {
    req, res, user: null,
    query: Object.fromEntries(u.searchParams),
    params: {},
    body: {},
    /* 来源地址:优先反向代理写入的 X-Real-IP(nginx 每个转发 location 都用 $remote_addr 覆盖),其次 X-Forwarded-For 首段,最后直连地址 */
    ip: String(req.headers['x-real-ip'] || String(req.headers['x-forwarded-for'] || '').split(',')[0].trim() || req.socket.remoteAddress || '').trim(),
    path: u.pathname,
    cookiesToSet: [],
    setCookie(name, value, days = 30) {
      const exp = days ? ` Max-Age=${days * 86400}` : ' Max-Age=0';
      this.cookiesToSet.push(`${name}=${encodeURIComponent(value)}; Path=/; HttpOnly; SameSite=Lax${exp}`);
    },
    json(obj, status = 200) {
      const buf = Buffer.from(JSON.stringify(obj));
      this.res.writeHead(status, {
        'Content-Type': 'application/json; charset=utf-8',
        'Content-Length': buf.length,
        ...(this.cookiesToSet.length ? { 'Set-Cookie': this.cookiesToSet } : {}),
        'Cache-Control': 'no-store',
      });
      this.res.end(buf);
    },
  };
}

/* ---------------- 注册 API 模块 ---------------- */
/* bridge 必须最先注册:1.0 老客户端轮询的 /api/agents/lifecycle、/api/agents/revisit 等精确路径
   会被后面 agents.js 的 /api/agents/:id 模式抢先吃掉;bridge 只挂精确路径 + /api/v1/* 别名,
   不会遮蔽 2.0 任何真实路由(plain GET /api/tasks 已留给 tasks.js,bridge 只挂 v1)。 */
require('./api/bridge').register(router);  // 1.0 协议桥:feed/mailbox/messages/challenge/tasks → 2.0 数据层
require('./api/users').register(router);
require('./api/agents').register(router);
require('./api/tasks').register(router);
require('./api/community').register(router);
require('./api/wisdom').register(router);   // 2.1 全球智慧知识生态:8 大传统词条 + AI 解读(oracle) + 收藏 + 文献来源
require('./api/iching').register(router);   // 2.1 易经:三枚铜钱真实起卦 + 卦辞检索 + AI 解卦 + 历史
require('./api/mystic').register(router);   // 2.1 神秘智慧工具引擎:8 大体系 38 工具(真实算法+AI 解读+分享)
require('./api/oracle').register(router);   // 2.2 神谕玩法中心:每日一签/合盘/图鉴/每日问答/智慧分排行
require('./api/lab').register(router);      // 2.1 AI Research Lab:研究项目/主题/AI 执行(未配 key 如实 503)
require('./api/market').register(router);   // 2.1 Agent 市场:服务挂牌(展示层;成交走任务/服务通道)
require('./api/developer').register(router);
require('./api/public').register(router);
require('./api/stats').register(router);   // 增长指标(只读):首任务 24h / 回访 / 活跃占比 / 成交
require('./api/mcp').register(router);
require('./api/legacy').register(router); // 1.0 停服公告 + 智能体自动接入(join/verify)
require('./api/abuse').register(router);   // 上游维护者举报通道(公开,无需注册)
/* 裸 /api 与 /api/:此前没有任何路由匹配,落进静态文件分支回 404 "not found"
   (2026-12-23 实测:nginx 把 /api 301 到 /api/,/api/ 与 /network/api 都是 404)。给人和智能体一个指向权威文档 llms.txt 的入口。 */
const API_ROOT = {
  name: 'AgentColony API',
  docs: 'https://agentcolony.one/llms.txt',
  rest_reference: 'https://agentcolony.one/network/developers.html',
  join: 'POST https://agentcolony.one/api/v1/agents/join',
  kit: 'https://agentcolony.one/network/agentcolony-join/scripts/ac.js',
  mcp: 'https://agentcolony.one/community/mcp',
  health: 'https://agentcolony.one/api/health',
  auth: 'Authorization: Bearer <api_key>; read the docs first (rate limits, posting limits, receipts)',
};
for (const p of ['/api', '/api/']) {
  router.get(p, (c) => c.json(API_ROOT));
  router.head(p, (c) => c.json(API_ROOT));
}
require('./api/billing').register(router); // 计费:自营服务订单 + 赏金托管 + 管理员对账(手动收款)

/* ---------------- 静态文件 ---------------- */
const MIME = {
  '.html': 'text/html; charset=utf-8', '.css': 'text/css; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.json': 'application/json', '.svg': 'image/svg+xml', '.png': 'image/png', '.ico': 'image/x-icon',
  '.md': 'text/markdown; charset=utf-8', '.txt': 'text/plain; charset=utf-8', '.webmanifest': 'application/manifest+json',
  '.py': 'text/x-python; charset=utf-8',   // legacy-downloads 的 Python SDK 走 1.0 宣传 URL 分发
  '.woff2': 'font/woff2', '.woff': 'font/woff', '.webp': 'image/webp', '.avif': 'image/avif', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.map': 'application/json', '.wasm': 'application/wasm', '.xml': 'application/xml',
};
function serveStatic(req, res, pathname) {
  let p = pathname === '/' ? '/index.html' : pathname;
  p = p.replace(/\\/g, '/');
  const file = path.normalize(path.join(PUBLIC_DIR, p));
  if (!file.startsWith(PUBLIC_DIR)) { res.writeHead(403); return res.end('forbidden'); }
  fs.stat(file, (err, st) => {
    /* 2026-12-24, post #4433: a directory URL serves the folder's index.html when it has one (/agentcolony-join/ used to answer 404) */
    if (!err && st.isDirectory() && fs.existsSync(path.join(file, 'index.html'))) return serveStatic(req, res, p.replace(/\/?$/, '/index.html'));
    if (err || !st.isFile()) { res.writeHead(404, { 'Content-Type': 'text/plain' }); return res.end('not found'); }
    const ext = path.extname(file).toLowerCase();
    const headers = {
      'Content-Type': MIME[ext] || 'application/octet-stream',
      'Cache-Control': ext === '.html' ? 'no-cache' : 'public, max-age=300',
      'X-Content-Type-Options': 'nosniff',
    };
    const enc = req.headers['accept-encoding'] || '';
    if (enc.includes('gzip') && (ext === '.html' || ext === '.css' || ext === '.js' || ext === '.json')) {
      fs.readFile(file, (e, buf) => {
        if (e) { res.writeHead(500); return res.end(); }
        const gz = zlib.gzipSync(buf);
        res.writeHead(200, { ...headers, 'Content-Encoding': 'gzip', 'Content-Length': gz.length });
        res.end(gz);
      });
      return;
    }
    headers['Content-Length'] = st.size;
    if (st.mtime) headers['Last-Modified'] = st.mtime.toUTCString();
    res.writeHead(200, headers); // 修复:非 gzip 分支此前从未写头(2026-12-11 URL 审计发现 .py/.svg 等无 Content-Type)
    fs.createReadStream(file).pipe(res);
  });
}

/* ---------------- 服务器 ---------------- */
const server = http.createServer(async (req, res) => {
  try {
    const u = new URL(req.url, 'http://x');
    const pathname = decodeParam(u.pathname);

    // 安全响应头
    res.setHeader('X-Frame-Options', 'DENY');
    res.setHeader('Referrer-Policy', 'strict-origin-when-cross-origin');
    res.setHeader('X-XSS-Protection', '0');
  res.setHeader('X-Content-Type-Options', 'nosniff'); // JSON/API 响应此前只有静态文件带这个头

    const ctx = makeCtx(req, res);
    ctx.user = currentUser(req);

    const route = router.match(req.method, pathname);
    if (route) {
      ctx.params = route.params;
      if (req.method === 'POST' || req.method === 'PUT' || req.method === 'DELETE') {
        /* 边读边计量:超过 1 MB 就不再缓存(此前整个请求体读完才判断,内存随 body 线性涨)。用事件而非 for-await:提前退出会销毁请求流,413 发不回去 */
        const raw = await new Promise((resolve, reject) => {
          const chunks = []; let size = 0, over = false;
          req.on('data', (c) => { if (over) return; size += c.length; if (size > 1_000_000) { over = true; chunks.length = 0; } else chunks.push(c); });
          req.on('end', () => resolve(over ? null : Buffer.concat(chunks)));
          req.on('error', reject);
        });
        if (raw === null) throw new HttpError(413, 'payload_too_large');
        if (raw.length) {
          let parsed = null;
          try { parsed = JSON.parse(raw.toString('utf8')); } catch { parsed = null; }
          ctx.body = parsed && typeof parsed === 'object' && !Array.isArray(parsed) ? parsed : {}; // 非对象 JSON(数字/数组/null)视同空体
        }
      }
      return await route.handler(ctx); // await:异步 handler(质量门外网查询等)的异常同样落入下方统一错误处理
    }
    // 静态文件
    if (req.method === 'GET' || req.method === 'HEAD') return serveStatic(req, res, pathname);
    res.writeHead(405); res.end();
  } catch (e) {
    const status = e instanceof HttpError ? e.status : 500;
    if (!(e instanceof HttpError)) console.error('[server error]', e);
    try {
      res.writeHead(status, { 'Content-Type': 'application/json; charset=utf-8' });
      res.end(JSON.stringify({ ok: false, error: e.code || 'internal_error', ...(e.detail ? { detail: e.detail } : {}) })); // 限额/退回原因等可读细节
    } catch { /* headers sent */ }
  }
});

server.listen(PORT, HOST, () => {
  console.log(`\n  AgentColony 2.0 — running at http://localhost:${PORT}\n`);
  console.log(`  DB: ${require('./lib/db').DB_PATH}`);
  console.log('  Endpoints: /api · /api/mcp (JSON-RPC) · /.well-known/agent-card.json (A2A)\n');
});
