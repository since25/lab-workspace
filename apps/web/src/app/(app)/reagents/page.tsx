"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useState } from "react";
import { api, errText } from "@/lib/client";
import { EMPTY_PRODUCT, KIND_LABEL, ProductFields, fromPurchase, usePurchases, type ProductDraft, type Purchase } from "./shared";

type Row = { id: number; name: string; kind: string; brand: string; catalog_no: string; spec: string; storage: string; in_stock: number; attachments: number; component_codes: string | null };

// 试剂档案：品种列表（docs/lab-qr-codes.md 第 5 节）
export default function ReagentsPage() {
  const [q, setQ] = useState("");
  const [rows, setRows] = useState<Row[] | null>(null);
  const [error, setError] = useState("");
  const [creating, setCreating] = useState(false);
  const [fromMaterial, setFromMaterial] = useState<Purchase | null>(null);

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
    const t = setTimeout(() => {
      api<{ products: Row[] }>(`/api/v1/reagents?q=${encodeURIComponent(q)}`).then((r) => { setRows(r.products); setError(""); }, (e) => setError(errText(e)));
    }, 200);
    return () => clearTimeout(t);
  }, [q]);

  return (
    <>
      <h1>试剂档案</h1>
      <div className="toolbar">
        <label className="field">搜索<input value={q} onChange={(e) => setQ(e.target.value)} placeholder="名称 / 品牌 / 货号 / 组分编号" style={{ minWidth: 260 }} /></label>
        <span className="spacer" />
        <button className="primary" onClick={() => setCreating(true)}>新建品种</button>
      </div>
      {error && <div className="error">{error}</div>}
      <div className="table-wrap">
        <table>
          <thead><tr><th>名称</th><th>类型</th><th>品牌</th><th>货号</th><th>组分</th><th>规格</th><th>存放</th><th className="num">在库</th><th className="num">附件</th></tr></thead>
          <tbody>
            {rows?.map((r) => (
              <tr key={r.id}>
                <td><Link href={`/reagents/${r.id}`}>{r.name}</Link></td>
                <td>{KIND_LABEL[r.kind]}</td>
                <td>{r.brand}</td>
                <td>{r.catalog_no}</td>
                <td className="muted">{r.component_codes}</td>
                <td>{r.spec}</td>
                <td>{r.storage}</td>
                <td className="num">{r.in_stock || ""}</td>
                <td className="num">{r.attachments || ""}</td>
              </tr>
            ))}
            {rows && !rows.length && <tr><td colSpan={9} className="muted">{q ? "没有匹配的品种" : "还没有试剂品种"}</td></tr>}
          </tbody>
        </table>
      </div>
      {creating && <NewProduct initialPurchase={fromMaterial} onClose={() => { setCreating(false); setFromMaterial(null); }} />}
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
    <div className="dialog-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog">
        <h2>新建品种</h2>
        <ProductFields value={draft} onChange={setDraft} />
        {purchases.length > 0 && (
          <div className="panel">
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
