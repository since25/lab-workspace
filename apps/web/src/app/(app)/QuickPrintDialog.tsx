"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { api, errText } from "@/lib/client";
import { SimulatedLabels } from "@/app/q/shared";
import { shortLabelText } from "@/lib/short-name";

export type PrinterOption = {
  id: number;
  printer_key: string;
  name: string;
  enabled: boolean;
  is_default: boolean;
  ready?: boolean;
  reason?: string;
};

export function usePrinters() {
  const [printers, setPrinters] = useState<PrinterOption[]>([]);
  useEffect(() => {
    api<{ printers: PrinterOption[] }>("/api/v1/label-print/printers").then(
      (r) => setPrinters(r.printers.filter((p) => p.enabled !== false)),
      () => setPrinters([])
    );
  }, []);
  const defaultId = useMemo(
    () => String(printers.find((p) => p.is_default && p.ready !== false)?.id ?? printers.find((p) => p.is_default)?.id ?? printers[0]?.id ?? ""),
    [printers]
  );
  return { printers, defaultId };
}

export type QuickPrintTarget =
  | { kind: "freezer_samples"; ids: number[]; names: string[] }
  | { kind: "freezer_box"; id: number; name: string; position?: string }
  | { kind: "material"; id: number; rawName: string; brand?: string; spec?: string; code?: string }
  | { kind: "reagent_item"; id: number; code: string | null; name: string; components: { id: number; code: string; name: string }[] };

function newRequestId() {
  return typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
}

/**
 * 页面内「即刻打印二维码 / 标签」弹窗，无需离开当前视图即可出纸。
 * 物料场景内置精简短名称编辑器与实时预览。
 */
export default function QuickPrintDialog({ target, onClose }: { target: QuickPrintTarget; onClose: () => void }) {
  const { printers, defaultId } = usePrinters();
  const [printerId, setPrinterId] = useState("");
  const [copies, setCopies] = useState(1);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [images, setImages] = useState<string[]>();
  const [error, setError] = useState("");

  // 物料标签：主行自动精简，副行自动拼品牌·规格，支持即改即打
  const [matSample, setMatSample] = useState(() => (target.kind === "material" ? shortLabelText(target.rawName, 18) : ""));
  const [matNote, setMatNote] = useState(() =>
    target.kind === "material" ? [target.brand, target.spec].filter(Boolean).join(" · ") : ""
  );
  const [matPreview, setMatPreview] = useState<string | null>(null);

  // 试剂实物：可勾选盒码与各组分管码
  const [withItem, setWithItem] = useState(true);
  const [compIds, setCompIds] = useState<Set<number>>(new Set());

  const chosenId = printerId || defaultId;
  const chosenPrinter = printers.find((p) => String(p.id) === chosenId);

  // 物料场景防抖预览一小张，确认不会截断或溢出
  useEffect(() => {
    if (target.kind !== "material") return;
    if (!matSample.trim()) return;
    const ctrl = new AbortController();
    const t = setTimeout(() => {
      api<{ images: string[] }>("/api/v1/label-print/preview", {
        method: "POST",
        signal: ctrl.signal,
        body: JSON.stringify({
          source: "materials",
          ids: [target.id],
          template: "name-detail",
          fields: ["item_name", "brand", "spec_model"],
          overrides: { [String(target.id)]: { sample: matSample.trim(), note: matNote.trim() } },
          ...(chosenPrinter?.printer_key ? { printer_id: chosenPrinter.printer_key } : {}),
        }),
      }).then((r) => setMatPreview(r.images?.[0] ?? null), () => {});
    }, 300);
    return () => {
      clearTimeout(t);
      ctrl.abort();
    };
  }, [target, matSample, matNote, chosenPrinter?.printer_key]);

  const title =
    target.kind === "freezer_samples"
      ? `打印样品二维码（${target.ids.length} 管）`
      : target.kind === "freezer_box"
      ? `打印盒子二维码：${target.name}`
      : target.kind === "material"
      ? "打印物料标签"
      : `打印试剂二维码：${target.name}`;

  const advancedHref =
    target.kind === "freezer_samples"
      ? `/label-print?source=freezer&ids=${target.ids.join(",")}`
      : target.kind === "freezer_box"
      ? `/label-print?source=freezer_box&ids=${target.id}`
      : target.kind === "material"
      ? `/label-print?source=materials&ids=${target.id}`
      : `/label-print?source=reagents&ids=${target.id}`;

  async function submit() {
    if (!chosenId) return;
    setBusy(true);
    setError("");
    setMsg("");
    setImages(undefined);
    try {
      if (target.kind === "freezer_samples") {
        const r = await api<{ count: number; simulated?: boolean; images?: string[] }>("/api/v1/qr/samples/print", {
          method: "POST",
          body: JSON.stringify({ ids: target.ids, printer_id: Number(chosenId), copies }),
        });
        setMsg(r.simulated ? `模拟打印 ${r.count} 张，未出纸` : `已发送 ${r.count} 张到 ${chosenPrinter?.name ?? "打印机"}`);
        setImages(r.images);
      } else if (target.kind === "freezer_box") {
        const r = await api<{ message?: string; sent?: number; simulated?: boolean; images?: string[]; printer?: string }>("/api/v1/label-print/print", {
          method: "POST",
          body: JSON.stringify({
            request_id: newRequestId(),
            source: "freezer_box",
            ids: [target.id],
            template: "qr-name",
            fields: ["name", "position"],
            printer_id: Number(chosenId),
            copies,
          }),
        });
        setMsg(r.simulated ? `模拟打印 ${r.sent ?? 1} 张，未出纸` : `${r.message || "已发送盒子标签"}（${r.printer || chosenPrinter?.name || ""}）`);
        setImages(r.images);
      } else if (target.kind === "material") {
        const r = await api<{ message?: string; sent?: number; simulated?: boolean; images?: string[]; printer?: string }>("/api/v1/label-print/print", {
          method: "POST",
          body: JSON.stringify({
            request_id: newRequestId(),
            source: "materials",
            ids: [target.id],
            template: "name-detail",
            fields: ["item_name", "brand", "spec_model"],
            overrides: { [String(target.id)]: { sample: matSample.trim(), note: matNote.trim() } },
            printer_id: Number(chosenId),
            copies,
          }),
        });
        setMsg(r.simulated ? `模拟打印 ${r.sent ?? 1} 张，未出纸` : `${r.message || "已发送标签"}（${r.printer || chosenPrinter?.name || ""}）`);
        setImages(r.images);
      } else {
        const r = await api<{ count: number; simulated?: boolean; images?: string[] }>(`/api/v1/reagents/items/${target.id}/print`, {
          method: "POST",
          body: JSON.stringify({ printer_id: Number(chosenId), item: withItem, component_ids: [...compIds], copies }),
        });
        setMsg(r.simulated ? `模拟打印 ${r.count} 张，未出纸` : `已发送 ${r.count} 张到 ${chosenPrinter?.name ?? "打印机"}`);
        setImages(r.images);
      }
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  const canSubmit =
    !busy &&
    !!chosenId &&
    (target.kind !== "material" || matSample.trim().length > 0) &&
    (target.kind !== "reagent_item" || withItem || compIds.size > 0);

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog">
        <h2>{title}</h2>

        {target.kind === "freezer_samples" && (
          <p className="muted" style={{ marginBottom: 10 }}>
            将打印贴管小码（扫码可直接查看、取出或转移）：
            {target.names.slice(0, 5).join("、")}
            {target.names.length > 5 ? ` 等 ${target.names.length} 管` : ""}
          </p>
        )}

        {target.kind === "freezer_box" && (
          <p className="muted" style={{ marginBottom: 10 }}>
            位置：{target.position || "—"} · 手机扫码可快速存入或取出该盒样品。
          </p>
        )}

        {target.kind === "material" && (
          <div className="form-grid" style={{ marginBottom: 10 }}>
            <label className="field wide">
              <span>
                标签主行（已自动精简 · <strong className={matSample.length > 20 ? "lp-char-warn" : ""}>{matSample.length}</strong> 字）
              </span>
              <input value={matSample} onChange={(e) => setMatSample(e.target.value)} maxLength={60} />
            </label>
            <label className="field wide">
              标签副行（选填，建议保留品牌与规格）
              <input value={matNote} onChange={(e) => setMatNote(e.target.value)} maxLength={80} placeholder="品牌 · 规格" />
            </label>
            {matPreview && (
              <div className="wide lp-preview-box">
                <div className="muted" style={{ fontSize: 12, marginBottom: 6 }}>标签预览（自动精简后效果）</div>
                <img src={`data:image/png;base64,${matPreview}`} alt="物料标签预览" style={{ maxWidth: 360, width: "100%", border: "1px solid var(--border)", background: "#fff", display: "block" }} />
              </div>
            )}
          </div>
        )}

        {target.kind === "reagent_item" && (
          <div style={{ display: "flex", flexDirection: "column", gap: 6, marginBottom: 12 }}>
            <label className="check">
              <input type="checkbox" checked={withItem} onChange={(e) => setWithItem(e.target.checked)} />
              这一盒（{target.code || "自动生成码"}）
            </label>
            {target.components.map((c) => (
              <label key={c.id} className="check">
                <input
                  type="checkbox"
                  checked={compIds.has(c.id)}
                  onChange={(e) => {
                    const next = new Set(compIds);
                    if (e.target.checked) next.add(c.id);
                    else next.delete(c.id);
                    setCompIds(next);
                  }}
                />
                组分 {c.code || c.name}
                {c.code && c.name ? ` · ${c.name}` : ""}
              </label>
            ))}
          </div>
        )}

        <div className="form-grid">
          <label className="field">
            打印机
            <select value={chosenId} onChange={(e) => setPrinterId(e.target.value)}>
              {!printers.length && <option value="">暂无可用打印机</option>}
              {printers.map((p) => (
                <option key={p.id} value={p.id} disabled={p.ready === false}>
                  {p.name}{p.is_default ? "（默认）" : ""}{p.ready === false ? ` · ${p.reason || "未就绪"}` : ""}
                </option>
              ))}
            </select>
          </label>
          <label className="field">
            份数
            <input type="number" min={1} max={20} value={copies} onChange={(e) => setCopies(Math.min(20, Math.max(1, Number(e.target.value) || 1)))} />
          </label>
        </div>

        {error && <div className="error">{error}</div>}
        {msg && <div className="notice">{msg}</div>}
        <SimulatedLabels images={images} />

        <div className="dialog-actions">
          <Link href={advancedHref} className="muted" style={{ marginRight: "auto", alignSelf: "center", fontSize: 13 }}>
            打开打印台高级排版 →
          </Link>
          <button onClick={onClose}>关闭</button>
          <button className="primary" disabled={!canSubmit} onClick={submit}>
            {busy ? "打印中…" : "立即打印"}
          </button>
        </div>
      </div>
    </div>
  );
}
