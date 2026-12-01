// 统一二维码页脱敏预览（docs/lab-qr-codes.md）：不连接数据库，用示例数据模拟接口，看手机上的界面与交互。
// 用法：node scripts/serve-qr-ui.mjs，然后打开下列地址（手机尺寸查看）：
//   /q/BKAAAA2 空白码绑定    /q/CEPENDA 细胞待补录    /q/CEDONEA 细胞在库（取出、取用记录）
//   /q/SMPAA22 自己的样品    /q/SMPBB22 别人的样品    /q/BXAAAA2 盒子（带「放进这个盒子？」提示）
//   /login 登录页（电脑显示扫码登录）    /l/demo 手机确认电脑登录
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const stage = await mkdtemp(join(tmpdir(), 'qr-preview-'));
const port = Number(process.env.QR_PREVIEW_PORT || 4319);
await build({
  stdin: {
    contents: `import React from 'react';import {createRoot} from 'react-dom/client';
      import Qr from './src/app/q/[code]/QrClient.tsx';import Login from './src/app/login/page.tsx';import Confirm from './src/app/l/[code]/ConfirmLogin.tsx';
      import './src/app/globals.css';
      const p = location.pathname.split('/');
      const el = p[1] === 'q' ? <Qr code={p[2]}/> : p[1] === 'l' ? <Confirm code={p[2]}/> : <Login/>;
      createRoot(document.getElementById('root')).render(el);`,
    loader: 'tsx', resolveDir: web,
  },
  bundle: true, platform: 'browser', outfile: join(stage, 'app.js'), tsconfig: join(web, 'tsconfig.json'),
  define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'warning',
});

const json = (res, value, status = 200) => { res.statusCode = status; res.setHeader('content-type', 'application/json; charset=utf-8'); res.end(JSON.stringify(value)); };
const body = async (req) => { const c = []; for await (const x of req) c.push(x); try { return JSON.parse(Buffer.concat(c).toString('utf8') || '{}'); } catch { return {}; } };

const cellPending = { id: 1, cell_name: '示例细胞 A', passage: '5', source: '', density: '', viability: null, freezing_medium: '', tube_count: 6, depositor: '示例成员', frozen_on: '2026-12-01', rack_no: null, layer_no: null, remarks: '', entry_status: 'pending' };
const cellDone = { ...cellPending, id: 2, cell_name: '示例细胞 B', density: '2×10⁶/mL', viability: '95.00', freezing_medium: '示例冻存液', rack_no: 2, layer_no: 3, tube_count: 3, entry_status: 'complete' };
const takes = [{ actor: '示例成员乙', count: 1, created_at: '2026-11-28T08:00:00Z' }];
let pendingPlace = { name: '示例样品 A' };
const codes = {
  BKAAAA2: () => ({ status: 'blank', kind: null, preset_name: '' }),
  CEPENDA: () => ({ status: 'bound', kind: 'cell_batch', cell: cellPending, takes: [], can_void: true }),
  CEDONEA: () => ({ status: 'bound', kind: 'cell_batch', cell: cellDone, takes, can_void: true }),
  SMPAA22: () => ({ status: 'bound', kind: 'freezer_sample', mine: true, can_void: true, sample: { id: 1, name: '示例样品 A', project_no: 'P2025-01', sample_type: '细胞', remarks: '', stored_on: '2026-11-20', status: 'stored', owner_name: '示例成员', location: '-80 1号（-80℃） · 第2层 · 盒子「示例盒 A」', box_name: '示例盒 A' } }),
  SMPBB22: () => ({ status: 'bound', kind: 'freezer_sample', limited: true, can_print: false, sample: { owner_name: '示例成员丙' } }),
  BXAAAA2: () => ({ status: 'bound', kind: 'freezer_box', box_id: 9 }),
};

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  const p = url.pathname;
  if (p === '/app.js') { res.setHeader('content-type', 'text/javascript'); res.end(await readFile(join(stage, 'app.js'))); return; }
  if (p === '/app.css') { res.setHeader('content-type', 'text/css'); res.end(await readFile(join(stage, 'app.css'))); return; }
  let m;
  if ((m = p.match(/^\/api\/v1\/qr\/([A-Z0-9]+)$/))) {
    const f = codes[m[1]];
    return f ? json(res, { code: m[1], preset_name: '', can_print: true, ...f() }) : json(res, { error: '这不是本系统的二维码' }, 404);
  }
  if ((m = p.match(/^\/api\/v1\/qr\/([A-Z0-9]+)\/take$/))) { const b = await body(req); cellDone.tube_count -= b.count; takes.unshift({ actor: '示例成员', count: b.count, created_at: new Date().toISOString() }); return json(res, { tube_count: cellDone.tube_count }); }
  if ((m = p.match(/^\/api\/v1\/qr\/([A-Z0-9]+)\/cell$/))) { const b = await body(req); Object.assign(cellPending, b, { entry_status: 'complete', rack_no: Number(b.rack_no), layer_no: Number(b.layer_no) }); return json(res, { changed: true }); }
  if ((m = p.match(/^\/api\/v1\/qr\/([A-Z0-9]+)\/(bind|carry|void|print)$/))) { await body(req); return json(res, { ok: true, minutes: 10 }); }
  if (p === '/api/v1/qr/place') { pendingPlace = null; if (req.method === 'DELETE') return json(res, { ok: true }); return json(res, { name: '示例样品 A', container_name: '示例盒 A', warning: '' }); }
  if (p === '/api/v1/qr/decode') { for await (const _ of req) { /* 丢弃照片 */ } return json(res, { container_id: 9 }); }
  if (p === '/api/v1/qr/search') return json(res, { items: [{ id: 1, title: '示例细胞 B', sub: '5 · 2026-11-20 · 示例成员' }] });
  if (p === '/api/v1/label-print/printers') return json(res, { printers: [{ id: 1, name: '示例标签机', is_default: true }] });
  if (p === '/api/v1/freezer/containers') return json(res, { containers: [{ id: 9, name: '示例盒 A', freezer_name: '-80 1号', is_shared: false, kind: 'box', owner_id: 1 }, { id: 12, name: '公共盒', freezer_name: '-20 2号', is_shared: true, kind: 'box', owner_id: 3 }] });
  if (p === '/api/v1/freezer/containers/9/scan') {
    return json(res, {
      pending_place: pendingPlace,
      container: { id: 9, name: '示例盒 A', kind: 'box', is_shared: false, owner_name: '示例成员', location: '-80 1号（-80℃） · 第2层 · 盒子「示例盒 A」' },
      access: 'owner', can_store: true, can_print: true, ocr: true,
      samples: [{ id: 3, name: '示例质粒 C', project_no: 'P2025-02', sample_type: '质粒', remarks: '', stored_on: '2026-11-21', owner_name: '示例成员', mine: true }],
    });
  }
  if (p === '/api/v1/auth/qr-login') return json(res, { code: 'demo', secret: 's', url: `http://127.0.0.1:${port}/l/demo`, expires_at: new Date(Date.now() + 120000).toISOString() }, 201);
  if (p === '/api/v1/auth/qr-login/demo/claim') return json(res, { status: 'waiting' });
  if (p === '/api/v1/auth/qr-login/demo') return req.method === 'POST' ? json(res, { ok: true }) : json(res, { status: 'waiting', pc_desc: 'Windows · Chrome', need_password: false, display_name: '示例成员' });
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>二维码页预览</title><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>');
});
await new Promise((r) => server.listen(port, '127.0.0.1', r));
console.log(`统一二维码页脱敏预览：http://127.0.0.1:${port}/q/BKAAAA2`);
process.on('SIGINT', async () => { server.close(); await rm(stage, { recursive: true, force: true }); process.exit(0); });
