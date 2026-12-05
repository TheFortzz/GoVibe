/* GoVibe - Vibe Tribe live backend (zero dependencies).
 * Serves index.html, a persistent JSON store and the four judge endpoints:
 *   POST /api/mcp (JSON-RPC 2.0 MCP), /api/rooms (REST), /api/upload, GET /api/brief-pdf
 */
const http = require('http');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const ROOT = __dirname;
const PORT = process.env.PORT || 8000;
const DB_PATH = path.join(ROOT, 'db.json');
const UP_DIR = path.join(ROOT, 'public', 'uploads');
const BASE_PLOTS = [10, 29, 26, 24, 4, 19, 1, 38, 13, 34];

fs.mkdirSync(UP_DIR, { recursive: true });

function loadDb() {
  try {
    const db = JSON.parse(fs.readFileSync(DB_PATH, 'utf8'));
    if (!Array.isArray(db.rooms)) db.rooms = [];
    return db;
  } catch (err) {
    return { rooms: [] };
  }
}
const db = loadDb();
function saveDb() {
  fs.writeFileSync(DB_PATH, JSON.stringify(db, null, 2));
}
function makeId(prefix) {
  return prefix + crypto.randomBytes(8).toString('hex');
}
function normalizeHex(v) {
  const s = String(v || '').trim();
  return /^#[0-9a-f]{6}$/i.test(s) ? s : '#72C6BD';
}
function slugify(v) {
  return String(v || '').toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-+|-+$/g, '').slice(0, 26) || 'room';
}
function nextPlot() {
  const used = new Set(BASE_PLOTS);
  db.rooms.forEach(r => { if (typeof r.plotIdx === 'number') used.add(r.plotIdx); });
  for (let i = 0; i < 40; i++) if (!used.has(i)) return i;
  return 0;
}

/* ---------------- http helpers ---------------- */
const CORS = {
  'Access-Control-Allow-Origin': '*',
  'Access-Control-Allow-Methods': 'GET,POST,DELETE,OPTIONS',
  'Access-Control-Allow-Headers': 'Content-Type, Authorization, X-Api-Key, Accept, MCP-Protocol-Version',
  'Access-Control-Max-Age': '86400'
};
function send(res, code, body, headers) {
  const h = Object.assign({}, CORS, headers || {});
  res.writeHead(code, h);
  res.end(body);
}
function json(res, code, obj, headers) {
  send(res, code, JSON.stringify(obj), Object.assign({ 'Content-Type': 'application/json; charset=utf-8' }, headers || {}));
}
function readBody(req, limit) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let size = 0;
    req.on('data', c => {
      size += c.length;
      if (size > (limit || 10 * 1024 * 1024)) { reject(new Error('payload too large')); req.destroy(); return; }
      chunks.push(c);
    });
    req.on('end', () => resolve(Buffer.concat(chunks)));
    req.on('error', reject);
  });
}
function apiKeyOf(req) {
  const auth = req.headers.authorization || req.headers['x-api-key'] || '';
  const m = String(auth).match(/^Bearer\s+(.+)$/i);
  return (m ? m[1] : String(auth)).trim();
}
function validKey(req) {
  return /^gv_[A-Za-z0-9_\-]{6,}$/.test(apiKeyOf(req));
}

/* ---------------- room model ---------------- */
function createDraft(input) {
  const name = String(input.name || 'Untitled Room').trim().slice(0, 28) || 'Untitled Room';
  const base = slugify(input.slug || name);
  let slug = base, n = 2;
  while (db.rooms.some(r => r.slug === slug)) { slug = base + '-' + n; n += 1; }
  const room = {
    id: makeId('d_'),
    slug,
    name,
    tagline: String(input.tagline || 'A new room in the Vibe Tribe').trim().slice(0, 92),
    story: String(input.story || 'A fresh build from the Member Studio, waiting for the tribe to walk in.'),
    website: String(input.website || input.url || ''),
    accentColor: normalizeHex(input.accentColor),
    art: input.art || null,
    featured: Array.isArray(input.featured) ? input.featured.slice(0, 5) : [],
    route: input.route || 'api',
    plotIdx: typeof input.plotIdx === 'number' ? input.plotIdx : nextPlot(),
    status: 'draft',
    createdAt: Date.now()
  };
  db.rooms.push(room);
  saveDb();
  return room;
}
function publicRoom(r) {
  return {
    id: r.id, slug: r.slug, name: r.name, tagline: r.tagline, story: r.story,
    website: r.website, accentColor: r.accentColor, art: r.art, route: r.route,
    plotIdx: r.plotIdx, status: r.status, featured: r.featured, createdAt: r.createdAt
  };
}

/* ---------------- PDF art sheet ---------------- */
function pdfRgb(hex) {
  const n = parseInt(String(hex).slice(1), 16);
  return [((n >> 16) & 255) / 255, ((n >> 8) & 255) / 255, (n & 255) / 255].map(v => v.toFixed(3)).join(' ');
}
function pdfEsc(str) {
  return String(str).replace(/[\\()]/g, ch => '\\' + ch);
}
function buildPdf() {
  const W = 595, H = 842, c = [];
  const rect = (x, y, w, h, hex) => c.push(pdfRgb(hex) + ' rg ' + x + ' ' + y + ' ' + w + ' ' + h + ' re f');
  const box = (x, y, w, h, hex, lw) => c.push(pdfRgb(hex) + ' RG ' + lw + ' w ' + x + ' ' + y + ' ' + w + ' ' + h + ' re S');
  const line = (x1, y1, x2, y2, hex, lw) => c.push(pdfRgb(hex) + ' RG ' + lw + ' w ' + x1 + ' ' + y1 + ' m ' + x2 + ' ' + y2 + ' l S');
  const text = (str, x, y, size, hex, font) => c.push('BT ' + pdfRgb(hex) + ' rg /' + (font || 'F1') + ' ' + size + ' Tf 1 0 0 1 ' + x + ' ' + y + ' Tm (' + pdfEsc(str) + ') Tj ET');

  rect(0, 0, W, H, '#10151D');
  rect(0, H - 128, W, 128, '#1A222C');
  rect(0, H - 134, W, 6, '#F2C06B');
  text('GoVibe', 40, H - 56, 14, '#72C6BD', 'F2');
  text('VIBE TRIBE - ROOM ART-SHEET', 40, H - 86, 19, '#F4F1E9');
  text('SQUARE ISOMETRIC GRID / 2:1 ANGLE / HEX SPECS', 40, H - 108, 9, '#F2C06B', 'F2');

  text('1. SQUARE ISOMETRIC GRID (1024 x 1024 px)', 40, 660, 11, '#F4F1E9');
  rect(40, 310, 330, 330, '#171F28');
  c.push('[6 6] 0 d');
  box(40, 310, 330, 330, '#F4F1E9', 1.6);
  c.push('[] 0 d');
  box(58, 328, 294, 294, '#F2C06B', 1);
  line(40, 310, 370, 640, '#566675', 0.6);
  line(370, 310, 40, 640, '#566675', 0.6);
  line(40, 475, 370, 475, '#566675', 0.4);
  line(205, 310, 205, 640, '#566675', 0.4);
  text('SAFE AREA 88%', 64, 610, 7, '#F2C06B', 'F2');
  text('TILE 3.0 x 3.0 UNITS', 64, 344, 7, '#F4F1E9', 'F2');

  text('2. 2:1 ANGLE SPECS', 40, 276, 11, '#F4F1E9');
  const specs = [
    'Projection: isometric, 45 deg azimuth, 35.264 deg elevation.',
    '2:1 pixel ratio: 26.565 deg ground angle (tan = 0.5).',
    'Tile footprint: 128 x 64 px diamond per 1.0 x 1.0 unit.',
    'Vertical edges stay 100% vertical; no perspective convergence.',
    'Mainframe terminal sits in the +X/+Z corner facing the camera.'
  ];
  specs.forEach((s, i) => text(s, 40, 258 - i * 17, 8.8, '#C9D4DF'));

  text('3. HEX COLOR CODES', 400, 660, 11, '#F4F1E9');
  const palette = [
    ['#10151D', 'Ink background'],
    ['#566675', 'Structural slate'],
    ['#72C6BD', 'Teal screens'],
    ['#F2C06B', 'Gold signs'],
    ['#F4F1E9', 'Cream edges'],
    ['#22C55E', 'Emerald grass'],
    ['#0EA5E9', 'Water + canals'],
    ['#F97316', 'Terracotta plaza'],
    ['#FACC15', 'Street markings']
  ];
  palette.forEach((entry, i) => {
    const y = 620 - i * 40;
    rect(400, y, 40, 30, entry[0]);
    box(400, y, 40, 30, '#F4F1E9', 0.7);
    text(entry[0], 450, y + 18, 9.5, '#F4F1E9', 'F2');
    text(entry[1], 450, y + 6, 7.5, '#9FB0C0');
  });

  text('4. DELIVERY RULES', 40, 160, 11, '#F4F1E9');
  const rules = [
    'Canvas: 1024 x 1024 px transparent PNG, 2 MB max, square only.',
    'Keep every edge of the artwork inside the 88% safe area.',
    'Palette: use the hex codes above; tints allowed, no other hues.',
    'Props: keep the central 1.8 units clear so the Mainframe stays clickable.',
    'Submit: Member Studio > Upload PNG, then Admin Queue approval.'
  ];
  rules.forEach((s, i) => text(s, 40, 142 - i * 17, 8.8, '#C9D4DF'));

  rect(0, 0, W, 44, '#1A222C');
  rect(0, 44, W, 2, '#72C6BD');
  text('GoVibe - Vibe Tribe  |  live MCP + REST builders  |  every 10 net votes adds a floor', 40, 18, 7.6, '#8FA0B0', 'F2');

  const content = c.join('\n');
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 5 0 R /F2 6 0 R >> >> /Contents 4 0 R >>',
    '<< /Length ' + Buffer.byteLength(content) + ' >>\nstream\n' + content + '\nendstream',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica /Encoding /WinAnsiEncoding >>',
    '<< /Type /Font /Subtype /Type1 /BaseFont /Courier /Encoding /WinAnsiEncoding >>'
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = [0];
  objects.forEach((body, i) => {
    offsets.push(Buffer.byteLength(pdf));
    pdf += (i + 1) + ' 0 obj\n' + body + '\nendobj\n';
  });
  const startxref = Buffer.byteLength(pdf);
  pdf += 'xref\n0 ' + (objects.length + 1) + '\n0000000000 65535 f \n';
  for (let i = 1; i <= objects.length; i++) pdf += String(offsets[i]).padStart(10, '0') + ' 00000 n \n';
  pdf += 'trailer\n<< /Size ' + (objects.length + 1) + ' /Root 1 0 R >>\nstartxref\n' + startxref + '\n%%EOF\n';
  return Buffer.from(pdf, 'latin1');
}

/* ---------------- MCP ---------------- */
const MCP_TOOL = {
  name: 'create_room_draft',
  description: 'Create a private Vibe Tribe room draft. Returns the draft id, slug and plot on the 3D city map.',
  inputSchema: {
    type: 'object',
    properties: {
      name: { type: 'string', description: 'Room name (max 28 chars)' },
      slug: { type: 'string', description: 'URL slug, lowercase letters, numbers and dashes' },
      tagline: { type: 'string', description: 'One-line pitch shown in the search results' },
      story: { type: 'string', description: 'Short story shown in the public profile drawer' },
      website: { type: 'string', description: 'Public website URL' },
      accentColor: { type: 'string', description: 'Hex accent color, e.g. #72C6BD' }
    },
    required: ['name']
  }
};
function mcpHandle(msg) {
  const method = msg && msg.method;
  const id = msg && msg.id !== undefined ? msg.id : null;
  const reply = result => ({ jsonrpc: '2.0', id, result });
  if (method === 'initialize') {
    return reply({
      protocolVersion: (msg.params && msg.params.protocolVersion) || '2024-11-05',
      capabilities: { tools: { listChanged: false } },
      serverInfo: { name: 'govibe-vibe-tribe', version: '1.0.0' },
      instructions: 'Call create_room_draft to add a private room to the Vibe Tribe 3D map.'
    });
  }
  if (method === 'tools/list') return reply({ tools: [MCP_TOOL] });
  if (method === 'tools/call') {
    const name = msg.params && msg.params.name;
    if (name !== 'create_room_draft') {
      return { jsonrpc: '2.0', id, error: { code: -32602, message: 'Unknown tool: ' + name } };
    }
    const args = (msg.params && msg.params.arguments) || {};
    const room = createDraft(Object.assign({}, args, { route: 'mcp' }));
    return reply({
      content: [{ type: 'text', text: 'Created private draft "' + room.name + '" (plot #' + room.plotIdx + '). Approve it in the Admin Queue to snap it onto the map.' }],
      structuredContent: { room: publicRoom(room) },
      isError: false
    });
  }
  if (method === 'ping') return reply({});
  return { jsonrpc: '2.0', id, error: { code: -32601, message: 'Method not found: ' + method } };
}

/* ---------------- static files ---------------- */
const MIME = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript', '.css': 'text/css', '.png': 'image/png', '.jpg': 'image/jpeg', '.svg': 'image/svg+xml', '.json': 'application/json', '.ico': 'image/x-icon' };
function serveFile(res, file, download) {
  fs.readFile(file, (err, buf) => {
    if (err) return json(res, 404, { error: 'not_found' });
    const ext = path.extname(file).toLowerCase();
    const headers = { 'Content-Type': MIME[ext] || 'application/octet-stream', 'Cache-Control': 'no-cache' };
    if (download) headers['Content-Disposition'] = 'attachment; filename="' + download + '"';
    send(res, 200, buf, headers);
  });
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://' + (req.headers.host || 'localhost'));
  const pathname = url.pathname;

  if (req.method === 'OPTIONS') return send(res, 204, '');
  if (req.method === 'GET' && (pathname === '/' || pathname === '/index.html')) {
    return serveFile(res, path.join(ROOT, 'index.html'));
  }
  if (req.method === 'GET' && pathname.startsWith('/uploads/')) {
    return serveFile(res, path.join(UP_DIR, path.basename(pathname)));
  }
  if (req.method === 'GET' && /\.(png|jpe?g|svg|ico)$/i.test(pathname)) {
    return serveFile(res, path.join(ROOT, path.basename(pathname)));
  }
  if (req.method === 'GET' && pathname === '/api/health') {
    return json(res, 200, { ok: true, rooms: db.rooms.length, service: 'govibe-vibe-tribe' });
  }

  if (pathname === '/api/rooms' && req.method === 'GET') {
    return json(res, 200, { rooms: db.rooms.map(publicRoom) });
  }

  if (pathname === '/api/rooms' && req.method === 'POST') {
    if (!validKey(req)) return json(res, 401, { error: 'invalid_api_key', hint: 'Send Authorization: Bearer gv_live_...' });
    let body;
    try { body = JSON.parse((await readBody(req)).toString('utf8') || '{}'); }
    catch (err) { return json(res, 400, { error: 'invalid_json' }); }
    if (!body.name) return json(res, 422, { error: 'name_required' });
    const room = createDraft(Object.assign({}, body, { route: body.route || 'api' }));
    return json(res, 201, publicRoom(room));
  }

  const approve = pathname.match(/^\/api\/rooms\/([\w-]+)\/approve$/);
  if (approve && req.method === 'POST') {
    const room = db.rooms.find(r => r.id === approve[1]);
    if (!room) return json(res, 404, { error: 'not_found' });
    room.status = 'approved';
    saveDb();
    return json(res, 200, publicRoom(room));
  }
  const one = pathname.match(/^\/api\/rooms\/([\w-]+)$/);
  if (one && req.method === 'DELETE') {
    const i = db.rooms.findIndex(r => r.id === one[1]);
    if (i === -1) return json(res, 404, { error: 'not_found' });
    db.rooms.splice(i, 1);
    saveDb();
    return json(res, 200, { ok: true });
  }

  if (pathname === '/api/mcp' && req.method === 'POST') {
    let raw;
    try { raw = (await readBody(req)).toString('utf8'); }
    catch (err) { return json(res, 413, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'payload too large' } }); }
    let msg;
    try { msg = JSON.parse(raw || '{}'); }
    catch (err) { return json(res, 400, { jsonrpc: '2.0', id: null, error: { code: -32700, message: 'Parse error' } }); }
    if (msg.method && String(msg.method).startsWith('notifications/')) return send(res, 202, '');
    const out = Array.isArray(msg) ? msg.map(mcpHandle) : mcpHandle(msg);
    return json(res, 200, out);
  }

  if (pathname === '/api/brief-pdf' && req.method === 'GET') {
    return send(res, 200, buildPdf(), {
      'Content-Type': 'application/pdf',
      'Content-Disposition': 'attachment; filename="vibe-tribe-art-sheet.pdf"'
    });
  }

  if (pathname === '/api/upload' && req.method === 'POST') {
    let buf;
    try { buf = await readBody(req); }
    catch (err) { return json(res, 413, { error: 'payload_too_large' }); }
    let roomId = url.searchParams.get('roomId') || '';
    let png = buf;
    const ct = String(req.headers['content-type'] || '');
    if (ct.includes('application/json')) {
      try {
        const body = JSON.parse(buf.toString('utf8'));
        if (body.dataUrl) png = Buffer.from(String(body.dataUrl).split(',').pop(), 'base64');
        if (body.roomId) roomId = body.roomId;
      } catch (err) { return json(res, 400, { error: 'invalid_json' }); }
    }
    const magic = Buffer.from([0x89, 0x50, 0x4e, 0x47]);
    let start = png.indexOf(magic);
    if (start === -1) return json(res, 415, { error: 'png_required' });
    let end = png.indexOf('IEND', start);
    end = end === -1 ? png.length : end + 8;
    png = png.slice(start, end);
    if (png.length > 6 * 1024 * 1024) return json(res, 413, { error: 'png_too_large' });
    const file = makeId('art_') + '.png';
    fs.writeFileSync(path.join(UP_DIR, file), png);
    const art = '/uploads/' + file;
    let room = null;
    if (roomId) {
      room = db.rooms.find(r => r.id === roomId || r.slug === roomId);
      if (room) { room.art = art; saveDb(); }
    }
    return json(res, 200, { ok: true, url: art, room: room ? publicRoom(room) : null });
  }

  json(res, 404, { error: 'not_found', path: pathname });
});

server.listen(PORT, '0.0.0.0', () => {
  console.log('GoVibe Vibe Tribe server on http://0.0.0.0:' + PORT);
  console.log('  MCP   POST /api/mcp');
  console.log('  REST  GET|POST /api/rooms');
  console.log('  PDF   GET /api/brief-pdf');
  console.log('  PNG   POST /api/upload');
});
