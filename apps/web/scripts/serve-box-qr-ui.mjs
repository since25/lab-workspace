// 盒子二维码页脱敏预览（docs/freezer-box-qr.md）：不连接数据库与识别服务，用示例数据模拟接口，看手机上的界面与交互。
// 用法：node scripts/serve-box-qr-ui.mjs，然后打开 http://127.0.0.1:4318/?access=owner
//   access 可换成 shared（公共盒）、view（管理员只读）、limited（别人的盒子）、empty（空盒子）
import { build } from 'esbuild';
import { createServer } from 'node:http';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

const web = resolve(dirname(fileURLToPath(import.meta.url)), '..');
const stage = await mkdtemp(join(tmpdir(), 'box-qr-preview-'));
const port = Number(process.env.BOX_QR_PREVIEW_PORT || 4318);
await build({
  stdin: {
    contents: `import React from 'react';import {createRoot} from 'react-dom/client';import Box from './src/app/f/b/[id]/BoxClient.tsx';import './src/app/globals.css';createRoot(document.getElementById('root')).render(<Box id="9"/>);`,
    loader: 'tsx', resolveDir: web,
  },
  bundle: true, platform: 'browser', outfile: join(stage, 'app.js'), tsconfig: join(web, 'tsconfig.json'),
  define: { 'process.env.NODE_ENV': '"production"' }, logLevel: 'warning',
});

let samples = [
  { id: 1, name: '示例样品 A', project_no: 'P2025-01', sample_type: '细胞', remarks: '', stored_on: '2026-11-20', owner_name: '示例成员', mine: true },
  { id: 2, name: '示例样品 B', project_no: 'P2025-01', sample_type: '细胞', remarks: '', stored_on: '2026-11-20', owner_name: '示例成员', mine: true },
  { id: 3, name: '示例质粒 C', project_no: 'P2025-02', sample_type: '质粒', remarks: '', stored_on: '2026-11-21', owner_name: '示例成员乙', mine: false },
];
let nextId = 10;
const json = (res, value, status = 200) => { res.statusCode = status; res.setHeader('content-type', 'application/json; charset=utf-8'); res.end(JSON.stringify(value)); };
const body = async (req) => { const c = []; for await (const x of req) c.push(x); try { return JSON.parse(Buffer.concat(c).toString('utf8') || '{}'); } catch { return {}; } };
let access = 'owner';

const server = createServer(async (req, res) => {
  const url = new URL(req.url, `http://127.0.0.1:${port}`);
  if (url.pathname === '/app.js') { res.setHeader('content-type', 'text/javascript'); res.end(await readFile(join(stage, 'app.js'))); return; }
  if (url.pathname === '/app.css') { res.setHeader('content-type', 'text/css'); res.end(await readFile(join(stage, 'app.css'))); return; }
  if (url.pathname === '/api/v1/freezer/containers/9/scan') {
    const list = access === 'empty' ? [] : samples;
    const a = access === 'empty' ? 'owner' : access;
    json(res, {
      container: { id: 9, name: '示例盒 A', kind: 'box', is_shared: a === 'shared', owner_name: a === 'limited' ? '示例成员丙' : '示例成员', location: '-80 1号（-80℃） · 第2层 · 3号架 · 架内第3层第2盒 · 盒子「示例盒 A」' },
      access: a, can_store: a === 'owner' || a === 'shared', can_print: a === 'owner', ocr: true,
      samples: a === 'limited' ? null : list.map((s) => ({ ...s, mine: a === 'view' ? false : s.mine })),
    });
    return;
  }
  if (url.pathname === '/api/v1/freezer/containers') {
    json(res, { containers: [
      { id: 9, name: '示例盒 A', freezer_name: '-80 1号', is_shared: false, sample_count: samples.length },
      { id: 11, name: '示例盒 B', freezer_name: '-80 1号', is_shared: false, sample_count: 12 },
      { id: 12, name: '公共盒', freezer_name: '-20 2号', is_shared: true, sample_count: 40 },
    ] });
    return;
  }
  if (url.pathname === '/api/v1/freezer/samples/batch') {
    const b = await body(req);
    samples = samples.filter((s) => !b.ids.includes(s.id));
    json(res, { done: b.ids.length, skipped: 0 });
    return;
  }
  if (url.pathname === '/api/v1/freezer/samples') {
    const b = await body(req);
    for (const s of b.samples) samples.push({ ...s, id: nextId++, stored_on: '2026-11-30', owner_name: '示例成员', mine: true });
    json(res, { ids: [], container_id: 9 }, 201);
    return;
  }
  if (url.pathname === '/api/v1/freezer/ocr') {
    for await (const _ of req) { /* 丢弃照片 */ }
    await new Promise((r) => setTimeout(r, 800));
    json(res, { lines: ['HEK293-sgA\tP2025-01\t细胞 ×3', '质粒 pX330-B\tP2025-02\t质粒', 'IL-2, human\tP2025-03\t抗体 ×2'] });
    return;
  }
  access = url.searchParams.get('access') || access;
  res.setHeader('content-type', 'text/html; charset=utf-8');
  res.end('<!doctype html><html lang="zh-CN"><head><meta charset="utf-8"><meta name="viewport" content="width=device-width, initial-scale=1"><title>盒子二维码页预览</title><link rel="stylesheet" href="/app.css"></head><body><div id="root"></div><script src="/app.js"></script></body></html>');
});
await new Promise((r) => server.listen(port, '127.0.0.1', r));
console.log(`盒子二维码页脱敏预览：http://127.0.0.1:${port}/?access=owner`);
process.on('SIGINT', async () => { server.close(); await rm(stage, { recursive: true, force: true }); process.exit(0); });
