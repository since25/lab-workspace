import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { HttpError } from "./http";

const mocks = vi.hoisted(() => ({ user: vi.fn(), query: vi.fn() }));
vi.mock("./auth", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./auth")>()),
  requireUser: mocks.user,
}));
vi.mock("./db", () => ({
  query: mocks.query,
  withTransaction: vi.fn(),
  pool: { query: mocks.query },
}));

import { clearOcrHealthCache, getOcrStatus } from "./ocr-health";
import { GET as adminHealth } from "../app/api/v1/admin/health/route";

describe("OCR 健康探活与缓存降级", () => {
  beforeEach(() => {
    clearOcrHealthCache();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });
  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
  });

  it("未启用 OCR_ENABLED 时不发请求直接返回 enabled=false", async () => {
    const fetchMock = vi.fn();
    vi.stubGlobal("fetch", fetchMock);
    expect(await getOcrStatus()).toEqual({ enabled: false, ok: false, reason: "拍照识别未启用" });
    expect(fetchMock).not.toHaveBeenCalled();
  });

  it("启用后探测 /health 并缓存 15s；engine=false 或连接失败时返回 ok=false 降级原因", async () => {
    vi.stubEnv("OCR_ENABLED", "true");
    const fetchMock = vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: "ok", engine: true }), { status: 200 }));
    vi.stubGlobal("fetch", fetchMock);

    expect(await getOcrStatus()).toEqual({ enabled: true, ok: true, engine: true });
    expect(await getOcrStatus()).toEqual({ enabled: true, ok: true, engine: true });
    expect(fetchMock).toHaveBeenCalledTimes(1);

    clearOcrHealthCache();
    vi.stubGlobal("fetch", vi.fn().mockResolvedValue(new Response(JSON.stringify({ status: "ok", engine: false }), { status: 200 })));
    const noEngine = await getOcrStatus();
    expect(noEngine).toMatchObject({ enabled: true, ok: false, engine: false });
    expect(noEngine.reason).toContain("识别引擎未就绪");

    clearOcrHealthCache();
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(new Error("ECONNREFUSED")));
    const down = await getOcrStatus();
    expect(down).toMatchObject({ enabled: true, ok: false });
    expect(down.reason).toContain("不可用");
  });
});

describe("管理后台多服务聚合健康接口 /api/v1/admin/health", () => {
  beforeEach(() => {
    vi.resetAllMocks();
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    mocks.user.mockResolvedValue({ id: 1, role: "admin" });
    mocks.query.mockResolvedValue([{ "?column?": 1 }]);
  });

  it("非管理员拒绝访问 (403)", async () => {
    mocks.user.mockRejectedValue(new HttpError(403, "需要管理员权限"));
    expect((await adminHealth()).status).toBe(403);
  });

  it("四项服务与局域网节点均正常时返回 status=ok", async () => {
    vi.stubEnv("OCR_ENABLED", "true");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url.endsWith(":8001/api/health")) return new Response("ok", { status: 200 });
        if (url.endsWith(":8080/api/health")) {
          return new Response(
            JSON.stringify({
              status: "ok",
              version: "1.0.0",
              nodes: [{ printer_key: "zebra-a", name: "Zebra A", node_url: "http://10.129.2.216:9101", ok: true, latency_ms: 12, version: "1.0.0" }],
            }),
            { status: 200 }
          );
        }
        if (url.endsWith(":8002/health")) return new Response(JSON.stringify({ status: "ok", engine: true, version: "1.0.0" }), { status: 200 });
        return new Response("not found", { status: 404 });
      })
    );

    const res = await adminHealth();
    expect(res.status).toBe(200);
    const body = await res.json();
    expect(body.status).toBe("ok");
    expect(body.services.db.ok).toBe(true);
    expect(body.services.r_engine.ok).toBe(true);
    expect(body.services.labelprint.ok).toBe(true);
    expect(body.services.labelprint.nodes).toHaveLength(1);
    expect(body.services.labelprint.nodes[0].ok).toBe(true);
    expect(body.services.ocr).toMatchObject({ enabled: true, ok: true, engine: true });
  });

  it("节点不可达或 OCR engine=false 时汇总状态降级为 degraded", async () => {
    vi.stubEnv("OCR_ENABLED", "true");
    vi.stubGlobal(
      "fetch",
      vi.fn().mockImplementation(async (url: string) => {
        if (url.endsWith(":8001/api/health")) return new Response("ok", { status: 200 });
        if (url.endsWith(":8080/api/health")) {
          return new Response(
            JSON.stringify({
              status: "ok",
              nodes: [{ printer_key: "zebra-a", name: "Zebra A", node_url: "http://10.129.2.216:9101", ok: false, latency_ms: 2001, error: "timeout" }],
            }),
            { status: 200 }
          );
        }
        if (url.endsWith(":8002/health")) return new Response(JSON.stringify({ status: "ok", engine: false }), { status: 200 });
        return new Response("not found", { status: 404 });
      })
    );

    const body = await (await adminHealth()).json();
    expect(body.status).toBe("degraded");
    expect(body.services.labelprint.nodes[0].ok).toBe(false);
    expect(body.services.ocr).toMatchObject({ enabled: true, ok: false, engine: false });
  });
});
