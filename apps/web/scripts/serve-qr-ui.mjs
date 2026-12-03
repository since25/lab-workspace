// 统一二维码页脱敏预览（docs/lab-qr-codes.md）：不连接数据库，用示例数据模拟接口，看手机上的界面与交互。
// 用法：node scripts/serve-qr-ui.mjs，然后打开下列地址（手机尺寸查看）：
//   /q/BKAAAA2 空白码绑定    /q/CEPENDA 细胞待补录    /q/CEDONEA 细胞在库（取出、取用记录）
//   /q/SMPAA22 自己的样品    /q/SMPBB22 别人的样品    /q/BXAAAA2 盒子（带「放进这个盒子？」提示）
//   /q/RGITEMA 试剂（一瓶）    /q/RGCOMPA 试剂组分管码（定位到组分）
//   /reagents 试剂档案列表（电脑）    /reagents/1 试剂品种详情（电脑）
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
// 网页（电脑）页面用到 next/link、next/navigation：预览里换成最简单的替身
const nextShims = {
  name: 'next-shims',
  setup(b) {
    b.onResolve({ filter: /^next\/(link|navigation)$/ }, (a) => ({ path: a.path, namespace: 'shim' }));
    b.onLoad({ filter: /.*/, namespace: 'shim' }, (a) => ({
      loader: 'tsx', resolveDir: web,
      contents: a.path === 'next/link'
        ? `import React from 'react'; export default function Link(p) { return <a {...p} />; }`
        : `export const useRouter = () => ({ push: (u) => { location.href = u; } });
           export const useParams = () => ({ id: location.pathname.split('/')[2] });`,
    }));
  },
};
await build({
  stdin: {
    contents: `import React from 'react';import {createRoot} from 'react-dom/client';
      import Qr from './src/app/q/[code]/QrClient.tsx';import Login from './src/app/login/page.tsx';import Confirm from './src/app/l/[code]/ConfirmLogin.tsx';
      import Reagents from './src/app/(app)/reagents/page.tsx';import Reagent from './src/app/(app)/reagents/[id]/page.tsx';
      import './src/app/globals.css';
      const p = location.pathname.split('/');
      const el = p[1] === 'q' ? <Qr code={p[2]}/> : p[1] === 'l' ? <Confirm code={p[2]}/>
        : p[1] === 'reagents' ? <main className="container">{p[2] ? <Reagent/> : <Reagents/>}</main> : <Login/>;
      createRoot(document.getElementById('root')).render(el);`,
    loader: 'tsx', resolveDir: web,
  },
  bundle: true, platform: 'browser', outfile: join(stage, 'app.js'), tsconfig: join(web, 'tsconfig.json'),
  define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'warning', plugins: [nextShims],
});

const json = (res, value, status = 200) => { res.statusCode = status; res.setHeader('content-type', 'application/json; charset=utf-8'); res.end(JSON.stringify(value)); };
const body = async (req) => { const c = []; for await (const x of req) c.push(x); try { return JSON.parse(Buffer.concat(c).toString('utf8') || '{}'); } catch { return {}; } };

const cellPending = { id: 1, cell_name: '示例细胞 A', passage: '5', source: '', density: '', viability: null, freezing_medium: '', tube_count: 6, depositor: '示例成员', frozen_on: '2026-12-01', rack_no: null, layer_no: null, remarks: '', entry_status: 'pending' };
const cellDone = { ...cellPending, id: 2, cell_name: '示例细胞 B', density: '2×10⁶/mL', viability: '95.00', freezing_medium: '示例冻存液', rack_no: 2, layer_no: 3, tube_count: 3, entry_status: 'complete' };
const takes = [{ actor: '示例成员乙', count: 1, created_at: '2026-11-28T08:00:00Z' }];
let pendingPlace = { name: '示例样品 A' };
const product = { id: 1, name: '示例试剂盒', kind: 'commercial', brand: '示例品牌', catalog_no: 'TR053', spec: '50 次', storage: '-20℃', remarks: '', created_by: 1, creator: '示例成员' };
const components = [{ id: 1, code: 'TR053A', name: '缓冲液', storage: '4℃' }, { id: 2, code: 'X-9917', name: '酶', storage: '-20℃' }];
const attachments = [{ id: 1, filename: '说明书.pdf', mime: 'application/pdf', size: 820000, created_at: '2026-12-01T02:00:00Z', uploaded_by: 1, uploader: '示例成员' },
  { id: 2, filename: '质检报告.docx', mime: 'application/msword', size: 52000, created_at: '2026-12-01T02:05:00Z', uploaded_by: 1, uploader: '示例成员' }];
const item = { id: 5, received_at: '2026-12-01T02:10:00Z', expires_on: '2027-06-30', opened_on: null, location: '', status: 'unopened', operator: '示例成员', operator_id: 1,
  box_name: '示例盒 A', freezer_name: '-20 2号', code: 'RGITEMA', material_id: 2, place: '-20 2号 · 盒子「示例盒 A」' };
const codes = {
  BKAAAA2: () => ({ status: 'blank', kind: null, preset_name: '' }),
  CEPENDA: () => ({ status: 'bound', kind: 'cell_batch', cell: cellPending, takes: [], can_void: true }),
  CEDONEA: () => ({ status: 'bound', kind: 'cell_batch', cell: cellDone, takes, can_void: true }),
  SMPAA22: () => ({ status: 'bound', kind: 'freezer_sample', mine: true, can_void: true, sample: { id: 1, name: '示例样品 A', project_no: 'P2025-01', sample_type: '细胞', remarks: '', stored_on: '2026-11-20', status: 'stored', owner_name: '示例成员', location: '-80 1号（-80℃） · 第2层 · 盒子「示例盒 A」', box_name: '示例盒 A' } }),
  SMPBB22: () => ({ status: 'bound', kind: 'freezer_sample', limited: true, can_print: false, sample: { owner_name: '示例成员丙' } }),
  BXAAAA2: () => ({ status: 'bound', kind: 'freezer_box', box_id: 9 }),
  RGITEMA: () => ({ status: 'bound', kind: 'reagent_item', can_void: true, item, product, components, attachments, component_id: null }),
  RGCOMPA: () => ({ status: 'bound', kind: 'reagent_item', can_void: true, item, product, components, attachments, component_id: 2 }),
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
  if (p === '/api/v1/reagents') return req.method === 'POST' ? json(res, { id: 1 }, 201) : json(res, { products: [{ ...product, in_stock: 2, attachments: 2, component_codes: 'TR053A / X-9917' },
    { id: 2, name: '示例缓冲液', kind: 'homemade', brand: '', catalog_no: '', spec: '', storage: '4℃', in_stock: 1, attachments: 0, component_codes: null }] });
  if (p === '/api/v1/reagents/1') return json(res, { product, components, attachments, items: [item, { ...item, id: 6, code: 'RGITEMB', status: 'used_up', box_name: null, location: '4℃ 冰箱 2 层' }], can_manage: true });
  if (p === '/api/v1/reagents/purchases') return json(res, { items: [{ id: 2, item_name: '示例试剂盒', brand: '示例品牌', spec_model: '100 次', material_code: 'M-002', requester: '示例成员', date: '2026-11-26' }] });
  if (p.startsWith('/api/v1/reagents/items/')) { await body(req); item.status = 'in_use'; item.opened_on = '2026-12-01'; return json(res, { status: 'in_use' }); }
  if (p === '/api/v1/auth/me') return json(res, { user: { id: 1, role: 'member' } });
  if (p === '/api/v1/qr/search') return json(res, { items: [{ id: 1, title: '示例细胞 B', sub: '5 · 2026-11-20 · 示例成员' }] });
  if (p === '/api/v1/label-print/printers') return json(res, { printers: [{ id: 1, name: '示例标签机', is_default: true }] });
  if (p === '/api/v1/freezer/freezers') return json(res, { freezers: [{ id: 1, name: '-80 1号', temperature: '-80', location: '示例房间', shelf_count: 4, racks_per_shelf: 4 }, { id: 2, name: '-20 2号', temperature: '-20', location: '', shelf_count: null, racks_per_shelf: null }] });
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
