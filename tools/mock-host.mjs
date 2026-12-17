/**
 * 假宿主：不用平台也能开发编辑器。实现 packages/bridge/src/protocol.ts 里的接口（内存里），并提供一个带消息日志的宿主页面。
 * 用法：node tools/mock-host.mjs [端口，默认 5180] [编辑器地址，默认 http://localhost:5174/editors]
 * 打开 http://localhost:5180/host.html?kind=sheet（可加 &doc=<编号>&mode=read&theme=dark&ui=pt-BR，ui 是界面语言）。
 * 令牌格式：<内容编号>:<权限>，权限 owner | edit | read | respond。
 * 评论：编辑器 ready 里带 comments: true 时，宿主页把评论列表发过去；comment-new 直接建一条（内容是固定文字），
 * 列表存在宿主页的 localStorage 里（按内容编号），右边可以解决、定位、删除。
 * 想试导入手边的某个文件：IMPORT_FILE=/路径/文件.docx node tools/mock-host.mjs，内容编号是 local-import（格式按扩展名：docx md txt html → 文档）。
 * AI 识别目录（POST …/outline）：没有模型，按编号的写法猜（返回里带 mock: true）。
 */
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { SAMPLES, USERS } from './samples.mjs';

const PORT = Number(process.argv[2] || 5180), EDITORS = (process.argv[3] || 'http://localhost:5174/editors').replace(/\/+$/, '');
const here = path.dirname(fileURLToPath(import.meta.url));
const docs = new Map(Object.entries(structuredClone(SAMPLES)).map(([id, d]) => [id, { id, version: 1, plain: '', updatedAt: new Date().toISOString(), collecting: d.kind === 'survey', importFile: null, ...d }]));
const assets = new Map(), responses = new Map();
/** 多维表格的工作流：docId → 名单 */
const flows = new Map();
const me = USERS[0];
let seq = 0;

const CORS = { 'access-control-allow-origin': '*', 'access-control-allow-headers': 'authorization, content-type', 'access-control-allow-methods': 'GET, POST, PUT, PATCH, DELETE, OPTIONS', 'access-control-max-age': '600' };
const json = (res, code, body) => { res.writeHead(code, { 'content-type': 'application/json; charset=utf-8', ...CORS }); res.end(JSON.stringify(body)); };
const readBody = (req) => new Promise((resolve) => { const chunks = []; req.on('data', (c) => chunks.push(c)); req.on('end', () => resolve(Buffer.concat(chunks))); });
const claims = (req, url) => { const h = req.headers.authorization, t = h?.startsWith('Bearer ') ? h.slice(7) : url.searchParams.get('token'); if (!t) return null; const [docId, perm = 'edit'] = t.split(':'); return { docId, perm }; };
const fileFor = (doc) => (doc.fileAsset ? { id: doc.fileAsset, name: assets.get(doc.fileAsset)?.name, size: assets.get(doc.fileAsset)?.buf.length, mime: assets.get(doc.fileAsset)?.mime, url: `http://localhost:${PORT}/api/v1/editor/asset/${doc.fileAsset}?token=${doc.id}:read` } : null);

// 示例文件：tools/samples/ 目录里的文件登记成资源，file 格式的示例和导入示例用
const samplesDir = path.join(here, 'samples');
if (fs.existsSync(samplesDir)) for (const name of fs.readdirSync(samplesDir)) {
  const buf = fs.readFileSync(path.join(samplesDir, name)), ext = name.split('.').pop().toLowerCase();
  const mime = { pdf: 'application/pdf', png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', txt: 'text/plain', md: 'text/markdown', docx: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document', xlsx: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet', pptx: 'application/vnd.openxmlformats-officedocument.presentationml.presentation', csv: 'text/csv', xmind: 'application/octet-stream', opml: 'text/xml' }[ext] ?? 'application/octet-stream';
  assets.set('sample-' + name, { name, mime, buf });
}
// 手边的文件：IMPORT_FILE 指到它，登记成一份刚导入、还没转换的内容
if (process.env.IMPORT_FILE) {
  const file = process.env.IMPORT_FILE, name = path.basename(file), ext = name.split('.').pop().toLowerCase(), buf = fs.readFileSync(file);
  const kind = { xlsx: 'sheet', csv: 'sheet', pptx: 'slides', base: 'base', xmind: 'mind', opml: 'mind' }[ext] ?? 'doc';
  assets.set('local-import', { name, mime: 'application/octet-stream', buf });
  docs.set('local-import', { id: 'local-import', kind, title: name, content: {}, version: 1, plain: '', updatedAt: new Date().toISOString(), collecting: false, importFile: { id: 'local-import', name, size: buf.length, mime: 'application/octet-stream', url: `http://localhost:${PORT}/api/v1/editor/asset/local-import?token=local-import:read` } });
}
/** AI 识别目录的替身：同一种编号写法同一级，没见过的写法排在上一个标题的下一级；没有编号的只认整段加粗的短行 */
const OUTLINE_KINDS = [/^第\s*[一二三四五六七八九十百\d]+\s*[章篇部]/, /^第\s*[一二三四五六七八九十百\d]+\s*节/, /^[一二三四五六七八九十百]+\s*[、.．]/, /^[（(]\s*[一二三四五六七八九十百]+\s*[）)]/, /^\d+(?:[.．]\d+){2}(?![.．]?\d)/, /^\d+[.．]\d+(?![.．]?\d)/, /^\d+\s*[、.．](?!\d)/];
function guessOutline(lines) {
  const stack = [], out = [];
  for (const l of lines) {
    const t = String(l.t ?? '').trim(), had = /(?:^|,)h([1-6])(?:,|$)/.exec(l.f ?? '');
    if (had) { stack.length = Math.min(stack.length, Number(had[1]) - 1); while (stack.length < Number(had[1])) stack.push(''); continue; }
    if (!t || t.length > 40 || /[。；;，,！!？?]$/.test(t)) continue;
    const n = OUTLINE_KINDS.findIndex((re) => re.test(t)), kind = n >= 0 ? 'n' + n : String(l.f ?? '').split(',').includes('b') && t.length <= 30 ? 'b' : '';
    if (!kind) continue;
    const at = stack.indexOf(kind), level = at >= 0 ? at + 1 : Math.min(6, stack.length + 1);
    stack.length = level - 1; stack.push(kind);
    out.push({ i: l.i, level });
  }
  return out;
}
for (const d of docs.values()) { if (d.sampleFile && assets.has('sample-' + d.sampleFile)) d.fileAsset = 'sample-' + d.sampleFile; if (d.sampleImport && assets.has('sample-' + d.sampleImport)) d.importFile = { id: 'sample-' + d.sampleImport, name: d.sampleImport, size: assets.get('sample-' + d.sampleImport).buf.length, mime: assets.get('sample-' + d.sampleImport).mime, url: `http://localhost:${PORT}/api/v1/editor/asset/sample-${d.sampleImport}?token=${d.id}:read` }; }

const hostPage = (url) => {
  const kind = url.searchParams.get('kind') || 'doc', docId = url.searchParams.get('doc') || [...docs.values()].find((d) => d.kind === kind)?.id || 'demo-doc';
  const perm = url.searchParams.get('perm') || 'owner', mode = url.searchParams.get('mode') || 'edit', theme = url.searchParams.get('theme') || 'light';
  const src = `${EDITORS}/${kind}/?doc=${encodeURIComponent(docId)}&token=${encodeURIComponent(docId + ':' + perm)}&api=${encodeURIComponent(`http://localhost:${PORT}`)}&theme=${theme}&mode=${mode}${kind === 'doc' ? '&collab=0' : ''}${url.searchParams.get('ui') ? '&ui=' + encodeURIComponent(url.searchParams.get('ui')) : ''}`;
  return `<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><title>假宿主 · ${kind}</title>
<style>body{margin:0;font:13px/1.5 system-ui,sans-serif;display:grid;grid-template-rows:auto 1fr;height:100vh;background:${theme === 'dark' ? '#0f1218;color:#eef1f6' : '#f5f7fb;color:#1a2233'}}
header{display:flex;gap:8px;align-items:center;padding:8px 12px;border-bottom:1px solid #d5dbe6;flex-wrap:wrap}header b{font-size:15px}
main{display:grid;grid-template-columns:1fr 300px;min-height:0}iframe{border:0;width:100%;height:100%;background:#fff}
aside{border-left:1px solid #d5dbe6;overflow:auto;font-family:ui-monospace,monospace;font-size:12px;padding:8px}aside div{border-bottom:1px solid #e8ecf3;padding:3px 0;word-break:break-all}
#cmts{font-family:system-ui,sans-serif;margin-bottom:8px}#cmts p{margin:0 0 4px;font-weight:600}#cmts .c{display:flex;gap:4px;align-items:center;flex-wrap:wrap}#cmts .c.on{background:#fff3d4}#cmts .c.orphan q{text-decoration:line-through;color:#b02a2a}#cmts .c.done q{color:#6f7b8f}#cmts q{flex:1 1 100%}
button,select,input{font:inherit}</style></head><body>
<header><b id="title">${kind}</b><span id="status" style="color:#6f7b8f">…</span><span style="flex:1"></span>
<button data-cmd="theme">切换主题</button><button data-cmd="readonly">只读开关</button><button data-cmd="insert">插入一段</button><button data-cmd="flush">立即保存</button>
<select id="exp"><option value="">导出为…</option></select><input id="cmd" placeholder="command 名称[:参数]" style="width:180px"><button data-cmd="command">发命令</button>
<a href="/host.html?kind=${kind}&doc=${docId}&perm=read&mode=read" style="margin-left:8px">只读打开</a></header>
<main><iframe id="f" src="${src}" allow="clipboard-read; clipboard-write; fullscreen"></iframe><aside><section id="cmts"></section><div id="log"></div></aside></main>
<script>
const f = document.getElementById('f'), log = document.getElementById('log'), status = document.getElementById('status'); let theme = '${theme}', ro = ${mode === 'read'};
const send = (m) => f.contentWindow.postMessage({ source: 'cai-host', ...m }, '*');
const EXPORTS = ${JSON.stringify({ doc: [['docx', 'Word'], ['md', 'Markdown'], ['pdf', 'PDF']], sheet: [['xlsx', 'Excel'], ['csv', 'CSV']], slides: [['pptx', 'PowerPoint'], ['pdf', 'PDF']], base: [['xlsx', 'Excel']], survey: [['xlsx', 'Excel（答卷）']], mind: [['png', '图片'], ['xmind', 'XMind'], ['md', 'Markdown 大纲']], board: [['png', '图片'], ['svg', 'SVG']], flow: [['png', '图片'], ['svg', 'SVG']], file: [['download', '下载原文件']] })};
for (const [v, l] of EXPORTS['${kind}'] || []) { const o = document.createElement('option'); o.value = v; o.textContent = l; document.getElementById('exp').appendChild(o); }
document.getElementById('exp').onchange = (e) => { if (e.target.value) { send({ type: 'export', format: e.target.value }); e.target.value = ''; } };
document.querySelectorAll('[data-cmd]').forEach((b) => b.onclick = () => { const c = b.dataset.cmd; if (c === 'theme') { theme = theme === 'dark' ? 'light' : 'dark'; send({ type: 'theme', theme }); } else if (c === 'readonly') { ro = !ro; send({ type: 'readonly', value: ro }); } else if (c === 'insert') send({ type: 'insert', text: '这是宿主插入的一段文字（' + new Date().toLocaleTimeString() + '）。' }); else if (c === 'flush') send({ type: 'flush' }); else if (c === 'command') { const [name, ...rest] = document.getElementById('cmd').value.split(':'); send({ type: 'command', name, args: rest.join(':') || undefined }); } });
// 评论：存在 localStorage 里，按内容编号分开
const CK = 'mock-comments:${docId}';
let threads = []; try { threads = JSON.parse(localStorage.getItem(CK) || '[]'); } catch {}
let orphans = [], activeCid = '';
const saveThreads = () => { try { localStorage.setItem(CK, JSON.stringify(threads)); } catch {} };
const sendComments = () => send({ type: 'comments', items: threads.map((t) => ({ cid: t.cid, anchor: t.anchor, resolved: t.resolved })) });
const renderComments = () => {
  const box = document.getElementById('cmts'); box.innerHTML = '<p>评论（' + threads.length + '）</p>';
  for (const t of threads) {
    const row = document.createElement('div'); row.className = 'c' + (t.cid === activeCid ? ' on' : '') + (orphans.includes(t.cid) ? ' orphan' : '') + (t.resolved ? ' done' : '');
    const q = document.createElement('q'); q.textContent = t.quote || '（空）'; row.appendChild(q);
    const btn = (label, fn) => { const b = document.createElement('button'); b.textContent = label; b.onclick = fn; row.appendChild(b); };
    btn('定位', () => { activeCid = t.cid; send({ type: 'comment-focus', cid: t.cid }); renderComments(); });
    btn(t.resolved ? '重开' : '解决', () => { t.resolved = !t.resolved; saveThreads(); sendComments(); renderComments(); });
    btn('删除', () => { threads = threads.filter((x) => x !== t); saveThreads(); sendComments(); renderComments(); });
    box.appendChild(row);
  }
};
renderComments();
window.__comments = () => ({ threads, orphans, activeCid });
window.addEventListener('message', (e) => { const m = e.data; if (!m || m.source !== 'cai-editor') return;
  if (m.type === 'ready' && m.comments) sendComments();
  if (m.type === 'comment-new') { send({ type: 'comment-pending', anchor: m.anchor }); const t = { cid: 'c' + Date.now().toString(36) + Math.random().toString(36).slice(2, 5), anchor: m.anchor, quote: m.quote, resolved: false }; threads.push(t); saveThreads(); activeCid = t.cid; sendComments(); send({ type: 'comment-pending', anchor: null }); send({ type: 'comment-focus', cid: t.cid }); renderComments(); }
  if (m.type === 'comment-open') { activeCid = m.cid; send({ type: 'comment-focus', cid: m.cid }); renderComments(); }
  if (m.type === 'comment-orphans') { orphans = m.cids; renderComments(); }
  if (m.type === 'comment-moved') { const t = threads.find((x) => x.cid === m.cid); if (t) { t.anchor = m.anchor; saveThreads(); } } const d = document.createElement('div'); d.textContent = new Date().toLocaleTimeString() + ' ' + JSON.stringify(m); log.prepend(d); window.__msgs = (window.__msgs || []).concat([m]);
  if (m.type === 'title') document.getElementById('title').textContent = m.title; if (m.type === 'ready') document.getElementById('title').textContent = m.title;
  if (m.type === 'saving') status.textContent = '保存中…'; if (m.type === 'saved') status.textContent = '已保存 v' + m.version; if (m.type === 'dirty' && m.dirty) status.textContent = '有改动'; if (m.type === 'error') status.textContent = '出错：' + m.message; });
</script></body></html>`;
};

http.createServer(async (req, res) => {
  const url = new URL(req.url, `http://localhost:${PORT}`);
  try {
    if (req.method === 'OPTIONS') { res.writeHead(204, CORS); res.end(); return; }
    if (url.pathname === '/' || url.pathname === '/host.html') { res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' }); res.end(hostPage(url)); return; }
    if (url.pathname === '/docs') { json(res, 200, [...docs.values()].map((d) => ({ id: d.id, kind: d.kind, title: d.title, version: d.version }))); return; }
    if (!url.pathname.startsWith('/api/v1/editor/')) { json(res, 404, { error: 'not found' }); return; }
    const c = claims(req, url);
    if (!c) { json(res, 401, { error: '缺少令牌' }); return; }
    const p = url.pathname.slice('/api/v1/editor'.length);
    if (p.startsWith('/asset/')) {
      const a = assets.get(decodeURIComponent(p.slice(7)));
      if (!a) { json(res, 404, { error: '没有这个文件' }); return; }
      res.writeHead(200, { 'content-type': a.mime, 'content-length': a.buf.length, 'content-disposition': `${url.searchParams.get('download') ? 'attachment' : 'inline'}; filename*=UTF-8''${encodeURIComponent(a.name)}`, ...CORS }); res.end(a.buf); return;
    }
    const doc = docs.get(c.docId);
    if (!doc) { json(res, 404, { error: '没有这份内容' }); return; }
    const readonly = c.perm === 'read' || c.perm === 'respond';
    if (p === '/doc' && req.method === 'GET') { json(res, 200, { id: doc.id, kind: doc.kind, title: doc.title, content: doc.content, version: doc.version, perm: c.perm, readonly, user: me, level: '内部', lang: '中文', updatedAt: doc.updatedAt, file: fileFor(doc), importFile: doc.importFile, collecting: doc.collecting, responded: (responses.get(doc.id) || []).filter((r) => r.userId === me.id).length }); return; }
    if (p === '/doc' && req.method === 'PUT') {
      if (readonly) { json(res, 403, { error: '只读' }); return; }
      const b = JSON.parse((await readBody(req)).toString('utf8') || '{}');
      if (b.version !== doc.version) { json(res, 409, { error: 'version', version: doc.version, content: doc.content, title: doc.title }); return; }
      doc.content = b.content; doc.plain = String(b.plain ?? '').slice(0, 2000); if (b.title) doc.title = b.title; doc.version += 1; doc.updatedAt = new Date().toISOString();
      console.log(`[保存] ${doc.id} v${doc.version} plain=${doc.plain.slice(0, 60).replace(/\n/g, ' ')}`);
      json(res, 200, { version: doc.version, updatedAt: doc.updatedAt }); return;
    }
    if (p === '/doc' && req.method === 'PATCH') { const b = JSON.parse((await readBody(req)).toString('utf8') || '{}'); doc.title = String(b.title || doc.title).slice(0, 120); json(res, 200, { title: doc.title }); return; }
    if (p === '/doc/imported') { doc.importFile = null; json(res, 200, { ok: true }); return; }
    if (p === '/presence') { json(res, 200, { present: [{ id: USERS[1].id, name: USERS[1].name, editing: true }] }); return; }
    if (p === '/directory') { json(res, 200, { users: USERS }); return; }
    // 群名单：自己在的三个，外加一个这份内容里可能填着、自己不在的（只给名字）
    if (p === '/groups') { json(res, 200, { groups: [{ id: 'g_sales', name: '销售部', members: 12, mine: true }, { id: 'g_ops', name: '货柜跟踪群', members: 7, mine: true }, { id: 'g_all', name: '全员群', members: 86, mine: true }, { id: 'g_fin', name: '财务群', members: 5, mine: false }] }); return; }
    // 按钮「发消息」：不真发，记在日志里
    if (p === '/notify' && req.method === 'POST') { const b = JSON.parse((await readBody(req)).toString('utf8') || '{}'); console.log(`[发消息] ${doc.id} 成员=${(b.users || []).join(',')} 群=${(b.groups || []).join(',')} 内容=${String(b.text).slice(0, 80)}`); json(res, 200, { users: (b.users || []).length, groups: (b.groups || []).filter((g) => g !== 'g_fin').length, skipped: (b.groups || []).filter((g) => g === 'g_fin').length }); return; }
    // 多维表格的工作流：名单、增删改是真的；「跑」只记一条假日志（真的在平台的服务器上跑）
    if (p === '/flows' || p.startsWith('/flows/')) {
      const list = flows.get(doc.id) || [], [, , id, sub] = p.split('/'), w = list.find((x) => x.id === id), row = (x) => ({ id: x.id, name: x.name, enabled: x.enabled, def: x.def, by: x.by, updatedAt: x.updatedAt, last: x.runs[0] ? { at: x.runs[0].at, status: x.runs[0].status } : null });
      flows.set(doc.id, list);
      if (req.method !== 'GET' && readonly) { json(res, 403, { error: '只读' }); return; }
      const b = req.method === 'POST' || req.method === 'PUT' ? JSON.parse((await readBody(req)).toString('utf8') || '{}') : {};
      if (!id && req.method === 'GET') { json(res, 200, { flows: list.map(row) }); return; }
      if (!id && req.method === 'POST') { const n = { id: 'w' + (++seq), name: b.name || '未命名工作流', enabled: !!b.enabled, def: b.def, by: me.name, updatedAt: new Date().toISOString(), runs: [] }; list.push(n); json(res, 200, row(n)); return; }
      if (!w) { json(res, 404, { error: '没有这条工作流' }); return; }
      if (!sub && req.method === 'PUT') { for (const k of ['name', 'enabled', 'def']) if (b[k] !== undefined) w[k] = b[k]; w.updatedAt = new Date().toISOString(); json(res, 200, row(w)); return; }
      if (!sub && req.method === 'DELETE') { list.splice(list.indexOf(w), 1); json(res, 200, { ok: true }); return; }
      if (sub === 'runs') { json(res, 200, { runs: w.runs }); return; }
      if (sub === 'run') {
        const all = []; const walk = (l) => l.forEach((x) => { all.push(x); walk([...(x.yes || []), ...(x.no || []), ...(x.body || [])]); }); walk(w.def?.steps || []);
        const r = { id: 'run' + (++seq), at: new Date().toISOString(), status: 'ok', ms: 120, on: b.button ? 'button' : 'test', title: b.rid || '', error: '', steps: all.map((x) => ({ id: x.id, ok: true, note: '假宿主：没有真跑' })) };
        w.runs.unshift(r); console.log(`[工作流] ${doc.id} ${w.name} rid=${b.rid || ''} 步骤 ${all.length}`); json(res, 200, { status: 'ok', error: '' }); return;
      }
    }
    if (p === '/outline' && req.method === 'POST') {
      if (readonly) { json(res, 403, { error: '只读' }); return; }
      const b = JSON.parse((await readBody(req)).toString('utf8') || '{}'), items = guessOutline(Array.isArray(b.lines) ? b.lines : []);
      console.log(`[识别目录] ${doc.id} 交来 ${(b.lines || []).length} 行、前面的标题 ${(b.before || []).length} 个 → 认出 ${items.length} 个`);
      json(res, 200, { items, mock: true }); return;
    }
    // 在线文档：选（?q=）从示例里挑；附加着的（?ids=）按编号给现状——画板当作打不开，流程图当作外面的人打不开、还有 3 个同事打不开
    if (p === '/docs' && req.method === 'GET') {
      const ids = url.searchParams.get('ids'), q = (url.searchParams.get('q') || '').toLowerCase(), all = [...docs.values()].filter((d) => d.id !== doc.id);
      if (ids === null) { json(res, 200, { docs: all.filter((d) => !q || d.title.toLowerCase().includes(q)).slice(0, 20).map((d) => ({ id: d.id, kind: d.kind, title: d.title, open: true, where: '我的空间' })) }); return; }
      json(res, 200, { docs: ids.split(',').flatMap((id) => { const d = docs.get(id); if (!d) return []; const open = d.kind !== 'board'; return [{ id, kind: d.kind, title: open ? d.title : '', open, ...(readonly ? {} : { shut: { people: d.kind === 'flow' ? 3 : 0, outside: d.kind === 'flow' } }) }]; }) }); return;
    }
    if (p === '/asset' && req.method === 'POST') {
      const body = await readBody(req);
      const fd = await new Response(body, { headers: { 'content-type': req.headers['content-type'] } }).formData();
      const f = fd.get('file');
      if (!f || typeof f === 'string') { json(res, 400, { error: '缺少文件' }); return; }
      const id = 'a' + (++seq), buf = Buffer.from(await f.arrayBuffer());
      assets.set(id, { name: f.name, mime: f.type || 'application/octet-stream', buf });
      json(res, 200, { id, name: f.name, size: buf.length, mime: f.type, url: `http://localhost:${PORT}/api/v1/editor/asset/${id}?token=${doc.id}:read` }); return;
    }
    if (p === '/responses' && req.method === 'GET') { json(res, 200, { responses: responses.get(doc.id) || [] }); return; }
    if (p === '/responses' && req.method === 'POST') { const b = JSON.parse((await readBody(req)).toString('utf8') || '{}'); const list = responses.get(doc.id) || []; list.push({ id: 'r' + (++seq), userId: me.id, userName: me.name, at: new Date().toISOString(), answers: b.answers || {} }); responses.set(doc.id, list); json(res, 200, { id: list[list.length - 1].id, count: list.length }); return; }
    if (p === '/collecting') { const b = JSON.parse((await readBody(req)).toString('utf8') || '{}'); doc.collecting = !!b.collecting; json(res, 200, { collecting: doc.collecting }); return; }
    json(res, 404, { error: '没有这个接口' });
  } catch (e) { console.error(e); json(res, 500, { error: e.message }); }
}).listen(PORT, () => console.log(`假宿主：http://localhost:${PORT}/host.html?kind=doc  （编辑器 ${EDITORS}）\n内容：${[...docs.keys()].join(', ')}`));
