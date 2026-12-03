"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, errText } from "@/lib/client";
import QuickPrintDialog, { type QuickPrintTarget } from "../../QuickPrintDialog";
import { KIND_LABEL, ProductFields, STATUS_LABEL, StockInDialog, fmtSize, fmtTime, type Component, type ProductDraft, type Purchase } from "../shared";

type Product = ProductDraft & { id: number; created_by: number | null; creator: string | null };
type Attachment = { id: number; filename: string; mime: string; size: number; created_at: string; uploaded_by: number | null; uploader: string | null };
type Item = {
  id: number; received_at: string; expires_on: string | null; opened_on: string | null; location: string; aliquot_note: string; status: string;
  operator: string | null; operator_id: number | null; box_name: string | null; freezer_name: string | null; code: string | null; material_id: number | null;
  component_places?: { component_id: number; label: string; place: string }[];
};
type Detail = { product: Product; components: (Component & { id: number })[]; attachments: Attachment[]; items: Item[]; can_manage: boolean };

const ACCEPT = ".pdf,.doc,.docx,.xls,.xlsx,.png,.jpg,.jpeg";
const place = (i: Item) => (i.box_name ? `${i.freezer_name ?? ""} · ${i.box_name}` : i.location);

// 试剂品种详情：组分、附件、实物（docs/lab-qr-codes.md 第 5 节）
export default function ReagentPage() {
  const { id } = useParams<{ id: string }>();
  const router = useRouter();
  const [d, setD] = useState<Detail | null>(null);
  const [me, setMe] = useState<{ id: number; role: string } | null>(null);
  const [error, setError] = useState("");
  const [editing, setEditing] = useState(false);
  const [stocking, setStocking] = useState(false);
  const [initialMaterial, setInitialMaterial] = useState<Purchase | null>(null);
  const [printing, setPrinting] = useState<QuickPrintTarget | null>(null);
  const file = useRef<HTMLInputElement>(null);

  const load = useCallback(() => api<Detail>(`/api/v1/reagents/${id}`).then(setD, (e) => setError(errText(e))), [id]);
  useEffect(() => {
    load();
    api<{ user: { id: number; role: string } }>("/api/v1/auth/me").then((r) => setMe(r.user), () => {});
    const sp = new URLSearchParams(window.location.search);
    if (sp.get("stock_in") === "1") {
      const mid = Number(sp.get("material_id"));
      if (Number.isInteger(mid) && mid > 0) {
        api<{ item: Purchase | null }>(`/api/v1/reagents/purchases?id=${mid}`).then((r) => {
          if (r.item) setInitialMaterial(r.item);
          setStocking(true);
        }, () => setStocking(true));
      } else {
        Promise.resolve().then(() => setStocking(true));
      }
    }
  }, [load]);

  async function act(fn: () => Promise<unknown>) {
    setError("");
    try {
      await fn();
      await load();
    } catch (e) {
      setError(errText(e));
    }
  }
  const upload = (f: File | undefined) => f && act(async () => {
    const fd = new FormData();
    fd.append("file", f);
    await api(`/api/v1/reagents/${id}/attachments`, { method: "POST", body: fd });
    if (file.current) file.current.value = "";
  });
  const setStatus = (i: Item, status: string) => act(() => api(`/api/v1/reagents/items/${i.id}`, { method: "PATCH", body: JSON.stringify({ status }) }));
  async function removeProduct() {
    if (!window.confirm(`删除品种「${d?.product.name}」？组分与附件一并删除。`)) return;
    try {
      await api(`/api/v1/reagents/${id}`, { method: "DELETE" });
      router.push("/reagents");
    } catch (e) {
      setError(errText(e));
    }
  }

  if (!d) return error ? <div className="error">{error}</div> : <p className="muted">加载中…</p>;
  const p = d.product;
  const activeItems = d.items.filter((i) => i.status !== "used_up");
  return (
    <>
      <p style={{ marginBottom: 8 }}><Link href="/reagents">← 试剂档案</Link></p>
      <div className="toolbar">
        <h1 style={{ margin: 0 }}>{p.name}</h1>
        <span className="flag">{KIND_LABEL[p.kind]}</span>
        <span className="spacer" />
        <button onClick={() => setEditing(true)}>修改</button>
        {d.can_manage && !d.items.length && <button className="danger" onClick={removeProduct}>删除</button>}
      </div>
      <p className="muted">{[p.brand, p.catalog_no && `货号 ${p.catalog_no}`, p.spec, p.storage, p.remarks].filter(Boolean).join(" · ")}</p>
      {error && <div className="error">{error}</div>}

      {d.components.length > 0 && (
        <section className="panel">
          <h2>组分</h2>
          <table className="table-compact">
            <thead><tr><th>编号</th><th>名称</th><th>存放温度</th></tr></thead>
            <tbody>{d.components.map((c) => <tr key={c.id}><td className="mono nw">{c.code}</td><td>{c.name}</td><td className="nw">{c.storage}</td></tr>)}</tbody>
          </table>
        </section>
      )}

      <section className="panel">
        <div className="toolbar">
          <h2 style={{ margin: 0 }}>附件</h2>
          <span className="spacer" />
          <input ref={file} type="file" accept={ACCEPT} hidden onChange={(e) => upload(e.target.files?.[0])} />
          <button onClick={() => file.current?.click()}>上传附件</button>
        </div>
        {d.attachments.length ? (
          <table className="table-compact">
            <tbody>
              {d.attachments.map((a) => (
                <tr key={a.id}>
                  <td><a href={`/api/v1/reagents/attachments/${a.id}`} target="_blank" rel="noreferrer">{a.filename}</a></td>
                  <td className="muted nw">{fmtSize(a.size)}</td>
                  <td className="muted nw">{a.uploader} · {fmtTime(a.created_at)}</td>
                  <td className="actions">
                    <div className="row-actions">
                      {(me?.role === "admin" || me?.id === a.uploaded_by) && (
                        <button className="btn-xs ghost" onClick={() => window.confirm(`删除附件「${a.filename}」？`) && act(() => api(`/api/v1/reagents/attachments/${a.id}`, { method: "DELETE" }))}>删除</button>
                      )}
                    </div>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p className="muted" style={{ marginBottom: 0 }}>PDF、Word、Excel、图片，单个不超过 20 MB</p>}
      </section>

      <section className="panel">
        <div className="toolbar">
          <h2 style={{ margin: 0 }}>实物</h2>
          <span className="muted">在库 {activeItems.length}</span>
          <span className="spacer" />
          {activeItems.length > 0 && (
            <Link className="button" href={`/label-print?source=reagents&ids=${activeItems.map((i) => i.id).join(",")}`}>
              ▦ 批量打印在库码
            </Link>
          )}
          <button className="primary" onClick={() => setStocking(true)}>{p.kind === "homemade" ? "登记配制" : "入库"}</button>
        </div>
        {d.items.length ? (
          <div className="table-wrap">
            <table className="table-compact">
              <thead>
                <tr>
                  <th>码</th><th>{p.kind === "homemade" ? "配制时间" : "入库时间"}</th><th>经手人</th><th>有效期</th><th>开封</th><th>分装/备注</th><th>位置</th><th>状态</th><th style={{ width: 190 }}>操作</th>
                </tr>
              </thead>
              <tbody>
                {d.items.map((i) => {
                  const locText = place(i);
                  return (
                    <tr key={i.id} className={i.status === "used_up" ? "muted" : ""}>
                      <td className="mono nw">{i.code && <Link href={`/q/${i.code}`}>{i.code}</Link>}</td>
                      <td className="nw">{fmtTime(i.received_at)}</td>
                      <td className="nw">{i.operator}</td>
                      <td className="nw">{i.expires_on}</td>
                      <td className="nw">{i.opened_on}</td>
                      <td><span className="cell-trunc sm" title={i.aliquot_note}>{i.aliquot_note}</span></td>
                      <td>
                        <span className="cell-trunc md" title={locText}>{locText}</span>
                        {i.component_places?.map((cp) => (
                          <div key={cp.component_id} className="muted" style={{ fontSize: 12 }}>
                            {cp.label}：{cp.place}
                          </div>
                        ))}
                      </td>
                      <td className="nw">{STATUS_LABEL[i.status]}</td>
                      <td className="actions">
                        <div className="row-actions">
                          <button
                            className="btn-xs qr"
                            onClick={() => setPrinting({ kind: "reagent_item", id: i.id, code: i.code, name: p.name, components: d.components })}
                          >
                            ▦ 打码
                          </button>
                          {i.status === "unopened" && <button className="btn-xs" onClick={() => setStatus(i, "in_use")}>开封</button>}
                          {i.status !== "used_up" && <button className="btn-xs" onClick={() => setStatus(i, "used_up")}>用完</button>}
                          {i.status === "used_up" && <button className="btn-xs" onClick={() => setStatus(i, "in_use")}>撤销</button>}
                          {(me?.role === "admin" || me?.id === i.operator_id) && (
                            <button className="btn-xs ghost" onClick={() => window.confirm("删除这条录错的实物？正常用完请点「用完」。") && act(() => api(`/api/v1/reagents/items/${i.id}`, { method: "DELETE" }))}>删除</button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        ) : <p className="muted" style={{ marginBottom: 0 }}>还没有实物</p>}
      </section>

      {editing && <EditProduct detail={d} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); load(); }} />}
      {stocking && <StockInDialog product={p} initialPurchase={initialMaterial} onClose={() => { setStocking(false); setInitialMaterial(null); load(); }} />}
      {printing && <QuickPrintDialog target={printing} onClose={() => { setPrinting(null); load(); }} />}
    </>
  );
}

function EditProduct({ detail, onClose, onSaved }: { detail: Detail; onClose: () => void; onSaved: () => void }) {
  const p = detail.product;
  const [draft, setDraft] = useState<ProductDraft>({
    name: p.name, kind: p.kind, brand: p.brand, catalog_no: p.catalog_no, spec: p.spec, storage: p.storage, remarks: p.remarks, components: detail.components,
  });
  const [error, setError] = useState("");
  async function save() {
    setError("");
    try {
      await api(`/api/v1/reagents/${p.id}`, { method: "PATCH", body: JSON.stringify(draft) });
      onSaved();
    } catch (e) {
      setError(errText(e));
    }
  }
  return (
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog">
        <h2>修改品种</h2>
        <ProductFields value={draft} onChange={setDraft} />
        {error && <div className="error">{error}</div>}
        <div className="dialog-actions">
          <button onClick={onClose}>取消</button>
          <button className="primary" disabled={!draft.name.trim()} onClick={save}>保存</button>
        </div>
      </div>
    </div>
  );
}
