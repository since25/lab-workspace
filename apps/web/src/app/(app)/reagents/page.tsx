"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useState } from "react";
import { api, errText } from "@/lib/client";
import { EMPTY_PRODUCT, KIND_LABEL, ProductFields, StockInDialog, fromPurchase, usePurchases, type ProductDraft, type Purchase } from "./shared";

type Row = { id: number; name: string; kind: string; brand: string; catalog_no: string; spec: string; storage: string; in_stock: number; attachments: number; component_codes: string | null };

// 试剂档案：品种列表（docs/lab-qr-codes.md 第 5 节）
export default function ReagentsPage() {
  const [q, setQ] = useState("");
  const [kindFilter, setKindFilter] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [stockTarget, setStockTarget] = useState<Row | null>(null);
  const [fromMaterial, setFromMaterial] = useState<Purchase | null>(null);

  const load = useCallback(() => {
    api<{ products: Row[] }>(`/api/v1/reagents?q=${encodeURIComponent(q)}`).then(
      (r) => { setRows(r.products); setError(""); },
      (e) => setError(errText(e))
    );
  }, [q]);

  useEffect(() => {
    const mid = Number(new URLSearchParams(window.location.search).get("from_material"));
    if (Number.isInteger(mid) && mid > 0) {
      api<{ item: Purchase | null }>(`/api/v1/reagents/purchases?id=${mid}`).then((r) => {
        if (r.item) {
          setFromMaterial(r.item);
          setCreating(true);
        }
      }, () => {});
    }
  }, []);

  useEffect(() => {
    const t = setTimeout(load, 200);
    return () => clearTimeout(t);
  }, [load]);

  const filtered = useMemo(
    () => (rows ?? []).filter((r) => !kindFilter || r.kind === kindFilter),
    [rows, kindFilter]
  );

  return (
    <>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 12, flexWrap: "wrap" }}>
        <h1 style={{ margin: 0 }}>试剂档案</h1>
        <span className="spacer" style={{ flex: 1 }} />
        <button className="primary" onClick={() => setCreating(true)}>新建品种</button>
      </div>

      <div className="toolbar">
        <div className="seg">
          <button className={!kindFilter ? "active" : ""} onClick={() => setKindFilter("")}>全部</button>
          {Object.entries(KIND_LABEL).map(([k, label]) => (
            <button key={k} className={kindFilter === k ? "active" : ""} onClick={() => setKindFilter(k)}>{label}</button>
          ))}
        </div>
        <label className="field">
          搜索
          <input value={q} onChange={(e) => setQ(e.target.value)} placeholder="名称 / 品牌 / 货号 / 组分编号" style={{ minWidth: 260 }} />
        </label>
      </div>

      {error && <div className="error">{error}</div>}
      <div className="table-wrap">
        <table className="table-compact">
          <thead>
            <tr>
              <th>名称</th><th>类型</th><th>品牌</th><th>货号</th><th>组分</th><th>规格</th><th>存放</th>
              <th className="num">在库</th><th className="num">附件</th><th style={{ width: 140 }}>操作</th>
            </tr>
          </thead>
          <tbody>
            {filtered.map((r) => (
              <tr key={r.id}>
                <td><Link className="cell-trunc" title={r.name} href={`/reagents/${r.id}`}>{r.name}</Link></td>
                <td className="nw">{KIND_LABEL[r.kind]}</td>
                <td><span className="cell-trunc sm" title={r.brand}>{r.brand}</span></td>
                <td className="mono nw">{r.catalog_no}</td>
                <td><span className="cell-trunc sm muted" title={r.component_codes ?? undefined}>{r.component_codes}</span></td>
                <td><span className="cell-trunc sm" title={r.spec}>{r.spec}</span></td>
                <td className="nw">{r.storage}</td>
                <td className="num nw">{r.in_stock || ""}</td>
                <td className="num nw">{r.attachments || ""}</td>
                <td className="actions">
                  <div className="row-actions">
                    <button type="button" className="btn-xs qr" onClick={() => setStockTarget(r)}>
                      ▦ {r.kind === "homemade" ? "配制" : "入库"}/打码
                    </button>
                    <Link className="button btn-xs ghost" href={`/reagents/${r.id}`}>详情</Link>
                  </div>
                </td>
              </tr>
            ))}
            {rows && !filtered.length && <tr><td colSpan={10} className="muted">{q || kindFilter ? "没有匹配的品种" : "还没有试剂品种"}</td></tr>}
          </tbody>
        </table>
      </div>

      {creating && <NewProduct initialPurchase={fromMaterial} onClose={() => { setCreating(false); setFromMaterial(null); }} />}
      {stockTarget && (
        <StockInDialog
          product={stockTarget}
          onClose={() => setStockTarget(null)}
          onSaved={load}
        />
      )}
    </>
  );
}

function NewProduct({ initialPurchase, onClose }: { initialPurchase: Purchase | null; onClose: () => void }) {
  const router = useRouter();
  const [draft, setDraft] = useState<ProductDraft>(() => (initialPurchase ? fromPurchase(initialPurchase, EMPTY_PRODUCT) : EMPTY_PRODUCT));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const purchases = usePurchases(draft.name, draft.kind === "commercial" && !draft.brand);

  async function save() {
    setBusy(true);
    setError("");
    try {
      const r = await api<{ id: number }>("/api/v1/reagents", { method: "POST", body: JSON.stringify(draft) });
      router.push(initialPurchase ? `/reagents/${r.id}?stock_in=1&material_id=${initialPurchase.id}` : `/reagents/${r.id}`);
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  }

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog">
        <h2>新建品种</h2>
        <ProductFields value={draft} onChange={setDraft} />
        {purchases.length > 0 && (
          <div className="panel" style={{ marginTop: 12 }}>
            <h3 style={{ marginTop: 0 }}>从采购记录带入</h3>
            <ul className="kv">
              {purchases.map((p) => (
                <li key={p.id} style={{ cursor: "pointer" }} onClick={() => setDraft(fromPurchase(p, draft))}>
                  <span>
                    {p.item_name}
                    {p.registered_count > 0 && <span className="flag" style={{ marginLeft: 6 }}>已登记 {p.registered_count} 盒</span>}
                  </span>
                  <span className="muted">{[p.brand, p.spec_model, p.requester, p.date].filter(Boolean).join(" · ")}</span>
                </li>
              ))}
            </ul>
          </div>
        )}
        {error && <div className="error">{error}</div>}
        <div className="dialog-actions">
          <button onClick={onClose}>取消</button>
          <button className="primary" disabled={busy || !draft.name.trim()} onClick={save}>保存</button>
        </div>
      </div>
    </div>
  );
}
