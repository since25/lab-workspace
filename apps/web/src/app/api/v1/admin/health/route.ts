import { requireUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { handle, ok } from "@/lib/http";

export type PrintNodeHealth = {
  printer_key: string;
  name: string;
  node_url: string;
  ok: boolean;
  latency_ms: number;
  version?: string;
  error?: string;
};

type TimedResult<T> = T & { latency_ms: number };

async function timed<T>(fn: () => Promise<T>): Promise<TimedResult<T>> {
  const t0 = performance.now();
  const res = await fn();
  return { ...res, latency_ms: Math.round(performance.now() - t0) };
}

async function checkDb() {
  return timed(async () => {
    try {
      await query("SELECT 1");
      return { ok: true };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) };
    }
  });
}

async function checkREngine() {
  const base = (process.env.R_ENGINE_URL || "http://127.0.0.1:8001").replace(/\/$/, "");
  return timed(async () => {
    try {
      const res = await fetch(`${base}/api/health`, { cache: "no-store", signal: AbortSignal.timeout(2500) });
      return res.ok ? { ok: true, url: base } : { ok: false, url: base, error: `HTTP ${res.status}` };
    } catch (e) {
      return { ok: false, url: base, error: e instanceof Error ? e.message : String(e) };
    }
  });
}

async function checkLabelPrint() {
  const base = (process.env.LABELPRINT_URL || "http://127.0.0.1:8080").replace(/\/$/, "");
  return timed(async () => {
    try {
      let res = await fetch(`${base}/api/health`, { cache: "no-store", signal: AbortSignal.timeout(2500) });
      if (res.status === 404) {
        // 兼容尚未升级 /api/health 的旧版 labelprint
        res = await fetch(`${base}/api/status`, { cache: "no-store", signal: AbortSignal.timeout(2500) });
      }
      const data = (await res.json().catch(() => ({}))) as { version?: string; nodes?: PrintNodeHealth[] };
      if (!res.ok) return { ok: false, url: base, nodes: [] as PrintNodeHealth[], error: `HTTP ${res.status}` };
      return { ok: true, url: base, version: data.version ?? "", nodes: Array.isArray(data.nodes) ? data.nodes : [] };
    } catch (e) {
      return { ok: false, url: base, nodes: [] as PrintNodeHealth[], error: e instanceof Error ? e.message : String(e) };
    }
  });
}

async function checkOcr() {
  const enabled = process.env.OCR_ENABLED === "true";
  const base = (process.env.OCR_URL || "http://127.0.0.1:8002").replace(/\/$/, "");
  if (!enabled) {
    return { enabled: false, ok: false, latency_ms: 0, url: base, error: "未启用（OCR_ENABLED != true）" };
  }
  return timed(async () => {
    try {
      const res = await fetch(`${base}/health`, { cache: "no-store", signal: AbortSignal.timeout(2500) });
      if (!res.ok) return { enabled: true, ok: false, url: base, error: `HTTP ${res.status}` };
      const data = (await res.json().catch(() => ({}))) as { version?: string; engine?: boolean };
      const engineOk = data.engine !== false;
      return {
        enabled: true,
        ok: engineOk,
        engine: data.engine ?? true,
        version: data.version ?? "",
        url: base,
        ...(engineOk ? {} : { error: "识别引擎未就绪（engine=false）" }),
      };
    } catch (e) {
      return { enabled: true, ok: false, url: base, error: e instanceof Error ? e.message : String(e) };
    }
  });
}

// 管理后台多服务聚合健康检查：PostgreSQL、r-engine、labelprint（含局域网打印节点 /ping）、ocr
export const GET = handle(async () => {
  await requireUser("admin");
  const [db, r_engine, labelprint, ocr] = await Promise.all([
    checkDb(),
    checkREngine(),
    checkLabelPrint(),
    checkOcr(),
  ]);
  const nodesOk = labelprint.nodes.every((n) => n.ok);
  const allOk = db.ok && r_engine.ok && labelprint.ok && nodesOk && (!ocr.enabled || ocr.ok);
  return ok({
    status: allOk ? "ok" : "degraded",
    checked_at: new Date().toISOString(),
    services: { db, r_engine, labelprint, ocr },
  });
});
