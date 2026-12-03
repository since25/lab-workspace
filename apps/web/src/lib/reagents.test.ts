import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readdir, readFile, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";

// 统一二维码第二期：试剂档案（docs/lab-qr-codes.md 第 5 节）。在内存 Postgres 上跑全部迁移，用真实 SQL 测接口

const pg = new PGlite();
type Res = { rows: Record<string, unknown>[]; rowCount: number };
const wrap = (x: { query: (s: string, p?: unknown[]) => Promise<{ rows: unknown[]; affectedRows?: number }> }) => ({
  query: async (s: string, p?: unknown[]): Promise<Res> => {
    const r = await x.query(s, p);
    return { rows: r.rows as Record<string, unknown>[], rowCount: r.affectedRows || r.rows.length };
  },
});
const mocks = vi.hoisted(() => ({ user: vi.fn() }));
vi.mock("./db", () => ({
  query: async (s: string, p?: unknown[]) => (await pg.query(s, p)).rows,
  withTransaction: (fn: (c: unknown) => Promise<unknown>) => pg.transaction((tx) => fn(wrap(tx))),
  pool: { query: (s: string, p?: unknown[]) => wrap(pg).query(s, p) },
}));
vi.mock("./auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./auth")>()),
  requireScanUser: mocks.user,
  requireUser: mocks.user,
}));

import { checkAttachment, cleanFilename, purgeDeletedFiles } from "./reagents";
import { expandReagentComponents, listSourceItems, qrCodesFor } from "./label-sources";
import { GET as list, POST as create } from "../app/api/v1/reagents/route";
import { GET as detail, PATCH as update, DELETE as removeProduct } from "../app/api/v1/reagents/[id]/route";
import { POST as stockIn } from "../app/api/v1/reagents/[id]/items/route";
import { PATCH as patchItem, DELETE as removeItem } from "../app/api/v1/reagents/items/[id]/route";
import { POST as printItem } from "../app/api/v1/reagents/items/[id]/print/route";
import { POST as upload } from "../app/api/v1/reagents/[id]/attachments/route";
import { GET as download, DELETE as removeAttachment } from "../app/api/v1/reagents/attachments/[id]/route";
import { GET as purchases } from "../app/api/v1/reagents/purchases/route";
import { GET as view } from "../app/api/v1/qr/[code]/route";
import { POST as bind } from "../app/api/v1/qr/[code]/bind/route";
import { POST as carry } from "../app/api/v1/qr/[code]/carry/route";
import { POST as place } from "../app/api/v1/qr/place/route";
import { GET as boxScan } from "../app/api/v1/freezer/containers/[id]/scan/route";
import { DELETE as deleteContainer } from "../app/api/v1/freezer/containers/[id]/route";

const base = { username: "", freezer_view_all: false, label_print_enabled: true, via: "session", device_id: null, password_at: null };
const alice = { ...base, id: 1, display_name: "成员甲", role: "member" };
const bob = { ...base, id: 2, display_name: "成员乙", role: "member" };
const as = (u: object) => mocks.user.mockResolvedValue(u);
const req = (body?: unknown, method = "POST") => new Request("http://localhost/x", body === undefined ? { method } : { method, body: JSON.stringify(body) });
const idCtx = (id: number | string) => ({ params: Promise.resolve({ id: String(id) }) });
const codeCtx = (code: string) => ({ params: Promise.resolve({ code }) });
const json = async (r: Response) => ({ status: r.status, body: await r.json() });
const PDF = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a]);
let files = "";

beforeAll(async () => {
  const dir = new URL("../../../../db/migrations/", import.meta.url);
  for (const file of (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort()) await pg.exec(await readFile(new URL(file, dir), "utf8"));
  await pg.exec(`
    INSERT INTO users(id, username, display_name, password_hash, role) VALUES
      (1, 'example-a', '成员甲', 'x', 'member'), (2, 'example-b', '成员乙', 'x', 'member');
    INSERT INTO freezers(id, name, temperature) VALUES (1, '4 示例', '4');
    INSERT INTO freezer_containers(id, owner_id, freezer_id, kind, name, shelf_no) VALUES (31, 1, 1, 'box', '试剂盒子', 1);
    INSERT INTO material_items(id, requested_on, requester, material_code, item_name, brand, spec_model, last_received_on) VALUES
      (1, current_date - 200, '成员乙', 'M-001', '示例试剂盒', '示例品牌', '50 次', current_date - 190),
      (2, current_date - 10, '成员甲', 'M-002', '示例试剂盒', '示例品牌', '100 次', current_date - 5);
  `);
  files = await mkdtemp(join(tmpdir(), "reagent-files-"));
}, 60000);
afterAll(async () => {
  await pg.close();
  await rm(files, { recursive: true, force: true });
});
beforeEach(() => {
  vi.resetAllMocks();
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
  as(alice);
});

describe("品种与组分", () => {
  it("新建带组分的品种；同品牌同货号不能重复；没货号按名称+品牌+规格查重", async () => {
    const r = await json(await create(req({ name: "示例试剂盒", brand: "示例品牌", catalog_no: "TR053", components: [
      { code: "TR053A", name: "缓冲液", storage: "4℃" }, { code: "X-9917", name: "酶", storage: "-20℃" }, { code: "", name: "" },
    ] })));
    expect(r.status).toBe(201);
    const d = (await json(await detail(req(undefined, "GET"), idCtx(r.body.id)))).body;
    expect(d.components.map((c: { code: string }) => c.code)).toEqual(["TR053A", "X-9917"]);
    expect(d.can_manage).toBe(true);
    expect((await create(req({ name: "别名", brand: "示例品牌", catalog_no: "tr053" }))).status).toBe(409);
    expect((await create(req({ name: "PBS", kind: "homemade" }))).status).toBe(201);
    expect((await create(req({ name: "pbs", kind: "homemade" }))).status).toBe(409);
    expect((await create(req({ name: "", kind: "homemade" }))).status).toBe(400);
  });
  it("搜组分编号能找到品种；修改组分时保留的组分编号不变（组分管码继续有效）", async () => {
    const found = (await json(await list(new Request("http://localhost/x?q=x-9917")))).body.products;
    expect(found.map((p: { name: string }) => p.name)).toEqual(["示例试剂盒"]);
    const id = found[0].id;
    const before = (await json(await detail(req(undefined, "GET"), idCtx(id)))).body.components;
    await update(req({ name: "示例试剂盒", brand: "示例品牌", catalog_no: "TR053", components: [{ ...before[1], storage: "-80℃" }, { code: "TR053C", name: "新组分" }] }, "PATCH"), idCtx(id));
    const after = (await json(await detail(req(undefined, "GET"), idCtx(id)))).body.components;
    expect(after[0]).toMatchObject({ id: before[1].id, code: "X-9917", storage: "-80℃" });
    expect(after.map((c: { code: string }) => c.code)).toEqual(["X-9917", "TR053C"]);
  });
  it("复用耗材清洗规则查重：品牌别名、脏写法、规格变体均视为同一品种", async () => {
    const first = await json(await create(req({ name: "8连管", brand: "Vazyme", catalog_no: "", spec: "200 tests" })));
    expect(first.status).toBe(201);
    const saved = (await json(await detail(req(undefined, "GET"), idCtx(first.body.id)))).body.product;
    expect(saved).toMatchObject({ name: "8连管", brand: "诺唯赞", spec: "200T" });
    // 同义词 + 品牌别名 + 脏写法 + 规格变体被判重拦截
    expect((await create(req({ name: "货号:B01 名称:8-strips PCR tubes", brand: "南京诺唯赞", catalog_no: "", spec: "200 T" }))).status).toBe(409);

    // 有货号时按品牌别名 + 货号去重
    expect((await create(req({ name: "逆转录试剂盒", brand: "Thermo", catalog_no: "K1622" }))).status).toBe(201);
    expect((await create(req({ name: "另一个名字", brand: "赛默飞", catalog_no: " k1622 " }))).status).toBe(409);
  });
  it("采购记录匹配：本人申请、近期收货的排前面，且返回已登记盒数", async () => {
    const items = (await json(await purchases(new Request("http://localhost/x?q=示例试剂盒")))).body.items;
    expect(items.map((m: { id: number }) => m.id)).toEqual([2, 1]);
    expect(items.map((m: { registered_count: number }) => m.registered_count)).toEqual([0, 0]);
    as(bob);
    expect((await json(await purchases(new Request("http://localhost/x?q=示例试剂盒")))).body.items[0].id).toBe(1);
  });
});

describe("实物：入库、开封、用完、打印组分管码", () => {
  it("入库 2 盒各一张码并（模拟）打印；开封记今天；组分管码与实物码不同，扫码定位到组分", async () => {
    vi.stubEnv("LAB_PUBLIC_URL", "http://10.0.0.1:3000");
    await pg.query("INSERT INTO label_printers(id, printer_key, name, enabled) VALUES (9, 'simulate', '模拟打印机', true) ON CONFLICT DO NOTHING");
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ simulated: true, images: ["UE5H"] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const [{ id }] = (await pg.query<{ id: number }>("SELECT id FROM reagent_products WHERE catalog_no = 'TR053'")).rows;
    const r = await json(await stockIn(req({ count: 2, expires_on: "2027-06-30", container_id: 31, material_id: 2, printer_id: 9 }), idCtx(id)));
    expect(r.status).toBe(201);
    const matched = (await json(await purchases(new Request("http://localhost/x?q=示例试剂盒")))).body.items.find((m: { id: number }) => m.id === 2);
    expect(matched?.registered_count).toBe(2);
    expect(r.body.ids).toHaveLength(2);
    expect(new Set(r.body.codes).size).toBe(2);
    const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
    expect(sent.rows[0]).toMatchObject({ sample: "示例试剂盒", qr: `http://10.0.0.1:3000/q/${r.body.codes[0]}` });
    expect(sent.rows[0].note).toContain("有效期 2027-06-30");

    const itemId = r.body.ids[0];
    expect((await json(await patchItem(req({ status: "in_use" }, "PATCH"), idCtx(itemId)))).body.opened_on).toBe(new Date().toLocaleDateString("sv-SE"));

    const comps = (await json(await detail(req(undefined, "GET"), idCtx(id)))).body.components;
    const p = await json(await printItem(req({ printer_id: 9, item: false, component_ids: [comps[1].id] }), idCtx(itemId)));
    expect(p.status).toBe(200);
    const compRow = JSON.parse(fetchMock.mock.calls[1][1].body).rows[0];
    expect(compRow).toMatchObject({ sample: "TR053C", note: "示例试剂盒 · 新组分" });
    const compCode = compRow.qr.split("/q/")[1];
    expect(compCode).not.toBe(r.body.codes[0]);
    const v = (await json(await view(req(undefined, "GET"), codeCtx(compCode)))).body;
    expect(v).toMatchObject({ kind: "reagent_item", component_id: comps[1].id, item: { id: itemId, status: "in_use" }, product: { catalog_no: "TR053" } });
    expect(v.item.place).toContain("试剂盒子");
    // 再打一次同一组分：码不变
    await printItem(req({ printer_id: 9, item: false, component_ids: [comps[1].id] }), idCtx(itemId));
    expect(JSON.parse(fetchMock.mock.calls[2][1].body).rows[0].qr).toBe(compRow.qr);
  });
  it("还有实物时不能删品种；别人入库的实物不能删", async () => {
    const [{ id }] = (await pg.query<{ id: number }>("SELECT id FROM reagent_products WHERE catalog_no = 'TR053'")).rows;
    expect((await removeProduct(req(undefined, "DELETE"), idCtx(id))).status).toBe(409);
    const [{ id: itemId }] = (await pg.query<{ id: number }>("SELECT id FROM reagent_items WHERE product_id = $1 ORDER BY id DESC LIMIT 1", [id])).rows;
    as(bob);
    expect((await removeItem(req(undefined, "DELETE"), idCtx(itemId))).status).toBe(403);
    as(alice);
    expect((await removeItem(req(undefined, "DELETE"), idCtx(itemId))).status).toBe(200);
  });
});

describe("附件", () => {
  it("扩展名与文件头必须一致；文件名去掉路径", () => {
    expect(checkAttachment("说明书.pdf", PDF)).toBe("application/pdf");
    expect(() => checkAttachment("说明书.docx", PDF)).toThrow(/不符/);
    expect(() => checkAttachment("x.exe", PDF)).toThrow(/只支持/);
    expect(cleanFilename("C:\\\\fake\\\\说明书.pdf")).toBe("说明书.pdf");
  });
  it("上传存到附件目录、手机可下载（PDF 直接打开）；删除只做标记，30 天后清理文件", async () => {
    vi.stubEnv("LAB_FILES_DIR", files);
    const [{ id }] = (await pg.query<{ id: number }>("SELECT id FROM reagent_products WHERE catalog_no = 'TR053'")).rows;
    const fd = new FormData();
    fd.append("file", new File([PDF], "说明书.pdf", { type: "application/pdf" }));
    const up = await json(await upload(new Request("http://localhost/x", { method: "POST", body: fd }), idCtx(id)));
    expect(up.status).toBe(201);
    const res = await download(req(undefined, "GET"), idCtx(up.body.id));
    expect(res.status).toBe(200);
    expect(res.headers.get("content-disposition")).toBe(`inline; filename*=UTF-8''${encodeURIComponent("说明书.pdf")}`);
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(PDF);

    as(bob);
    expect((await removeAttachment(req(undefined, "DELETE"), idCtx(up.body.id))).status).toBe(403);
    as(alice);
    expect((await removeAttachment(req(undefined, "DELETE"), idCtx(up.body.id))).status).toBe(200);
    expect((await download(req(undefined, "GET"), idCtx(up.body.id))).status).toBe(404);

    const [{ sha256 }] = (await pg.query<{ sha256: string }>("SELECT sha256 FROM reagent_attachments WHERE id = $1", [up.body.id])).rows;
    const path = join(files, "reagents", sha256.slice(0, 2), sha256);
    await purgeDeletedFiles();
    await expect(stat(path)).resolves.toBeTruthy(); // 未满 30 天，文件还在
    await pg.query("UPDATE reagent_attachments SET deleted_at = now() - interval '31 days' WHERE id = $1", [up.body.id]);
    await purgeDeletedFiles();
    await expect(stat(path)).rejects.toThrow();
  });
});

describe("扫码登记试剂（一瓶一码）与扫盒子码放入", () => {
  it("空白码登记为新建的自配试剂：时间默认现在、经手人为本人；接着扫盒子提示放入；放入后位置为该盒子", async () => {
    await pg.query("INSERT INTO qr_codes(code, status, created_by) VALUES ('RGAAAA2', 'blank', 1)");
    const r = await json(await bind(req({ kind: "reagent_item", product: { name: "示例缓冲液", kind: "homemade" }, expires_on: "2027-01-31" }), codeCtx("RGAAAA2")));
    expect(r.status).toBe(200);
    const v = (await json(await view(req(undefined, "GET"), codeCtx("RGAAAA2")))).body;
    expect(v).toMatchObject({ kind: "reagent_item", product: { name: "示例缓冲液", kind: "homemade" }, item: { operator: "成员甲", expires_on: "2027-01-31", status: "unopened" } });
    expect(Date.now() - new Date(v.item.received_at).getTime()).toBeLessThan(60_000);

    const scan = (await json(await boxScan(req(undefined, "GET"), idCtx(31)))).body;
    expect(scan.pending_place).toEqual({ name: "示例缓冲液" });
    const placed = await json(await place(req({ container_id: 31 })));
    expect(placed.body).toMatchObject({ kind: "reagent_item", container_name: "试剂盒子" });
    expect((await json(await view(req(undefined, "GET"), codeCtx("RGAAAA2")))).body.item.place).toContain("试剂盒子");
    const afterPlaceScan = (await json(await boxScan(req(undefined, "GET"), idCtx(31)))).body;
    expect(afterPlaceScan.reagents.some((rg: { name: string }) => rg.name === "示例缓冲液")).toBe(true);
  });
  it("选已有品种登记、带采购记录；已用完的不能再放", async () => {
    await pg.query("INSERT INTO qr_codes(code, status, created_by) VALUES ('RGBBBB2', 'blank', 1)");
    const [{ id }] = (await pg.query<{ id: number }>("SELECT id FROM reagent_products WHERE name = 'PBS'")).rows;
    expect((await bind(req({ kind: "reagent_item", product_id: id, material_id: 1, received_at: "2026-11-30T02:00:00Z" }), codeCtx("RGBBBB2"))).status).toBe(200);
    const [item] = (await pg.query<{ id: number; material_id: number; received_at: Date }>(
      "SELECT i.id, i.material_id, i.received_at FROM reagent_items i JOIN qr_codes q ON q.target_id = i.id AND q.code = 'RGBBBB2'"
    )).rows;
    expect(item.material_id).toBe(1);
    expect(new Date(item.received_at).toISOString()).toBe("2026-11-30T02:00:00.000Z");
    await patchItem(req({ status: "used_up" }, "PATCH"), idCtx(item.id));
    expect((await json(await boxScan(req(undefined, "GET"), idCtx(31)))).body.pending_place).toBeNull();
  });
  it("试剂实物/组分纳入标签数据源，且细胞待补录占位记录可区分与过滤", async () => {
    vi.stubEnv("LAB_PUBLIC_URL", "http://10.0.0.1:3000");
    const dbFn = async <T = Record<string, unknown>>(s: string, p?: unknown[]) => (await pg.query(s, p)).rows as T[];
    const listed = await listSourceItems(dbFn, "reagents", new URLSearchParams(), alice as never);
    expect(listed.items.length).toBeGreaterThan(0);
    const expanded = await expandReagentComponents(dbFn, listed.items.slice(0, 1));
    expect(expanded.length).toBeGreaterThanOrEqual(1);
    const codeMap = await qrCodesFor("reagents", "qr-name", expanded, alice.id);
    expect(codeMap?.size).toBe(expanded.length);

    await pg.query("INSERT INTO cell_inventory(cell_name, tube_count, entry_status) VALUES ('待补录细胞', 2, 'pending')");
    await pg.query("INSERT INTO cell_inventory(cell_name, rack_no, layer_no, tube_count, entry_status) VALUES ('完整细胞', 1, 1, 2, 'complete')");
    const allCells = await listSourceItems(dbFn, "cells", new URLSearchParams(), alice as never);
    expect(allCells.items.find((x) => x.cell_name === "待补录细胞")?.entry_status).toBe("pending");
    const completeOnly = await listSourceItems(dbFn, "cells", new URLSearchParams({ hide_pending: "1" }), alice as never);
    expect(completeOnly.items.some((x) => x.cell_name === "待补录细胞")).toBe(false);
    expect(completeOnly.items.some((x) => x.cell_name === "完整细胞")).toBe(true);
  });
  it("P1：按 id 查询采购记录及试剂分装规格备注（aliquot_note）透传", async () => {
    const pRes = await json(await purchases(new Request("http://localhost/x?id=2")));
    expect(pRes.status).toBe(200);
    expect(pRes.body.item).toMatchObject({ id: 2, item_name: "示例试剂盒", material_code: "M-002" });

    const [{ id: prodId }] = (await pg.query<{ id: number }>("SELECT id FROM reagent_products WHERE name = '示例试剂盒'")).rows;
    const sRes = await json(await stockIn(req({ count: 2, material_id: 2, aliquot_note: "50µL/管 · 批号A" }), idCtx(prodId)));
    expect(sRes.status).toBe(201);
    const d = (await json(await detail(req(undefined, "GET"), idCtx(prodId)))).body;
    expect(d.items[0].aliquot_note).toBe("50µL/管 · 批号A");
  });
  it("P2：跨温区拆分试剂盒组分支持独立存放位置，不覆盖整盒位置且删盒受保护", async () => {
    await pg.query("INSERT INTO freezers(id, name, temperature) VALUES (2, '-20 冰箱', '-20') ON CONFLICT DO NOTHING");
    await pg.query("INSERT INTO freezer_containers(id, owner_id, freezer_id, kind, name, shelf_no) VALUES (32, 1, 2, 'box', '酶冻存盒', 1) ON CONFLICT DO NOTHING");
    await pg.query("INSERT INTO label_printers(id, printer_key, name, enabled) VALUES (1, 'simulate', '模拟打印机', true) ON CONFLICT DO NOTHING");

    const cRes = await json(await create(req({
      name: "跨温区试剂盒",
      catalog_no: "SPLIT-01",
      components: [
        { code: "SP-A", name: "4℃缓冲液", storage: "4℃" },
        { code: "SP-B", name: "-20℃酶", storage: "-20℃" },
      ],
    })));
    expect(cRes.status).toBe(201);
    const d0 = (await json(await detail(req(undefined, "GET"), idCtx(cRes.body.id)))).body;
    const compA = d0.components[0];
    const compB = d0.components[1];

    const sRes = await json(await stockIn(req({ count: 1, container_id: 31 }), idCtx(cRes.body.id)));
    expect(sRes.status).toBe(201);
    const itemId = sRes.body.ids[0];

    vi.stubEnv("LAB_PUBLIC_URL", "http://10.0.0.1:3000");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ simulated: true, images: ["b64"] }), { status: 200 })));
    await printItem(req({ printer_id: 1, item: false, component_ids: [compA.id, compB.id] }), idCtx(itemId));
    const codes = (await pg.query<{ code: string; component_id: number }>(
      "SELECT code, component_id FROM qr_codes WHERE target_kind = 'reagent_item' AND target_id = $1 AND component_id IS NOT NULL",
      [itemId]
    )).rows;
    const codeA = codes.find((c) => c.component_id === compA.id)!.code;
    const codeB = codes.find((c) => c.component_id === compB.id)!.code;

    // 把组分 B 扫进 -20℃ 盒子（32），整盒（31）不被覆盖
    expect((await carry(req({}), codeCtx(codeB))).status).toBe(200);
    expect((await json(await boxScan(req(undefined, "GET"), idCtx(32)))).body.pending_place).toEqual({ name: "跨温区试剂盒 · SP-B" });
    expect((await place(req({ container_id: 32 }))).status).toBe(200);

    const viewA = (await json(await view(req(undefined, "GET"), codeCtx(codeA)))).body;
    const viewB = (await json(await view(req(undefined, "GET"), codeCtx(codeB)))).body;
    expect(viewA.item.place).toContain("试剂盒子");
    expect(viewB.item.place).toContain("酶冻存盒");
    expect(viewA.components.find((c: { id: number }) => c.id === compB.id).place).toContain("酶冻存盒");

    const box32 = (await json(await boxScan(req(undefined, "GET"), idCtx(32)))).body;
    expect(box32.reagents.some((r: { name: string }) => r.name === "跨温区试剂盒 · SP-B")).toBe(true);

    const d1 = (await json(await detail(req(undefined, "GET"), idCtx(cRes.body.id)))).body;
    expect(d1.items[0].component_places).toHaveLength(1);
    expect(d1.items[0].component_places[0].place).toContain("酶冻存盒");

    // 盒内有未用完组分时禁止删盒，标记用完后允许删除
    expect((await deleteContainer(req(undefined, "DELETE"), idCtx(32))).status).toBe(409);
    await patchItem(req({ status: "used_up" }, "PATCH"), idCtx(itemId));
    expect((await deleteContainer(req(undefined, "DELETE"), idCtx(32))).status).toBe(200);
  });
});
