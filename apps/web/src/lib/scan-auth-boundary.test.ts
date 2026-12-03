import { afterAll, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtemp, readdir, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { PGlite } from "@electric-sql/pglite";

// 设备凭证（requireScanUser）边界集成测试：
// 不 mock auth.ts，仅 mock next/headers 的 cookies() 与内存 Postgres，验证真实凭证边界与续期逻辑。

const pg = new PGlite();
type Res = { rows: Record<string, unknown>[]; rowCount: number };
const wrap = (x: { query: (s: string, p?: unknown[]) => Promise<{ rows: unknown[]; affectedRows?: number }> }) => ({
  query: async (s: string, p?: unknown[]): Promise<Res> => {
    const r = await x.query(s, p);
    return { rows: r.rows as Record<string, unknown>[], rowCount: r.affectedRows || r.rows.length };
  },
});

const jarMap = new Map<string, string>();
const cookieJar = {
  get: (name: string) => (jarMap.has(name) ? { name, value: jarMap.get(name)! } : undefined),
  set: (name: string, value: string) => {
    jarMap.set(name, value);
  },
  delete: (name: string) => {
    jarMap.delete(name);
  },
};

vi.mock("next/headers", () => ({
  cookies: async () => cookieJar,
}));

vi.mock("./db", () => ({
  query: async (s: string, p?: unknown[]) => (await pg.query(s, p)).rows,
  withTransaction: (fn: (c: unknown) => Promise<unknown>) => pg.transaction((tx) => fn(wrap(tx))),
  pool: { query: (s: string, p?: unknown[]) => wrap(pg).query(s, p) },
}));

import { DEVICE_COOKIE, SESSION_COOKIE, createSession, getScanUser, issueDeviceToken, revokeDevices } from "./auth";
import { storeFile } from "./reagents";
import { GET as listContainers, POST as createContainer } from "../app/api/v1/freezer/containers/route";
import { GET as listFreezers } from "../app/api/v1/freezer/freezers/route";
import { GET as listRacks } from "../app/api/v1/freezer/racks/route";
import { GET as listSamples } from "../app/api/v1/freezer/samples/route";
import { PATCH as patchSample } from "../app/api/v1/freezer/samples/[id]/route";
import { GET as scanBox } from "../app/api/v1/freezer/containers/[id]/scan/route";
import { GET as listReagents, POST as createReagent } from "../app/api/v1/reagents/route";
import { GET as matchPurchases } from "../app/api/v1/reagents/purchases/route";
import { GET as downloadAttachment } from "../app/api/v1/reagents/attachments/[id]/route";
import { DELETE as deleteReagentItem } from "../app/api/v1/reagents/items/[id]/route";
import { GET as listPrinters } from "../app/api/v1/label-print/printers/route";
import { GET as viewQr } from "../app/api/v1/qr/[code]/route";
import { GET as searchQr } from "../app/api/v1/qr/search/route";

let filesDir = "";
let attachmentId = 0;

beforeAll(async () => {
  const dir = new URL("../../../../db/migrations/", import.meta.url);
  for (const file of (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort()) {
    await pg.exec(await readFile(new URL(file, dir), "utf8"));
  }
  await pg.exec(`
    INSERT INTO users(id, username, display_name, password_hash, role, label_print_enabled, is_active) VALUES
      (1, 'scan-user', '扫码员', 'x', 'member', true, true);
    INSERT INTO freezers(id, name, temperature) VALUES (1, '-80 测试冰箱', '-80');
    INSERT INTO freezer_containers(id, owner_id, freezer_id, kind, name, shelf_no) VALUES (10, 1, 1, 'box', '测试盒', 1);
    INSERT INTO freezer_samples(id, owner_id, container_id, name) VALUES (10, 1, 10, '扫码样本');
    INSERT INTO material_items(id, material_code, item_name, brand, spec_model, requester) VALUES
      (1, 'MAT-1', '测试缓冲液', '诺唯赞', '500mL', '扫码员');
    INSERT INTO reagent_products(id, name, kind, brand, catalog_no, created_by) VALUES (1, '测试试剂', 'commercial', '诺唯赞', 'R001', 1);
    INSERT INTO reagent_items(id, product_id, operator_id) VALUES (1, 1, 1);
    INSERT INTO qr_codes(code, status, target_kind, target_id, created_by, bound_by, bound_at) VALUES
      ('SC2222A', 'bound', 'freezer_box', 10, 1, 1, now());
    INSERT INTO label_printers(id, printer_key, name, enabled) VALUES (1, 'simulate', '模拟打印机', true) ON CONFLICT DO NOTHING;
  `);

  filesDir = await mkdtemp(join(tmpdir(), "scan-auth-"));
  vi.stubEnv("LAB_FILES_DIR", filesDir);
  const pdf = new Uint8Array([0x25, 0x50, 0x44, 0x46, 0x2d, 0x31, 0x2e, 0x34, 0x0a]);
  const sha = await storeFile(pdf);
  const r = await pg.query<{ id: number }>(
    `INSERT INTO reagent_attachments(product_id, filename, mime, size, sha256, uploaded_by)
     VALUES (1, 'spec.pdf', 'application/pdf', $1, $2, 1) RETURNING id`,
    [pdf.length, sha]
  );
  attachmentId = r.rows[0].id;
}, 60000);

afterAll(async () => {
  vi.unstubAllEnvs();
  await pg.close();
  await rm(filesDir, { recursive: true, force: true });
});

beforeEach(async () => {
  jarMap.clear();
  vi.unstubAllGlobals();
  await pg.exec("DELETE FROM sessions; DELETE FROM device_tokens;");
  vi.stubEnv("LAB_FILES_DIR", filesDir);
});

describe("requireScanUser 设备凭证边界集成测试", () => {
  it("仅凭有效 lab_device：可访问全部扫码页跨模块只读接口且自动续期", async () => {
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ ready: true }), { status: 200 })));
    await issueDeviceToken(1, "iPhone MicroMessenger");
    expect(jarMap.has(DEVICE_COOKIE)).toBe(true);
    expect(jarMap.has(SESSION_COOKIE)).toBe(false);

    // 人为把 expires_at 调近，验证调用 getScanUser/requireScanUser 会自动顺延 180 天
    await pg.query("UPDATE device_tokens SET expires_at = now() + interval '5 days' WHERE user_id = 1");
    const before = (await pg.query<{ expires_at: Date }>("SELECT expires_at FROM device_tokens WHERE user_id = 1")).rows[0].expires_at;

    const scanCalls: Array<() => Promise<Response>> = [
      () => listContainers(new Request("http://localhost/api/v1/freezer/containers")),
      () => listFreezers(),
      () => listRacks(new Request("http://localhost/api/v1/freezer/racks?freezer=1")),
      () => listReagents(new Request("http://localhost/api/v1/reagents?q=测试")),
      () => matchPurchases(new Request("http://localhost/api/v1/reagents/purchases?q=测试")),
      () => downloadAttachment(new Request("http://localhost/x"), { params: Promise.resolve({ id: String(attachmentId) }) }),
      () => listPrinters(),
      () => scanBox(new Request("http://localhost/x"), { params: Promise.resolve({ id: "10" }) }),
      () => viewQr(new Request("http://localhost/x"), { params: Promise.resolve({ code: "SC2222A" }) }),
      () => patchSample(new Request("http://localhost/x", { method: "PATCH", body: JSON.stringify({ remarks: "90ng/µL" }) }), { params: Promise.resolve({ id: "10" }) }),
      () => searchQr(new Request("http://localhost/api/v1/qr/search?kind=freezer_sample&q=测试")),
      () => searchQr(new Request("http://localhost/api/v1/qr/search?kind=cell_batch&q=测试")),
    ];

    for (const call of scanCalls) {
      const res = await call();
      expect(res.status).toBe(200);
    }

    const after = (await pg.query<{ expires_at: Date }>("SELECT expires_at FROM device_tokens WHERE user_id = 1")).rows[0].expires_at;
    expect(after.getTime() - before.getTime()).toBeGreaterThan(100 * 86400_000);
  });

  it("仅凭 lab_device 调用桌面专属 requireUser 接口：一律返回 401 拒绝", async () => {
    await issueDeviceToken(1, "iPhone Safari");
    expect(jarMap.has(SESSION_COOKIE)).toBe(false);

    expect((await listSamples(new Request("http://localhost/api/v1/freezer/samples"))).status).toBe(401);
    expect((await createContainer(new Request("http://localhost/x", { method: "POST", body: JSON.stringify({ name: "x" }) }))).status).toBe(401);
    expect((await createReagent(new Request("http://localhost/x", { method: "POST", body: JSON.stringify({ name: "x" }) }))).status).toBe(401);
    expect((await deleteReagentItem(new Request("http://localhost/x", { method: "DELETE" }), { params: Promise.resolve({ id: "1" }) })).status).toBe(401);
  });

  it("吊销或过期的 lab_device：扫码接口返回 401", async () => {
    await issueDeviceToken(1, "iPhone Safari");
    expect((await getScanUser())?.via).toBe("device");

    await revokeDevices(1);
    expect((await listContainers(new Request("http://localhost/api/v1/freezer/containers"))).status).toBe(401);
    expect((await matchPurchases(new Request("http://localhost/api/v1/reagents/purchases?q=测试"))).status).toBe(401);

    jarMap.clear();
    await issueDeviceToken(1, "iPhone Safari");
    await pg.query("UPDATE device_tokens SET expires_at = now() - interval '1 minute' WHERE user_id = 1");
    expect((await listFreezers()).status).toBe(401);
  });

  it("有效 lab_session：扫码接口与桌面接口均可正常通行", async () => {
    await createSession(1);
    expect(jarMap.has(SESSION_COOKIE)).toBe(true);
    expect((await getScanUser())?.via).toBe("session");

    expect((await listContainers(new Request("http://localhost/api/v1/freezer/containers"))).status).toBe(200);
    expect((await listSamples(new Request("http://localhost/api/v1/freezer/samples"))).status).toBe(200);
  });
});
