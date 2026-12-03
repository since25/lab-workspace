"use client";

import { useCallback, useEffect, useState } from "react";
import { api, errText } from "@/lib/client";

type NodeHealth = {
  printer_key: string;
  name: string;
  node_url: string;
  ok: boolean;
  latency_ms: number;
  version?: string;
  error?: string;
};

type HealthResponse = {
  status: "ok" | "degraded";
  checked_at: string;
  services: {
    db: { ok: boolean; latency_ms: number; error?: string };
    r_engine: { ok: boolean; latency_ms: number; url: string; error?: string };
    labelprint: { ok: boolean; latency_ms: number; url: string; version?: string; nodes: NodeHealth[]; error?: string };
    ocr: { enabled: boolean; ok: boolean; engine?: boolean; version?: string; latency_ms: number; url: string; error?: string };
  };
};

function StatusTag({ ok, disabled }: { ok: boolean; disabled?: boolean }) {
  if (disabled) return <span className="flag">未启用</span>;
  return ok ? <span className="tag">正常</span> : <span className="flag">异常</span>;
}

export default function AdminHealthPage() {
  const [data, setData] = useState<HealthResponse | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  const load = useCallback(async () => {
    setBusy(true);
    setError("");
    try {
      setData(await api<HealthResponse>("/api/v1/admin/health"));
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }, []);

  useEffect(() => {
    let cancelled = false;
    api<HealthResponse>("/api/v1/admin/health").then(
      (d) => { if (!cancelled) { setData(d); setError(""); } },
      (e) => { if (!cancelled) setError(errText(e)); }
    );
    return () => { cancelled = true; };
  }, []);

  const s = data?.services;
  const rows = s
    ? [
        {
          name: "PostgreSQL 数据库",
          target: "DATABASE_URL",
          ok: s.db.ok,
          disabled: false,
          latency: `${s.db.latency_ms} ms`,
          detail: s.db.error || "SELECT 1 正常",
        },
        {
          name: "R 分析引擎 (r-engine)",
          target: s.r_engine.url,
          ok: s.r_engine.ok,
          disabled: false,
          latency: `${s.r_engine.latency_ms} ms`,
          detail: s.r_engine.error || "/api/health 正常",
        },
        {
          name: "标签打印服务 (labelprint)",
          target: s.labelprint.url,
          ok: s.labelprint.ok,
          disabled: false,
          latency: `${s.labelprint.latency_ms} ms`,
          detail: s.labelprint.error || `${s.labelprint.version ? `版本 ${s.labelprint.version} · ` : ""}节点 ${s.labelprint.nodes.length} 个`,
        },
        {
          name: "拍照识别服务 (ocr)",
          target: s.ocr.url,
          ok: s.ocr.ok,
          disabled: !s.ocr.enabled,
          latency: s.ocr.enabled ? `${s.ocr.latency_ms} ms` : "—",
          detail:
            s.ocr.error ||
            `${s.ocr.version ? `版本 ${s.ocr.version} · ` : ""}engine=${s.ocr.engine === false ? "false" : "true"}`,
        },
      ]
    : [];

  return (
    <>
      <div className="toolbar">
        <h1 style={{ margin: 0 }}>本地服务健康状态</h1>
        <span className="spacer" />
        {data && (
          <span className="muted">
            汇总：<StatusTag ok={data.status === "ok"} /> · 检测时间 {new Date(data.checked_at).toLocaleString("zh-CN")}
          </span>
        )}
        <button className="primary" onClick={() => void load()} disabled={busy}>
          {busy ? "检测中…" : "立即刷新"}
        </button>
      </div>
      <p className="muted">
        汇总检测 PostgreSQL、r-engine、labelprint（含局域网打印节点 /ping）与 ocr 运行状态。OCR 异常时，扫码端会自动降级提示手动录入。
      </p>
      {error && <div className="error">{error}</div>}
      {data && (
        <>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>服务</th>
                  <th>地址</th>
                  <th>状态</th>
                  <th className="num">耗时</th>
                  <th>详情</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((r) => (
                  <tr key={r.name}>
                    <td>{r.name}</td>
                    <td className="mono">{r.target}</td>
                    <td><StatusTag ok={r.ok} disabled={r.disabled} /></td>
                    <td className="num">{r.latency}</td>
                    <td className={r.ok || r.disabled ? "muted" : "error"}>{r.detail}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>

          <h2 style={{ marginTop: 20 }}>局域网打印节点（/ping）</h2>
          <div className="table-wrap">
            <table>
              <thead>
                <tr>
                  <th>打印机</th>
                  <th>标识</th>
                  <th>节点地址</th>
                  <th>状态</th>
                  <th className="num">延迟</th>
                  <th>版本 / 错误</th>
                </tr>
              </thead>
              <tbody>
                {s?.labelprint.nodes.map((n) => (
                  <tr key={n.printer_key}>
                    <td>{n.name}</td>
                    <td className="mono">{n.printer_key}</td>
                    <td className="mono">{n.node_url}</td>
                    <td><StatusTag ok={n.ok} /></td>
                    <td className="num">{n.latency_ms} ms</td>
                    <td className={n.ok ? "muted" : "error"}>{n.error || (n.version ? `v${n.version}` : "正常")}</td>
                  </tr>
                ))}
                {!s?.labelprint.nodes.length && (
                  <tr>
                    <td colSpan={6} className="muted">当前未配置远程打印节点（或 labelprint 未返回节点列表）</td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>
        </>
      )}
    </>
  );
}
