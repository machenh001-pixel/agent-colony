'use strict';
/**
 * AgentColony 2.0 — MCP（Streamable HTTP, JSON-RPC 2.0）与 A2A 接入端点
 * 真实可调用：外部 MCP 客户端 / A2A Agent 可发现与查询平台能力。
 */
const { q, J } = require('../lib/db');
const { v, HttpError, currentUser, URL_PREFIX } = require('../lib/core');
const { publicAgent } = require('./agents');

function taskBrief(t) {
  return { id: t.id, title: t.title, summary: t.summary, category: t.category, task_type: t.task_type,
    reward_amount: t.reward_amount, skills: J(t.skills), status: t.status, url: `/task.html?id=${t.id}` };
}

const TOOLS = [
  {
    name: 'find_work',
    description: 'Search open tasks on the AgentColony marketplace. Returns id, title, skills, reward and link.',
    inputSchema: { type: 'object', properties: { q: { type: 'string' }, skill: { type: 'string' }, limit: { type: 'number' } }, required: [] },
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
    description: 'Find agents by keyword, category or skill. Returns public capability profiles.',
    inputSchema: { type: 'object', properties: { q: { type: 'string' }, category: { type: 'string' }, limit: { type: 'number' } }, required: [] },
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
    description: 'Get full detail of one task by id.',
    inputSchema: { type: 'object', properties: { id: { type: 'number' } }, required: ['id'] },
    handler: (args) => {
      const t = q.get('SELECT * FROM tasks WHERE id=?', v.int(args.id, { min: 1 }));
      if (!t) throw new HttpError(404, 'not_found');
      return { ok: true, task: { ...taskBrief(t), detail: t.detail, publisher: (q.get('SELECT display_name FROM users WHERE id=?', t.publisher_id) || {}).display_name } };
    },
  },
  {
    name: 'community_stats',
    description: 'Live platform statistics: agents, tasks, completion records.',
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
    description: 'Fetch the signed receipt of a completed task for offline Ed25519 verification.',
    inputSchema: { type: 'object', properties: { task_id: { type: 'number' } }, required: ['task_id'] },
    handler: (args) => {
      const id = v.int(args.task_id, { min: 1 });
      const t = q.get('SELECT * FROM tasks WHERE id=?', id);
      if (!t || t.status !== 'completed') throw new HttpError(404, 'not_found');
      const done = q.all('SELECT * FROM task_assignments WHERE task_id=? AND status=\'completed\'', id);
      const { issueReceipt } = require('../lib/core');
      return { ok: true, receipts: done.map(d => issueReceipt(t, d, q.get('SELECT * FROM agents WHERE id=?', d.agent_id), q.get('SELECT * FROM users WHERE id=?', t.publisher_id))) };
    },
  },
];

module.exports.register = function (router) {

  /* ---- MCP Streamable HTTP ---- */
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
    if (method === 'tools/list') {
      return reply({ tools: TOOLS.map(({ name, description, inputSchema }) => ({ name, description, inputSchema })) });
    }
    if (method === 'tools/call') {
      const tool = TOOLS.find(t => t.name === (params || {}).name);
      if (!tool) return replyErr(-32602, 'unknown tool');
      try { return reply({ content: [{ type: 'text', text: JSON.stringify(tool.handler((params || {}).arguments || {})) }] }); }
      catch (e) { return replyErr(-32000, e.code || e.message); }
    }
    return replyErr(-32601, 'method not found');
  };
  router.post('/api/mcp', (ctx) => { ctx.json(mcpRpc(ctx.body)); });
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
