"use client";

import { useEffect, useState } from "react";
import { api, errText } from "@/lib/client";
import { SimulatedLabels } from "@/app/q/shared";
import { usePrinters } from "../QuickPrintDialog";

// 试剂档案公共部件（docs/lab-qr-codes.md 第 5 节）：网页与扫码页共用

export const KIND_LABEL: Record<string, string> = { commercial: "商品化", homemade: "自配", other: "其他" };
export const STATUS_LABEL: Record<string, string> = { unopened: "未开封", in_use: "在用", used_up: "用完" };

export type Component = { id?: number; code: string; name: string; storage: string };
export type ProductDraft = {
  name: string; kind: string; brand: string; catalog_no: string; spec: string; storage: string; remarks: string; components: Component[];
};
export const EMPTY_PRODUCT: ProductDraft = { name: "", kind: "commercial", brand: "", catalog_no: "", spec: "", storage: "", remarks: "", components: [] };

export type Purchase = {
  id: number; item_name: string; brand: string; spec_model: string; material_code: string; requester: string; date: string | null;
  unit?: string; quantity?: number | null; received_qty?: number | null; registered_count: number;
};

// 采购记录候选：输入名称时按名称、品牌、规格、物料编码匹配，本人申请、近 90 天收货的在前
export function usePurchases(q: string, enabled: boolean) {
  const [items, setItems] = useState<Purchase[]>([]);
  useEffect(() => {
    if (!enabled || q.trim().length < 2) return;
    const t = setTimeout(() => {
      api<{ items: Purchase[] }>(`/api/v1/reagents/purchases?q=${encodeURIComponent(q.trim())}`).then((r) => setItems(r.items), () => setItems([]));
    }, 300);
    return () => clearTimeout(t);
  }, [q, enabled]);
  return enabled && q.trim().length >= 2 ? items : [];
}

// 品种表单：名称、类型、品牌、货号（可空）、规格、存放条件、备注、组分
export function ProductFields({ value, onChange, withComponents = true }: { value: ProductDraft; onChange: (v: ProductDraft) => void; withComponents?: boolean }) {
  const set = (k: keyof ProductDraft) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => onChange({ ...value, [k]: e.target.value });
  const comps = value.components;
  const setComp = (i: number, k: keyof Component, v: string) => onChange({ ...value, components: comps.map((c, j) => (j === i ? { ...c, [k]: v } : c)) });
  return (
    <>
      <div className="form-grid">
        <label className="field wide">名称<input value={value.name} onChange={set("name")} required /></label>
        <label className="field">
          类型
          <select value={value.kind} onChange={set("kind")}>
            {Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
          </select>
        </label>
        <label className="field">品牌<input value={value.brand} onChange={set("brand")} /></label>
        <label className="field">货号<input value={value.catalog_no} onChange={set("catalog_no")} placeholder={value.kind === "commercial" ? "如 TR053" : "可空"} /></label>
        <label className="field">规格<input value={value.spec} onChange={set("spec")} /></label>
        <label className="field">存放条件<input value={value.storage} onChange={set("storage")} placeholder="如 -20℃" /></label>
        <label className="field wide">备注<input value={value.remarks} onChange={set("remarks")} /></label>
      </div>
      {withComponents && (
        <>
          <h3>组分</h3>
          <table>
            {comps.length > 0 && <thead><tr><th>编号</th><th>名称</th><th>存放温度</th><th></th></tr></thead>}
            <tbody>
              {comps.map((c, i) => (
                <tr key={c.id ?? `new-${i}`}>
                  <td><input value={c.code} onChange={(e) => setComp(i, "code", e.target.value)} placeholder="如 TR053A" /></td>
                  <td><input value={c.name} onChange={(e) => setComp(i, "name", e.target.value)} /></td>
                  <td><input value={c.storage} onChange={(e) => setComp(i, "storage", e.target.value)} placeholder="如 4℃" /></td>
                  <td><button type="button" className="link" onClick={() => onChange({ ...value, components: comps.filter((_, j) => j !== i) })}>移除</button></td>
                </tr>
              ))}
            </tbody>
          </table>
          <button type="button" onClick={() => onChange({ ...value, components: [...comps, { code: "", name: "", storage: "" }] })}>+ 组分</button>
        </>
      )}
    </>
  );
}

// 从采购记录带入品种字段（只带名称、品牌、规格；货号由人确认后填）
export const fromPurchase = (p: Purchase, base: ProductDraft): ProductDraft => ({
  ...base, kind: "commercial", name: p.item_name, brand: p.brand, spec: p.spec_model,
});

export const fmtTime = (s: string | null | undefined) => (s ? new Date(s).toLocaleString("zh-CN", { hour12: false }).slice(0, 16) : "");
export const fmtSize = (n: number) => (n >= 1024 * 1024 ? `${(n / 1024 / 1024).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/**
 * 试剂入库 / 登记配制弹窗（品种列表页和详情页共用）。
 * 默认选中默认打印机并开启「入库后立即打印二维码」，实现登记即出码。
 */
export function StockInDialog({
  product, initialPurchase, onClose, onSaved,
}: {
  product: { id: number; name: string; kind: string };
  initialPurchase?: Purchase | null;
  onClose: () => void;
  onSaved?: () => void;
}) {
  const { printers, defaultId } = usePrinters();
  const [boxes, setBoxes] = useState<{ id: number; name: string; freezer_name: string; kind: string }[]>([]);
  const [form, setForm] = useState({ count: "1", received_at: "", expires_on: "", location: "", aliquot_note: "", container_id: "", printer_id: "", purchase: "" });
  const [printNow, setPrintNow] = useState(true);
  const [picked, setPicked] = useState<Purchase | null>(initialPurchase ?? null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [images, setImages] = useState<string[]>();
  const [error, setError] = useState("");
  const purchases = usePurchases(form.purchase, product.kind === "commercial" && !picked);

  useEffect(() => {
    api<{ containers: { id: number; name: string; freezer_name: string; kind: string }[] }>("/api/v1/freezer/containers").then(
      (r) => setBoxes(r.containers.filter((c) => c.kind === "box")),
      () => {}
    );
  }, []);

  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value });
  const effectivePrinterId = printNow ? (form.printer_id || defaultId) : "";

  async function save() {
    setBusy(true);
    setError("");
    try {
      const r = await api<{ ids: number[]; simulated?: boolean; images?: string[]; count?: number }>(`/api/v1/reagents/${product.id}/items`, {
        method: "POST",
        body: JSON.stringify({
          count: Number(form.count),
          received_at: form.received_at ? new Date(form.received_at).toISOString() : "",
          expires_on: form.expires_on,
          location: form.location,
          aliquot_note: form.aliquot_note,
          container_id: form.container_id,
          material_id: picked?.id ?? "",
          printer_id: effectivePrinterId || null,
        }),
      });
      setMsg(`已登记 ${r.ids.length} 个${effectivePrinterId ? (r.simulated ? "，模拟打印未出纸" : "，标签已发送打印") : ""}`);
      setImages(r.images);
      onSaved?.();
      if (!r.images) onClose();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog">
        <h2>{product.kind === "homemade" ? "登记配制" : "入库"}：{product.name}</h2>
        <div className="form-grid">
          <label className="field">数量<input type="number" min={1} max={50} value={form.count} onChange={set("count")} /></label>
          <label className="field">{product.kind === "homemade" ? "配制时间" : "入库时间"}<input type="datetime-local" value={form.received_at} onChange={set("received_at")} /></label>
          <label className="field">有效期<input type="date" value={form.expires_on} onChange={set("expires_on")} /></label>
          <label className="field">
            放进盒子
            <select value={form.container_id} onChange={set("container_id")}>
              <option value="">—</option>
              {boxes.map((b) => <option key={b.id} value={b.id}>{b.freezer_name} · {b.name}</option>)}
            </select>
          </label>
          {!form.container_id && <label className="field">位置<input value={form.location} onChange={set("location")} placeholder="如 4℃ 冰箱 2 层" /></label>}
          <label className="field">分装规格 / 备注<input value={form.aliquot_note} onChange={set("aliquot_note")} placeholder="如 50µL/管 · 批号 2026A" /></label>
          {printers.length > 0 && (
            <div className="field wide" style={{ flexDirection: "row", alignItems: "center", gap: 12, flexWrap: "wrap" }}>
              <label className="check">
                <input type="checkbox" checked={printNow} onChange={(e) => setPrintNow(e.target.checked)} />
                立即打印二维码
              </label>
              {printNow && (
                <select value={effectivePrinterId} onChange={set("printer_id")}>
                  {printers.map((p) => <option key={p.id} value={p.id}>{p.name}{p.is_default ? "（默认）" : ""}</option>)}
                </select>
              )}
            </div>
          )}
          {product.kind === "commercial" && (
            <label className="field wide">
              采购记录
              {picked ? (
                <span>{picked.item_name} · {[picked.requester, picked.date].filter(Boolean).join(" · ")} <button type="button" className="link" onClick={() => setPicked(null)}>换</button></span>
              ) : <input value={form.purchase} onChange={set("purchase")} placeholder={product.name} />}
            </label>
          )}
        </div>
        {purchases.length > 0 && (
          <ul className="kv">
            {purchases.map((p) => (
              <li key={p.id} style={{ cursor: "pointer" }} onClick={() => setPicked(p)}>
                <span>
                  {p.item_name}
                  {p.registered_count > 0 && <span className="flag" style={{ marginLeft: 6 }}>已登记 {p.registered_count} 盒</span>}
                </span>
                <span className="muted">{[p.brand, p.spec_model, p.requester, p.date].filter(Boolean).join(" · ")}</span>
              </li>
            ))}
          </ul>
        )}
        {error && <div className="error">{error}</div>}
        {msg && <p className="notice">{msg}</p>}
        <SimulatedLabels images={images} />
        <div className="dialog-actions">
          <button onClick={onClose}>{images ? "完成" : "取消"}</button>
          {!images && <button className="primary" disabled={busy} onClick={save}>保存</button>}
        </div>
      </div>
    </div>
  );
}
