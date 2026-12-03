import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HttpError } from "./http";

const mocks = vi.hoisted(() => ({ user: vi.fn(), query: vi.fn(), transaction: vi.fn() }));
vi.mock("./auth", async (importOriginal) => ({ ...(await importOriginal<typeof import("./auth")>()), requireUser: mocks.user, requireScanUser: mocks.user }));
vi.mock("./db", () => ({ query: mocks.query, withTransaction: mocks.transaction, pool: { query: mocks.query } }));
import { GET as scan } from "../app/api/v1/freezer/containers/[id]/scan/route";
import { POST as batch } from "../app/api/v1/freezer/samples/batch/route";
import { checkTemplateForSource, labelRows } from "./label-sources";
import { qrUrl } from "./qr";
import { resolveTemplate, parseTemplateDraft } from "./label-templates";
import { loginPath, safeNext } from "./next-path";

const member = { id: 2, role: "member", freezer_view_all: false, label_print_enabled: true };
const box = (over: Record<string, unknown> = {}) => ({
  id: 9, owner_id: 2, is_shared: false, owner_name: "成员甲", freezer_id: 1, kind: "box", name: "示例盒",
  shelf_no: 2, rack_no: 3, slot_no: null, tier_no: null, depth_no: null, freezer_name: "-80 1号", temperature: "-80", ...over,
});
const samples = [
  { id: 1, name: "样品A", project_no: "P1", sample_type: "", remarks: "", stored_on: "2026-11-30", owner_id: 2, owner_name: "成员甲" },
  { id: 2, name: "样品B", project_no: "", sample_type: "", remarks: "", stored_on: "2026-11-30", owner_id: 3, owner_name: "成员乙" },
];
const ctx = (id: string) => ({ params: Promise.resolve({ id }) });
const get = (id = "9") => scan(new Request(`http://localhost/api/v1/freezer/containers/${id}/scan`), ctx(id));

beforeEach(() => {
  vi.resetAllMocks();
  mocks.user.mockResolvedValue(member);
  // 其余查询（如「待放入」）默认查不到
  mocks.query.mockResolvedValue([]);
});

describe("盒子扫码接口：按第 4 节权限返回", () => {
  it("未登录 401", async () => {
    mocks.user.mockRejectedValue(new HttpError(401, "请先登录"));
    expect((await get()).status).toBe(401);
  });
  it("盒子不存在或编号非法：404 且提示已不在系统里", async () => {
    mocks.query.mockResolvedValueOnce([]);
    const r = await get();
    expect(r.status).toBe(404);
    expect((await r.json()).error).toBe("这个盒子已不在系统里");
    expect((await get("abc")).status).toBe(404);
  });
  it("自己的盒子：看全部样品、能存入、开通标签打印时能打印", async () => {
    mocks.query.mockResolvedValueOnce([box()]).mockResolvedValueOnce(samples);
    const d = await (await get()).json();
    expect(d).toMatchObject({ access: "owner", can_store: true, can_print: true });
    expect(d.samples.map((s: { name: string; mine: boolean }) => [s.name, s.mine])).toEqual([["样品A", true], ["样品B", false]]);
    expect(d.samples[0]).not.toHaveProperty("owner_id");
    expect(d.container.location).toBe("-80 1号（-80℃） · 第2层 · 3号架 · 盒子「示例盒」");
  });
  it("公共盒：所有人可看可存入，不能打印", async () => {
    mocks.query.mockResolvedValueOnce([box({ owner_id: 1, is_shared: true })]).mockResolvedValueOnce(samples);
    expect(await (await get()).json()).toMatchObject({ access: "shared", can_store: true, can_print: false });
  });
  it("普通成员扫别人的盒子：只给盒子名、位置、主人，不查也不返回样品", async () => {
    mocks.query.mockResolvedValueOnce([box({ owner_id: 5, owner_name: "成员丙" })]);
    const d = await (await get()).json();
    expect(d).toMatchObject({ access: "limited", can_store: false, can_print: false, samples: null });
    expect(d.container.owner_name).toBe("成员丙");
    expect(mocks.query).toHaveBeenCalledTimes(1);
  });
  it("管理员或开了冰箱总览：别人的盒子只读可看", async () => {
    for (const u of [{ ...member, role: "admin" }, { ...member, freezer_view_all: true }]) {
      mocks.user.mockResolvedValue(u);
      mocks.query.mockResolvedValueOnce([box({ owner_id: 5 })]).mockResolvedValueOnce(samples);
      expect(await (await get()).json()).toMatchObject({ access: "view", can_store: false, can_print: false });
    }
  });
});

describe("操作记录带来源标记", () => {
  it("扫码页取出：审计 metadata 带 via=qr，未知取值被忽略", async () => {
    const client = { query: vi.fn() };
    mocks.transaction.mockImplementation(async (fn: (c: unknown) => Promise<unknown>) => fn(client));
    client.query
      .mockResolvedValueOnce({ rows: [{ id: 1, name: "样品A", status: "stored", container_id: 9 }] })
      .mockResolvedValueOnce({ rows: [box()] })
      .mockResolvedValue({ rows: [] });
    const body = { ids: [1], action: "remove", via: "qr", input: "bogus" };
    const r = await batch(new Request("http://localhost/api/v1/freezer/samples/batch", { method: "POST", body: JSON.stringify(body) }));
    expect(r.status).toBe(200);
    const auditCall = client.query.mock.calls.find((c) => String(c[0]).includes("audit_logs"));
    expect(JSON.parse(auditCall![1][4])).toMatchObject({ name: "样品A", via: "qr" });
    expect(JSON.parse(auditCall![1][4])).not.toHaveProperty("input");
  });
});

describe("盒子二维码标签", () => {
  afterEach(() => vi.unstubAllEnvs());
  it("二维码网址来自 LAB_PUBLIC_URL，统一为 /q/<短码>；未配置或格式不对时拒绝打印", () => {
    vi.stubEnv("LAB_PUBLIC_URL", "http://10.0.0.1:3000/");
    expect(qrUrl("ABCDEFG")).toBe("http://10.0.0.1:3000/q/ABCDEFG");
    vi.stubEnv("LAB_PUBLIC_URL", "");
    expect(() => qrUrl("ABCDEFG")).toThrow(/LAB_PUBLIC_URL/);
    vi.stubEnv("LAB_PUBLIC_URL", "10.0.0.1:3000");
    expect(() => qrUrl("ABCDEFG")).toThrow(/LAB_PUBLIC_URL/);
  });
  it("二维码标签行：统一使用「 · 」分隔、细胞代次补 P 前缀、盒子用大码/其余用贴管小码；非二维码模板照旧加前缀", () => {
    vi.stubEnv("LAB_PUBLIC_URL", "http://10.0.0.1:3000");
    const codes = new Map<number | string, string>([[9, "ABCDEFG"], ["9:101", "CMPAA22"]]);
    expect(labelRows([{ id: 9, name: "示例盒", position: "-80 1号 · 2层 · 3架" }], "freezer_box", ["name", "position"], undefined, codes)).toEqual([
      { sample: "示例盒", note: "-80 1号 · 2层 · 3架", qr: "http://10.0.0.1:3000/q/ABCDEFG", qr_small: false },
    ]);
    expect(labelRows([{ id: 9, name: "示例样品", project_no: "P1", sample_type: "质粒" }], "freezer", ["name", "project_no", "sample_type"], undefined, codes)).toEqual([
      { sample: "示例样品", note: "P1 · 质粒", qr: "http://10.0.0.1:3000/q/ABCDEFG", qr_small: true },
    ]);
    expect(labelRows([{ id: 9, cell_name: "示例细胞", passage: "5", frozen_on: "2026-10-24" }], "cells", ["cell_name", "passage", "frozen_on"], undefined, codes)).toEqual([
      { sample: "示例细胞", note: "P5 · 2026-10-24", qr: "http://10.0.0.1:3000/q/ABCDEFG", qr_small: true },
    ]);
    expect(labelRows([
      { id: 9, name: "示例试剂盒", received_on: "2026-10-24", expires_on: "2027-06-30" },
      { id: 9, _is_component: true, component_id: 101, name: "示例试剂盒", component_code: "TR053A", component_name: "缓冲液" },
    ], "reagents", ["name", "received_on", "expires_on"], undefined, codes)).toEqual([
      { sample: "示例试剂盒", note: "2026-10-24 · 2027-06-30", qr: "http://10.0.0.1:3000/q/ABCDEFG", qr_small: true },
      { sample: "TR053A", note: "示例试剂盒 · 缓冲液", qr: "http://10.0.0.1:3000/q/CMPAA22", qr_small: true },
    ]);
    expect(labelRows([{ id: 3, cell_name: "示例细胞", passage: "5" }], "cells", ["cell_name", "passage"])).toEqual([
      { sample: "示例细胞", note: "代次：5" },
    ]);
  });
  it("冰箱盒子只用二维码模板；二维码模板只用于盒子、样品、细胞和试剂实物；不开放自定义模板", async () => {
    expect(() => checkTemplateForSource("freezer_box", "qr-name")).not.toThrow();
    expect(() => checkTemplateForSource("freezer_box", "name-detail")).toThrow();
    expect(() => checkTemplateForSource("freezer", "qr-name")).not.toThrow();
    expect(() => checkTemplateForSource("cells", "qr-name")).not.toThrow();
    expect(() => checkTemplateForSource("reagents", "qr-name")).not.toThrow();
    expect(() => checkTemplateForSource("assets", "qr-name")).toThrow();
    expect((await resolveTemplate(mocks.query, "freezer_box", {})).template).toBe("qr-name");
    await expect(resolveTemplate(mocks.query, "materials", { template: "qr-name" })).rejects.toThrow();
    expect(() => parseTemplateDraft({ source: "freezer_box", name: "x", fields: [{ key: "name" }] })).toThrow(/不支持自定义/);
    expect(() => parseTemplateDraft({ source: "freezer", name: "x", fields: [{ key: "name" }], base_template: "qr-name", name_pt: 30, detail_pt: 18, line_gap: 2 }))
      .toThrow(/不支持自定义/);
  });
});

describe("登录跳回", () => {
  it("只接受站内相对路径", () => {
    expect(safeNext("/f/b/9")).toBe("/f/b/9");
    for (const bad of ["//example.com", "/\\example.com", "https://example.com", "", null, "/a\nb"]) expect(safeNext(bad)).toBe("/");
  });
  it("登录地址带上当前页", () => {
    expect(loginPath("/f/b/9")).toBe("/login?next=%2Ff%2Fb%2F9");
    expect(loginPath("/")).toBe("/login");
  });
});

describe("拍照识别接口", () => {
  const form = (bytes: number[] | null) => {
    const fd = new FormData();
    if (bytes) fd.append("image", new Blob([new Uint8Array(bytes)], { type: "image/jpeg" }), "photo.jpg");
    return new Request("http://localhost/api/v1/freezer/ocr", { method: "POST", body: fd });
  };
  const JPG = [0xff, 0xd8, 0xff, 0xe0, 1, 2, 3];
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  it("未启用时 503；空照片 400；不是 jpg/png 415", async () => {
    const { POST } = await import("../app/api/v1/freezer/ocr/route");
    expect((await POST(form(JPG))).status).toBe(503);
    vi.stubEnv("OCR_ENABLED", "true");
    expect((await POST(form(null))).status).toBe(400);
    expect((await POST(form([0x47, 0x49, 0x46, 0x38]))).status).toBe(415);
  });
  it("把照片原样转给本机识别服务，返回整理好的文本行", async () => {
    const { POST } = await import("../app/api/v1/freezer/ocr/route");
    vi.stubEnv("OCR_ENABLED", "true");
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({
      blocks: [
        { text: "名称", box: [[0, 0], [60, 0], [60, 30], [0, 30]] },
        { text: "S1", box: [[0, 50], [40, 50], [40, 80], [0, 80]] },
      ],
    }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);
    const r = await POST(form(JPG));
    expect(r.status).toBe(200);
    expect(await r.json()).toEqual({ lines: ["S1"] });
    expect(fetchMock.mock.calls[0][0]).toBe("http://127.0.0.1:8002/ocr");
    expect([...(fetchMock.mock.calls[0][1].body as Uint8Array)]).toEqual(JPG);
  });
  it("识别服务报错或连不上：给出明确提示", async () => {
    const { POST } = await import("../app/api/v1/freezer/ocr/route");
    vi.stubEnv("OCR_ENABLED", "true");
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ error: "识别失败：坏图" }), { status: 422 })));
    const bad = await POST(form(JPG));
    expect([bad.status, (await bad.json()).error]).toEqual([422, "识别失败：坏图"]);
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNREFUSED")));
    const down = await POST(form(JPG));
    expect([down.status, (await down.json()).error]).toEqual([503, "识别服务不可用，请联系管理员"]);
  });
});
