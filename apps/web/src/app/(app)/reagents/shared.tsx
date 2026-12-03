"use client";

import { useEffect, useState } from "react";
import { api } from "@/lib/client";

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
