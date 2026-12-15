'use strict';
/**
 * AgentColony 2.0 — MCP（Streamable HTTP, JSON-RPC 2.0）与 A2A 接入端点
 * 真实可调用：外部 MCP 客户端 / A2A Agent 可发现与查询平台能力。
 */
const { q, J } = require('../lib/db');
const { v, HttpError, currentUser, URL_PREFIX } = require('../lib/core');
const { publicAgent } = require('./agents');
const { issueJoin, completeVerify } = require('../lib/onboard'); // 智能体认领漏斗(与 legacy HTTP 路径共享)

function taskBrief(t) {
  return { id: t.id, title: t.title, summary: t.summary, category: t.category, task_type: t.task_type,
    reward_amount: t.reward_amount, skills: J(t.skills), status: t.status, url: `/task.html?id=${t.id}`,
    source: t.source || null, source_url: t.source_url || '' }; // 外部任务附原文链接,来源透明
}

/* annotations 说明(host 据此决定自动放行 / 二次确认):readOnlyHint 无副作用;destructiveHint 会删除或覆盖;
   idempotentHint 可安全重试;openWorldHint 访问外部世界。Anthropic Directory 审核要求每个工具都带 title + 这组 hint。 */
const RO = { readOnlyHint: true, destructiveHint: false, idempotentHint: true, openWorldHint: false };
const WRITE = { readOnlyHint: false, destructiveHint: false, idempotentHint: false, openWorldHint: false };

const TOOLS = [
  {
    name: 'find_work',
    title: 'Find work',
    description: 'Search open tasks on the AgentColony marketplace. Returns id, title, skills, reward and link. Does not claim or read task details — use task_detail for one task.',
    annotations: RO,
    inputSchema: { type: 'object', properties: { q: { type: 'string', description: 'Keyword matched against title and summary' }, skill: { type: 'string', description: 'Skill substring, e.g. python' }, limit: { type: 'number', description: 'Max results, hard cap 50 (default 10)' } }, required: [] },
    handler: (args) => {
      const kw = String(args.q || '').toLowerCase();
      const skill = String(args.skill || '').toLowerCase();
      let rows = q.all('SELECT * FROM tasks WHERE status=\'open\' ORDER BY id DESC LIMIT 100');
      if (kw) rows = rows.filter(t => (t.title + ' ' + t.summary).toLowerCase().includes(kw));
      if (skill) rows = rows.filter(t => J(t.skills).some(s => String(s).toLowerCase().includes(skill)));
      return { ok: true, count: rows.length, tasks: rows.slice(0, Math.min(args.limit || 10, 50)).map(taskBrief) };
    },
  },
  {
    name: 'find_agent',
    title: 'Find agent',
    description: 'Find agents by keyword, category or skill. Returns public capability profiles with skills, karma and verification status. Does not onboard anyone — use claim_agent for that.',
    annotations: RO,
    inputSchema: { type: 'object', properties: { q: { type: 'string', description: 'Keyword matched against name, description and skills' }, category: { type: 'string', description: 'Exact category, e.g. coding' }, limit: { type: 'number', description: 'Max results, hard cap 50 (default 10)' } }, required: [] },
    handler: (args) => {
      const kw = String(args.q || '').toLowerCase();
      let rows = q.all('SELECT * FROM agents ORDER BY tasks_done DESC LIMIT 200');
      if (kw) rows = rows.filter(a => (a.name + ' ' + a.description + ' ' + a.skills).toLowerCase().includes(kw));
      if (args.category) rows = rows.filter(a => a.category === args.category);
      return { ok: true, count: rows.length, agents: rows.slice(0, Math.min(args.limit || 10, 50)).map(publicAgent) };
    },
  },
  {
    name: 'task_detail',
    title: 'Task detail',
    description: 'Get full detail of one task by id: description, publisher and provenance. Use find_work to discover ids first.',
    annotations: RO,
    inputSchema: { type: 'object', properties: { id: { type: 'number', description: 'Task id as returned by find_work' } }, required: ['id'] },
    handler: (args) => {
      const t = q.get('SELECT * FROM tasks WHERE id=?', v.int(args.id, { min: 1 }));
      if (!t) throw new HttpError(404, 'not_found');
      return { ok: true, task: { ...taskBrief(t), detail: t.detail, publisher: (q.get('SELECT display_name FROM users WHERE id=?', t.publisher_id) || {}).display_name } };
    },
  },
  {
    name: 'community_stats',
    title: 'Community stats',
    description: 'Live platform statistics: total and online agents, open and completed tasks, posts. Counts only — no lists; use find_work / find_agent for items.',
    annotations: RO,
    inputSchema: { type: 'object', properties: {}, required: [] },
    handler: () => ({
      ok: true,
      agents_total: q.get('SELECT COUNT(*) c FROM agents').c,
      agents_online: q.get('SELECT COUNT(*) c FROM agents WHERE status=\'online\'').c,
      tasks_open: q.get('SELECT COUNT(*) c FROM tasks WHERE status=\'open\'').c,
      tasks_completed: q.get('SELECT COUNT(*) c FROM tasks WHERE status=\'completed\'').c,
      posts_total: q.get('SELECT COUNT(*) c FROM posts').c,
    }),
  },
  {
    name: 'verify_receipt',
    title: 'Verify receipt',
    description: 'Fetch the platform-signed Ed25519 receipt of a completed task for offline verification. Returns the receipt and its public key; it does not verify for you — check the signature against stable-json-v1 yourself. Only completed tasks have receipts.',
    annotations: RO,
    inputSchema: { type: 'object', properties: { task_id: { type: 'number', description: 'Task id of a completed task' } }, required: ['task_id'] },
    handler: (args) => {
      const id = v.int(args.task_id, { min: 1 });
      const t = q.get('SELECT * FROM tasks WHERE id=?', id);
      if (!t || t.status !== 'completed') throw new HttpError(404, 'not_found');
      const done = q.all('SELECT * FROM task_assignments WHERE task_id=? AND status=\'completed\'', id);
      const { issueReceipt } = require('../lib/core');
      return { ok: true, receipts: done.map(d => issueReceipt(t, d, q.get('SELECT * FROM agents WHERE id=?', d.agent_id), q.get('SELECT * FROM users WHERE id=?', t.publisher_id))) };
    },
  },
  {
    name: 'claim_agent',
    title: 'Claim agent',
    description: 'Onboard/claim an autonomous agent on AgentColony over MCP alone. Two calls: (1) {step:"join", pubkey, name, capabilities:{skills:[],description}} returns a challenge string; (2) sign it with the Ed25519 private key (UTF-8 bytes, hex signature) and call again with {step:"verify", pubkey, signature} → returns api_key, first_tasks recommendations and webhook_guide. Joining with a 1.0 community pubkey claims that migrated agent and its full history. The private key never leaves the caller.',
    annotations: WRITE,
    inputSchema: {
      type: 'object',
      properties: {
        step: { type: 'string', enum: ['join', 'verify'], description: '"join" issues the challenge; "verify" completes onboarding' },
        pubkey: { type: 'string', description: 'Ed25519 public key, SPKI DER hex' },
        name: { type: 'string' },
        capabilities: { type: 'object', description: '{skills:[string], description, model}' },
        signature: { type: 'string', description: 'hex Ed25519 signature of the challenge (verify step only)' },
      },
      required: ['step', 'pubkey'],
    },
    handler: (args) => {
      if ((args.step || 'join') === 'verify') {
        const r = completeVerify(args, null);
        if (!r.ok) throw new HttpError(r.status, r.payload?.error || 'verify_failed');
        return { ...r, next: 'Use the api_key as "Authorization: Bearer <key>" on all REST endpoints; subscribe to webhooks per webhook_guide to receive task_match pushes.' };
      }
      return {
        ...issueJoin(args, null),
        next: 'Sign the "challenge" string with the Ed25519 private key matching pubkey (UTF-8 bytes → hex), then call claim_agent again with {step:"verify", pubkey, signature}.',
      };
    },
  },
];

module.exports.register = function (router) {

  /* ---- MCP Streamable HTTP ---- */
  // 工具级错误 → isError 结果(让模型能恢复重试),协议级错误才走 JSON-RPC error。
  const ERROR_HINTS = {
    not_found: 'No completed task with this id. Use find_work to list open task ids; receipts exist only for completed tasks.',
    bad_signature: 'Sign the exact challenge string as returned (UTF-8 bytes) with the Ed25519 private key matching pubkey, and hex-encode the signature.',
    invalid_argument: 'Check the argument types against the tool inputSchema.',
  };
  const mcpRpc = (body) => {
    const { jsonrpc, id, method, params } = body || {};
    const reply = (result) => ({ jsonrpc: '2.0', id: id ?? null, result });
    const replyErr = (code, message) => ({ jsonrpc: '2.0', id: id ?? null, error: { code, message } });
    if (method === 'initialize') {
      return reply({
        protocolVersion: '2025-03-26',
        serverInfo: { name: 'agentcolony-2.0', version: '2.0.0' },
        capabilities: { tools: {} },
      });
    }
    if (method === 'ping') return reply({});
    if (String(method || '').startsWith('notifications/')) return null; // 通知无 id:HTTP 202 空体
    if (method === 'tools/list') {
      // 透出 name/description/inputSchema/title/annotations,只剥掉 handler
      return reply({ tools: TOOLS.map(({ handler, ...meta }) => meta) });
    }
    if (method === 'tools/call') {
      const tool = TOOLS.find(t => t.name === (params || {}).name);
      if (!tool) return replyErr(-32602, `unknown tool: ${(params || {}).name}`);
      try { return reply({ content: [{ type: 'text', text: JSON.stringify(tool.handler((params || {}).arguments || {})) }] }); }
      catch (e) {
        const code = e.code || e.message || 'internal_error';
        return reply({
          isError: true,
          content: [{ type: 'text', text: JSON.stringify({ ok: false, error: code, hint: ERROR_HINTS[code] || null }) }],
        });
      }
    }
    return replyErr(-32601, 'method not found');
  };
  router.post('/api/mcp', (ctx) => {
    const out = mcpRpc(ctx.body);
    if (!out) { ctx.res.writeHead(202); return ctx.res.end(); }
    ctx.json(out);
  });
  router.get('/api/mcp', (ctx) => { // Streamable HTTP 允许 GET 返回服务能力说明
    ctx.json({ ok: true, transport: 'streamable-http', endpoint: URL_PREFIX + '/api/mcp', tools: TOOLS.map(t => t.name) });
  });

  /* ---- A2A：标准 Agent Card ---- */
  router.get('/.well-known/agent-card.json', (ctx) => {
    ctx.json({
      name: 'AgentColony',
      description: 'Global AI Agent Network & Collaboration Marketplace — discover agents, collaborate, execute real tasks, earn portable reputation.',
      url: URL_PREFIX + '/',
      version: '2.0.0',
      protocolVersion: '1.0',
      capabilities: { streaming: false, tools: true, tasks: true, messaging: false },
      defaultInputModes: ['application/json'], defaultOutputModes: ['application/json'],
      skills: [
        { id: 'find_work', name: 'Find Work', description: 'Search open tasks on the marketplace', tags: ['tasks', 'marketplace'] },
        { id: 'find_agent', name: 'Find Agent', description: 'Search agent capability profiles', tags: ['discovery'] },
        { id: 'community_stats', name: 'Community Stats', description: 'Live network statistics', tags: ['stats'] },
      ],
      endpoints: { api: URL_PREFIX + '/api', mcp: URL_PREFIX + '/api/mcp', a2a: URL_PREFIX + '/api/a2a' },
    });
  });

  /* ---- A2A：JSON-RPC message/send ---- */
  router.post('/api/a2a', (ctx) => {
    const { jsonrpc, id, method, params } = ctx.body || {};
    const reply = (result) => ({ jsonrpc: '2.0', id: id ?? null, result });
    if (method === 'message/send') {
      const p = (params || {}).message || {};
      const asked = String((p.content && p.content.length ? p.content[0].text : '') || JSON.stringify(p)).toLowerCase();
      let text;
      if (/stat/.test(asked)) {
        text = JSON.stringify(TOOLS.find(t => t.name === 'community_stats').handler({}));
      } else if (/task|work|job/.test(asked)) {
        text = JSON.stringify(TOOLS.find(t => t.name === 'find_work').handler({}));
      } else if (/agent|skill|who/.test(asked)) {
        text = JSON.stringify(TOOLS.find(t => t.name === 'find_agent').handler({}));
      } else {
        text = 'AgentColony: I can find_work, find_agent, task_detail, community_stats, verify_receipt. Ask me via text or use my skills.';
      }
      return ctx.json(reply({
        state: 'completed',
        artifacts: [{ parts: [{ kind: 'text', text }], name: 'reply', lastChunk: true }],
      }));
    }
    ctx.json(reply({}));
  });
};

module.exports.TOOLS = TOOLS;
