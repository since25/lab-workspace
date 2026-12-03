import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { readdir, readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";

// 统一二维码第一期（docs/lab-qr-codes.md）：在内存 Postgres 上跑全部迁移，用真实 SQL 测接口

const pg = new PGlite();
type Res = { rows: Record<string, unknown>[]; rowCount: number };
const wrap = (x: { query: (s: string, p?: unknown[]) => Promise<{ rows: unknown[]; affectedRows?: number }> }) => ({
  query: async (s: string, p?: unknown[]): Promise<Res> => {
    const r = await x.query(s, p);
    return { rows: r.rows as Record<string, unknown>[], rowCount: r.affectedRows || r.rows.length };
  },
});
const mocks = vi.hoisted(() => ({ user: vi.fn(), session: vi.fn(), device: vi.fn(), verify: vi.fn() }));
vi.mock("./db", () => ({
  query: async (s: string, p?: unknown[]) => (await pg.query(s, p)).rows,
  withTransaction: (fn: (c: unknown) => Promise<unknown>) => pg.transaction((tx) => fn(wrap(tx))),
  pool: { query: (s: string, p?: unknown[]) => wrap(pg).query(s, p) },
}));
vi.mock("./auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./auth")>()),
  requireScanUser: mocks.user,
  requireUser: mocks.user,
  createSession: mocks.session,
  issueDeviceToken: mocks.device,
  verifyLogin: mocks.verify,
}));

import { normalizeCode, newCode, CODE_ALPHABET } from "./qr";
import { needPassword } from "./qr-login";
import { describeDevice } from "./auth";
import { boxFromText, parseCellEntry } from "./qr-targets";
import { GET as view } from "../app/api/v1/qr/[code]/route";
import { POST as bind } from "../app/api/v1/qr/[code]/bind/route";
import { POST as cellSave } from "../app/api/v1/qr/[code]/cell/route";
import { POST as take } from "../app/api/v1/qr/[code]/take/route";
import { POST as carry } from "../app/api/v1/qr/[code]/carry/route";
import { POST as voidCode } from "../app/api/v1/qr/[code]/void/route";
import { POST as place } from "../app/api/v1/qr/place/route";
import { GET as boxScan } from "../app/api/v1/freezer/containers/[id]/scan/route";
import { POST as qrLoginCreate } from "../app/api/v1/auth/qr-login/route";
import { GET as qrLoginInfo, POST as qrLoginAct } from "../app/api/v1/auth/qr-login/[code]/route";
import { POST as qrLoginClaim } from "../app/api/v1/auth/qr-login/[code]/claim/route";
import { POST as blankPrint } from "../app/api/v1/qr/blank/route";
import { POST as sampleBatchPrint } from "../app/api/v1/qr/samples/print/route";
import { GET as listRacks } from "../app/api/v1/freezer/racks/route";
import { POST as login } from "../app/api/v1/auth/login/route";
import { DELETE as deleteContainer } from "../app/api/v1/freezer/containers/[id]/route";
import { DELETE as deleteSample, PATCH as patchSample } from "../app/api/v1/freezer/samples/[id]/route";
import { DELETE as deleteCell } from "../app/api/v1/cells/[id]/route";
import { DELETE as deleteReagentItem } from "../app/api/v1/reagents/items/[id]/route";

const base = { username: "", freezer_view_all: false, label_print_enabled: true, via: "session", device_id: null, password_at: null };
const alice = { ...base, id: 1, display_name: "成员甲", role: "member" };
const bob = { ...base, id: 2, display_name: "成员乙", role: "member" };
const ctx = (code: string) => ({ params: Promise.resolve({ code }) });
const post = (body: unknown) => new Request("http://localhost/x", { method: "POST", body: JSON.stringify(body) });
const json = async (r: Response) => ({ status: r.status, body: await r.json() });
const as = (u: object) => mocks.user.mockResolvedValue(u);

async function blank(code: string, preset = "") {
  await pg.query("INSERT INTO qr_codes(code, status, preset_name, created_by) VALUES ($1, 'blank', $2, 1)", [code, preset]);
}

beforeAll(async () => {
  const dir = new URL("../../../../db/migrations/", import.meta.url);
  for (const file of (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort()) await pg.exec(await readFile(new URL(file, dir), "utf8"));
  await pg.exec(`
    INSERT INTO users(id, username, display_name, password_hash, role) VALUES
      (1, 'example-a', '成员甲', 'x', 'member'), (2, 'example-b', '成员乙', 'x', 'member');
    INSERT INTO freezers(id, name, temperature) VALUES (1, '-80 示例', '-80');
    INSERT INTO freezer_containers(id, owner_id, freezer_id, kind, name, shelf_no) VALUES
      (11, 1, 1, 'box', '甲的盒子A', 1), (12, 1, 1, 'box', '甲的盒子B', 2), (13, 2, 1, 'box', '乙的盒子', 1);
    INSERT INTO freezer_samples(id, owner_id, container_id, name) VALUES (21, 1, 11, '示例样品一');
  `);
}, 60000);
afterAll(() => pg.close());
beforeEach(() => {
  vi.resetAllMocks();
  as(alice);
});

describe("短码与工具函数", () => {
  it("短码 7 位、不含易混字符；大小写都能认", () => {
    for (let i = 0; i < 50; i++) {
      const c = newCode();
      expect(c).toMatch(/^[2-9A-HJKMNP-Z]{7}$/);
      expect(normalizeCode(c.toLowerCase())).toBe(c);
    }
    expect(CODE_ALPHABET).not.toMatch(/[01OIL]/);
    expect(normalizeCode("ABC")).toBeNull();
    expect(normalizeCode("ABCDEF0")).toBeNull();
  });
  it("设备描述只用于辨认", () => {
    expect(describeDevice("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) AppleWebKit Mobile MicroMessenger/8.0")).toBe("iPhone · 微信");
    expect(describeDevice("Mozilla/5.0 (iPhone; CPU iPhone OS 18_0) AppleWebKit Version/18.0 Mobile Safari/604.1")).toBe("iPhone · Safari");
    expect(describeDevice("Mozilla/5.0 (Windows NT 10.0) Chrome/130.0 Safari/537.36")).toBe("Windows · Chrome");
  });
  it("扫码登录：正常登录不用再输密码；设备凭证超过 30 天要输", () => {
    const now = Date.parse("2026-12-01T00:00:00Z");
    expect(needPassword({ ...alice, via: "session" } as never, now)).toBe(false);
    expect(needPassword({ ...alice, via: "device", password_at: new Date("2026-11-20") } as never, now)).toBe(false);
    expect(needPassword({ ...alice, via: "device", password_at: new Date("2026-10-01") } as never, now)).toBe(true);
  });
  it("细胞补录字段：活率 0–100、架层成对、补录时必须有位置", () => {
    expect(parseCellEntry({ cell_name: "c", viability: "95%" }, false).viability).toBe(95);
    expect(() => parseCellEntry({ cell_name: "c", viability: "120" }, false)).toThrow(/活率/);
    expect(() => parseCellEntry({ cell_name: "c", rack_no: "1" }, false)).toThrow(/同时/);
    expect(() => parseCellEntry({ cell_name: "c" }, true)).toThrow(/位置/);
    expect(() => parseCellEntry({ cell_name: "" }, false)).toThrow(/细胞名称/);
  });
  it("从照片里的网址认盒子：旧码 /f/b/编号，新码 /q/短码", async () => {
    await pg.query("INSERT INTO qr_codes(code, status, target_kind, target_id) VALUES ('BXAAAA2', 'bound', 'freezer_box', 12)");
    expect(await boxFromText("http://10.0.0.1:3000/f/b/11")).toBe(11);
    expect(await boxFromText("http://10.0.0.1:3000/q/bxaaaa2")).toBe(12);
    expect(await boxFromText("http://10.0.0.1:3000/q/ZZZZZZZ")).toBeNull();
    expect(await boxFromText("不是网址")).toBeNull();
  });
});

describe("扫码查看与绑定", () => {
  it("不是本系统的码：404", async () => {
    expect((await view(new Request("http://x"), ctx("NOPE"))).status).toBe(404);
  });
  it("空白码 → 绑定为别人的盒子被拒，绑定为自己的盒子后扫码打开盒子页；不能重复绑定", async () => {
    await blank("BKAAAA2", "示例预印");
    expect((await json(await view(new Request("http://x"), ctx("bkaaaa2")))).body).toMatchObject({ status: "blank", preset_name: "示例预印" });
    expect((await bind(post({ kind: "freezer_box", target_id: 13 }), ctx("BKAAAA2"))).status).toBe(404);
    expect((await bind(post({ kind: "freezer_box", target_id: 11 }), ctx("BKAAAA2"))).status).toBe(200);
    expect((await json(await view(new Request("http://x"), ctx("BKAAAA2")))).body).toMatchObject({ status: "bound", kind: "freezer_box", box_id: 11, can_void: true });
    expect((await bind(post({ kind: "freezer_box", target_id: 12 }), ctx("BKAAAA2"))).status).toBe(409);
  });
  it("扫码页新建盒子（设备凭证即可）：建成本人的盒子并绑定这张码；缺冰箱或盒名被拒且不占码", async () => {
    as({ ...alice, via: "device", device_id: 5 });
    await blank("NBAAAAA");
    expect((await bind(post({ kind: "freezer_box", box: { shelf_no: "1", name: "新盒" } }), ctx("NBAAAAA"))).status).toBe(400);
    expect((await bind(post({ kind: "freezer_box", box: { freezer_id: "1", shelf_no: "3", name: "" } }), ctx("NBAAAAA"))).status).toBe(400);
    const r = await json(await bind(post({ kind: "freezer_box", box: { freezer_id: "1", shelf_no: "3", rack_no: "", name: "扫码新建盒" } }), ctx("NBAAAAA")));
    expect(r.status).toBe(200);
    const [box] = (await pg.query<Record<string, unknown>>("SELECT owner_id, kind, name, shelf_no, rack_no, is_shared FROM freezer_containers WHERE id = $1", [r.body.target_id])).rows;
    expect(box).toEqual({ owner_id: 1, kind: "box", name: "扫码新建盒", shelf_no: 3, rack_no: null, is_shared: false });
    expect((await json(await view(new Request("http://x"), ctx("NBAAAAA")))).body).toMatchObject({ status: "bound", kind: "freezer_box", box_id: r.body.target_id });
  });
  it("样品码：主人看全部；别人只看到主人姓名", async () => {
    await blank("SMPAA22");
    await bind(post({ kind: "freezer_sample", target_id: 21 }), ctx("SMPAA22"));
    const mine = (await json(await view(new Request("http://x"), ctx("SMPAA22")))).body;
    expect(mine).toMatchObject({ mine: true, sample: { name: "示例样品一", box_name: "甲的盒子A", status: "stored" } });
    as(bob);
    const other = (await json(await view(new Request("http://x"), ctx("SMPAA22")))).body;
    expect(other).toMatchObject({ limited: true, sample: { owner_name: "成员甲" }, can_print: false, can_void: false });
    expect(other.sample).not.toHaveProperty("name");
  });
  it("作废：只有绑定人或管理员；作废后扫码显示已作废", async () => {
    await blank("VDAAAAA");
    await bind(post({ kind: "freezer_box", target_id: 12 }), ctx("VDAAAAA"));
    as(bob);
    expect((await voidCode(post({}), ctx("VDAAAAA"))).status).toBe(403);
    as(alice);
    expect((await voidCode(post({}), ctx("VDAAAAA"))).status).toBe(200);
    expect((await json(await view(new Request("http://x"), ctx("VDAAAAA")))).body).toMatchObject({ status: "void" });
  });
});

describe("细胞：占位 → 补录 → 取用", () => {
  it("扫空白码新建细胞（不填位置）为待补录，冻存人默认本人；补录后在库；换人取出记取用人", async () => {
    await blank("CEAAAAA");
    const r = await json(await bind(post({ kind: "cell_batch", cell: { cell_name: "示例细胞", passage: "5", tube_count: "3" } }), ctx("CEAAAAA")));
    expect(r.status).toBe(200);
    let v = (await json(await view(new Request("http://x"), ctx("CEAAAAA")))).body;
    expect(v.cell).toMatchObject({ cell_name: "示例细胞", entry_status: "pending", depositor: "成员甲", rack_no: null });
    expect((await take(post({ count: 1 }), ctx("CEAAAAA"))).status).toBe(409);

    expect((await cellSave(post({ cell_name: "示例细胞", passage: "5", tube_count: "3" }), ctx("CEAAAAA"))).status).toBe(400);
    const saved = await cellSave(post({ cell_name: "示例细胞", passage: "5", tube_count: "3", density: "2e6", viability: "95", rack_no: "2", layer_no: "3" }), ctx("CEAAAAA"));
    expect(saved.status).toBe(200);
    v = (await json(await view(new Request("http://x"), ctx("CEAAAAA")))).body;
    expect(v.cell).toMatchObject({ entry_status: "complete", rack_no: 2, layer_no: 3, tube_count: 3 });
    expect(Number(v.cell.viability)).toBe(95);

    as(bob);
    expect((await take(post({ count: 5 }), ctx("CEAAAAA"))).status).toBe(409);
    expect((await json(await take(post({ count: 2 }), ctx("CEAAAAA")))).body).toEqual({ tube_count: 1 });
    v = (await json(await view(new Request("http://x"), ctx("CEAAAAA")))).body;
    expect(v.takes).toEqual([expect.objectContaining({ actor: "成员乙", count: 2 })]);
  });
  it("数据库约束：在库批次必须有位置", async () => {
    await expect(pg.query("INSERT INTO cell_inventory(cell_name, entry_status) VALUES ('x', 'complete')")).rejects.toThrow();
  });
});

describe("扫盒子码一键放入", () => {
  it("激活自己的样品后扫别的盒子：提示放入；放入后样品转移、提示消失；别人的样品不能激活", async () => {
    await pg.query("INSERT INTO freezer_samples(id, owner_id, container_id, name) VALUES (22, 1, 11, '示例样品二'), (23, 2, 13, '乙的样品')");
    await blank("PCAAAAA");
    await bind(post({ kind: "freezer_sample", target_id: 22 }), ctx("PCAAAAA"));
    // 原来的盒子里不提示，换一个盒子才提示
    const same = (await json(await boxScan(new Request("http://x"), { params: Promise.resolve({ id: "11" }) }))).body;
    expect(same.pending_place).toBeNull();
    const other = (await json(await boxScan(new Request("http://x"), { params: Promise.resolve({ id: "12" }) }))).body;
    expect(other.pending_place).toEqual({ name: "示例样品二" });

    const r = await json(await place(post({ container_id: 12 })));
    expect(r).toMatchObject({ status: 200, body: { name: "示例样品二", container_name: "甲的盒子B" } });
    expect((await pg.query("SELECT container_id FROM freezer_samples WHERE id = 22")).rows[0]).toEqual({ container_id: 12 });
    expect((await place(post({ container_id: 11 }))).status).toBe(409);

    await blank("PCBBBBB");
    as(bob);
    await bind(post({ kind: "freezer_sample", target_id: 23 }), ctx("PCBBBBB"));
    as(alice);
    expect((await carry(post({}), ctx("PCBBBBB"))).status).toBe(403);
  });
});

describe("电脑扫码登录", () => {
  it("手机确认后电脑凭 secret 领取一次会话；secret 不对被拒；手机拿不到会话", async () => {
    const created = (await json(await qrLoginCreate(new Request("http://localhost/api", { method: "POST", headers: { "user-agent": "Windows Chrome/130" } })))).body;
    expect(created.url).toMatch(new RegExp(`/l/${created.code}$`));
    expect((await json(await qrLoginClaim(post({ secret: created.secret }), ctx(created.code)))).body).toEqual({ status: "waiting" });
    expect((await qrLoginClaim(post({ secret: "wrong" }), ctx(created.code))).status).toBe(403);

    expect((await json(await qrLoginInfo(new Request("http://x"), ctx(created.code)))).body).toMatchObject({ status: "waiting", need_password: false });
    expect((await qrLoginAct(post({ action: "approve" }), ctx(created.code))).status).toBe(200);
    expect((await json(await qrLoginClaim(post({ secret: created.secret }), ctx(created.code)))).body).toEqual({ status: "ok" });
    expect(mocks.session).toHaveBeenCalledTimes(1);
    expect(mocks.session).toHaveBeenCalledWith(1);
    expect((await json(await qrLoginClaim(post({ secret: created.secret }), ctx(created.code)))).body).toEqual({ status: "used" });
    expect((await qrLoginAct(post({ action: "approve" }), ctx(created.code))).status).toBe(409);
  });
  it("设备凭证太久没输密码：确认前要密码", async () => {
    const created = (await json(await qrLoginCreate(new Request("http://localhost/api", { method: "POST" })))).body;
    as({ ...alice, via: "device", device_id: 1, password_at: new Date("2020-01-01") });
    expect((await qrLoginAct(post({ action: "approve" }), ctx(created.code))).status).toBe(428);
    expect((await qrLoginAct(post({ action: "reject" }), ctx(created.code))).status).toBe(200);
    expect((await json(await qrLoginClaim(post({ secret: created.secret }), ctx(created.code)))).body).toEqual({ status: "rejected" });
  });
});

describe("印空白码（模拟打印机）", () => {
  it("生成 N 张不同的空白码，用二维码模板送标签服务；模拟打印的图片返回页面但不写进打印记录", async () => {
    vi.stubEnv("LAB_PUBLIC_URL", "http://10.0.0.1:3000");
    await pg.query("INSERT INTO label_printers(id, printer_key, name, enabled) VALUES (9, 'simulate', '模拟打印机', true)");
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ sent: 3, simulated: true, images: ["UE5H"] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      const r = await json(await blankPrint(post({ count: 3, preset_name: "PBS", printer_id: 9 })));
      expect(r.status).toBe(200);
      expect(r.body).toMatchObject({ simulated: true, images: ["UE5H"], count: 3 });
      expect(new Set(r.body.codes).size).toBe(3);
      const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(sent).toMatchObject({ template: "qr-name", printer_id: "simulate" });
      // 空白码多贴在管子上，用小码
      expect(sent.rows[0]).toEqual({ sample: "PBS", note: r.body.codes[0], qr: `http://10.0.0.1:3000/q/${r.body.codes[0]}`, qr_small: true });
      const [job] = (await pg.query<{ result: Record<string, unknown> }>("SELECT result FROM label_print_jobs WHERE template = 'qr:blank'")).rows;
      expect(job.result).not.toHaveProperty("images");
      expect((await pg.query("SELECT count(*)::int AS n FROM qr_codes WHERE status = 'blank' AND preset_name = 'PBS'")).rows[0]).toEqual({ n: 3 });
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });
});

describe("记住这台手机", () => {
  it("勾选时只发设备凭证、不建完整会话（注销设备或改密码才能立即生效）；不勾选照常建会话", async () => {
    mocks.verify.mockResolvedValue(alice);
    expect((await login(post({ username: "example-a", password: "x", remember_device: true }))).status).toBe(200);
    expect(mocks.device).toHaveBeenCalledTimes(1);
    expect(mocks.session).not.toHaveBeenCalled();
    expect((await login(post({ username: "example-a", password: "x" }))).status).toBe(200);
    expect(mocks.session).toHaveBeenCalledWith(1);
    expect(mocks.device).toHaveBeenCalledTimes(1);
  });
});

describe("业务删除联动 qr_codes 自动置 void 与删盒试剂拦截", () => {
  it("删除样品、细胞批次、试剂实物（含组分码）、冰箱盒子时，事务内将关联 qr_codes 置为 void，扫码返回 void", async () => {
    // 1) 删除样品
    await pg.query("INSERT INTO freezer_samples(id, owner_id, container_id, name) VALUES (901, 1, 11, '待删样品')");
    await blank("DK2222A");
    await bind(post({ kind: "freezer_sample", target_id: 901 }), ctx("DK2222A"));
    expect((await deleteSample(new Request("http://x", { method: "DELETE" }), { params: Promise.resolve({ id: "901" }) })).status).toBe(200);
    expect((await json(await view(new Request("http://x"), ctx("DK2222A")))).body).toMatchObject({ status: "void", can_print: false });

    // 2) 删除细胞批次
    await blank("DK2222B");
    const cRes = await json(await bind(post({ kind: "cell_batch", cell: { cell_name: "待删细胞" } }), ctx("DK2222B")));
    as({ ...alice, role: "admin" });
    expect((await deleteCell(new Request("http://x", { method: "DELETE" }), { params: Promise.resolve({ id: String(cRes.body.target_id) }) })).status).toBe(200);
    expect((await json(await view(new Request("http://x"), ctx("DK2222B")))).body).toMatchObject({ status: "void", can_print: false });
    as(alice);

    // 3) 删除试剂实物（含组分管码）
    const pRow = (await pg.query<{ id: number }>("INSERT INTO reagent_products(name, kind, created_by) VALUES ('待删试剂', 'homemade', 1) RETURNING id")).rows[0];
    const compRow = (await pg.query<{ id: number }>("INSERT INTO reagent_components(product_id, code, name) VALUES ($1, 'C1', '组分1') RETURNING id", [pRow.id])).rows[0];
    await blank("DK2222C");
    const rgRes = await json(await bind(post({ kind: "reagent_item", product_id: pRow.id }), ctx("DK2222C")));
    await pg.query("INSERT INTO qr_codes(code, status, target_kind, target_id, component_id, created_by, bound_by, bound_at) VALUES ('DK2222D', 'bound', 'reagent_item', $1, $2, 1, 1, now())", [rgRes.body.target_id, compRow.id]);
    expect((await deleteReagentItem(new Request("http://x", { method: "DELETE" }), { params: Promise.resolve({ id: String(rgRes.body.target_id) }) })).status).toBe(200);
    expect((await json(await view(new Request("http://x"), ctx("DK2222C")))).body).toMatchObject({ status: "void", can_print: false });
    expect((await json(await view(new Request("http://x"), ctx("DK2222D")))).body).toMatchObject({ status: "void", can_print: false });

    // 4) 删除盒子：盒内有未用完试剂时拦截(409)，仅剩用完试剂时允许删除并置 void
    await pg.query("INSERT INTO freezer_containers(id, owner_id, freezer_id, kind, name, shelf_no) VALUES (911, 1, 1, 'box', '待删盒子', 4)");
    await blank("DK2222E");
    await bind(post({ kind: "freezer_box", target_id: 911 }), ctx("DK2222E"));
    const itemRow = (await pg.query<{ id: number }>(
      "INSERT INTO reagent_items(product_id, operator_id, container_id, status) VALUES ($1, 1, 911, 'in_use') RETURNING id",
      [pRow.id]
    )).rows[0];
    expect((await deleteContainer(new Request("http://x", { method: "DELETE" }), { params: Promise.resolve({ id: "911" }) })).status).toBe(409);
    await pg.query("UPDATE reagent_items SET status = 'used_up' WHERE id = $1", [itemRow.id]);
    expect((await deleteContainer(new Request("http://x", { method: "DELETE" }), { params: Promise.resolve({ id: "911" }) })).status).toBe(200);
    expect((await json(await view(new Request("http://x"), ctx("DK2222E")))).body).toMatchObject({ status: "void", can_print: false });
  });
});

describe("P0 改造：架位图形选格与手机端批量重打样品标签", () => {
  it("GET /api/v1/freezer/racks 返回本人架子已占格位，不泄露他人架子盒名；支持扫码新建盒子直填 tier_no/depth_no", async () => {
    await pg.query("UPDATE freezers SET shelf_count = 4, racks_per_shelf = 4 WHERE id = 1");
    await pg.query(`
      INSERT INTO freezer_racks(id, freezer_id, shelf_no, position, owner_id, tiers, depth) VALUES
        (1, 1, 2, 1, 1, 4, 4),
        (2, 1, 2, 2, 2, 4, 4)
      ON CONFLICT DO NOTHING
    `);
    await pg.query(
      "INSERT INTO freezer_containers(id, owner_id, freezer_id, kind, name, shelf_no, rack_no, tier_no, depth_no) VALUES (951, 2, 1, 'box', '乙的保密盒', 2, 2, 1, 1)"
    );
    await blank("RK2222A");
    const bRes = await json(
      await bind(post({ kind: "freezer_box", box: { freezer_id: 1, shelf_no: 2, rack_no: 1, tier_no: 3, depth_no: 2, name: "甲的定位盒" } }), ctx("RK2222A"))
    );
    expect(bRes.status).toBe(200);

    const r = await json(await listRacks(new Request("http://localhost/api/v1/freezer/racks?freezer=1")));
    expect(r.status).toBe(200);
    expect(r.body.user_id).toBe(1);
    const rack1 = r.body.racks.find((x: { id: number }) => x.id === 1);
    const rack2 = r.body.racks.find((x: { id: number }) => x.id === 2);
    expect(rack1.slots).toEqual([{ id: bRes.body.target_id, tier_no: 3, depth_no: 2, name: "甲的定位盒" }]);
    expect(rack2.slots).toEqual([]);
  });

  it("POST /api/v1/qr/samples/print 批量重打所选样品标签，并拦截无权限样品", async () => {
    await pg.query("INSERT INTO label_printers(id, printer_key, name, enabled) VALUES (1, 'simulate', '模拟打印机', true) ON CONFLICT DO NOTHING");
    await pg.query("INSERT INTO freezer_samples(id, owner_id, container_id, name) VALUES (961, 1, 11, '甲样本1'), (962, 1, 11, '甲样本2'), (963, 2, 13, '乙样本')");
    vi.stubEnv("LAB_PUBLIC_URL", "http://10.0.0.1:3000");
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ simulated: true, images: ["b64"] }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    try {
      expect((await sampleBatchPrint(post({ ids: [], printer_id: 1 }))).status).toBe(400);
      expect((await sampleBatchPrint(post({ ids: [961, 963], printer_id: 1 }))).status).toBe(403);
      const res = await json(await sampleBatchPrint(post({ ids: [961, 962], printer_id: 1, copies: 2 })));
      expect(res.status).toBe(200);
      expect(res.body).toMatchObject({ count: 2, copies: 2, simulated: true });
      const sent = JSON.parse(fetchMock.mock.calls[0][1].body);
      expect(sent.rows).toHaveLength(2);
      expect(sent.rows[0]).toMatchObject({ sample: "甲样本1", qr_small: true });
    } finally {
      vi.unstubAllEnvs();
      vi.unstubAllGlobals();
    }
  });
});

describe("P1 改造：空白码新建样品与扫码单管修改备注", () => {
  it("空白码支持现场新建样品（不选盒先待放入，扫码进盒转为在库），并支持单管修改备注", async () => {
    await blank("SP2222A", "DNA-1");
    const created = await json(
      await bind(post({ kind: "freezer_sample", sample: { name: "DNA-1", project_no: "P26", sample_type: "DNA", remarks: "待测" } }), ctx("SP2222A"))
    );
    expect(created.status).toBe(200);
    const sid = created.body.target_id;
    expect((await json(await view(new Request("http://x"), ctx("SP2222A")))).body.sample).toMatchObject({
      id: sid, name: "DNA-1", status: "removed", remarks: "待测",
    });

    const patched = await json(
      await patchSample(
        new Request("http://x", { method: "PATCH", body: JSON.stringify({ remarks: "120ng/µL, 30µL" }) }),
        { params: Promise.resolve({ id: String(sid) }) }
      )
    );
    expect(patched.status).toBe(200);
    expect(patched.body.changed).toBe(true);

    await place(post({ container_id: 11 }));
    expect((await json(await view(new Request("http://x"), ctx("SP2222A")))).body.sample).toMatchObject({
      status: "stored", remarks: "120ng/µL, 30µL", box_name: "甲的盒子A",
    });
  });
});
