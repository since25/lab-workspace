// OCR 服务状态探活（带短时内存缓存），供扫码页提前降级提示，避免拍完照片上传才报错。

export type OcrStatus = {
  enabled: boolean;
  ok: boolean;
  engine?: boolean;
  reason?: string;
};

const CACHE_TTL_MS = 15_000;
let cached: { key: string; at: number; value: OcrStatus } | null = null;

export function clearOcrHealthCache() {
  cached = null;
}

export async function getOcrStatus(): Promise<OcrStatus> {
  const enabled = process.env.OCR_ENABLED === "true";
  if (!enabled) {
    return { enabled: false, ok: false, reason: "拍照识别未启用" };
  }
  const base = (process.env.OCR_URL || "http://127.0.0.1:8002").replace(/\/$/, "");
  const now = Date.now();
  if (cached && cached.key === base && now - cached.at < CACHE_TTL_MS) {
    return cached.value;
  }

  let value: OcrStatus;
  try {
    const res = await fetch(`${base}/health`, {
      cache: "no-store",
      signal: AbortSignal.timeout(1500),
    });
    if (!res.ok) {
      value = { enabled: true, ok: false, reason: "拍照识别服务异常，请手动录入或直接扫盒子码" };
    } else {
      const data = (await res.json().catch(() => ({}))) as { engine?: boolean };
      if (data.engine === false) {
        value = { enabled: true, ok: false, engine: false, reason: "识别引擎未就绪（请检查运行库），请手动录入或直接扫盒子码" };
      } else {
        value = { enabled: true, ok: true, engine: true };
      }
    }
  } catch {
    value = { enabled: true, ok: false, reason: "拍照识别服务不可用，请手动录入或直接扫盒子码" };
  }

  cached = { key: base, at: now, value };
  return value;
}
