"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useRef, useState } from "react";
import { api, errText } from "@/lib/client";
import { SimulatedLabels } from "@/app/q/shared";
import { KIND_LABEL, ProductFields, STATUS_LABEL, fmtSize, fmtTime, usePurchases, type Component, type ProductDraft, type Purchase } from "../shared";

type Product = ProductDraft & { id: number; created_by: number | null; creator: string | null };
type Attachment = { id: number; filename: string; mime: string; size: number; created_at: string; uploaded_by: number | null; uploader: string | null };
type Item = {
  id: number; received_at: string; expires_on: string | null; opened_on: string | null; location: string; aliquot_note: string; status: string;
  operator: string | null; operator_id: number | null; box_name: string | null; freezer_name: string | null; code: string | null; material_id: number | null;
  component_places?: { component_id: number; label: string; place: string }[];
};
type Detail = { product: Product; components: (Component & { id: number })[]; attachments: Attachment[]; items: Item[]; can_manage: boolean };
type Printer = { id: number; name: string; is_default: boolean };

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
  const [printing, setPrinting] = useState<Item | null>(null);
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
  const inStock = d.items.filter((i) => i.status !== "used_up").length;
  return (
    <>
      <p><Link href="/reagents">← 试剂档案</Link></p>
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
          <table>
            <thead><tr><th>编号</th><th>名称</th><th>存放温度</th></tr></thead>
            <tbody>{d.components.map((c) => <tr key={c.id}><td>{c.code}</td><td>{c.name}</td><td>{c.storage}</td></tr>)}</tbody>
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
          <table>
            <tbody>
              {d.attachments.map((a) => (
                <tr key={a.id}>
                  <td><a href={`/api/v1/reagents/attachments/${a.id}`} target="_blank" rel="noreferrer">{a.filename}</a></td>
                  <td className="muted">{fmtSize(a.size)}</td>
                  <td className="muted">{a.uploader} · {fmtTime(a.created_at)}</td>
                  <td className="actions">
                    {(me?.role === "admin" || me?.id === a.uploaded_by) && (
                      <button className="link" onClick={() => window.confirm(`删除附件「${a.filename}」？`) && act(() => api(`/api/v1/reagents/attachments/${a.id}`, { method: "DELETE" }))}>删除</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p className="muted">PDF、Word、Excel、图片，单个不超过 20 MB</p>}
      </section>

      <section className="panel">
        <div className="toolbar">
          <h2 style={{ margin: 0 }}>实物</h2>
          <span className="muted">在库 {inStock}</span>
          <span className="spacer" />
          <button className="primary" onClick={() => setStocking(true)}>{p.kind === "homemade" ? "登记配制" : "入库"}</button>
        </div>
        {d.items.length ? (
          <table>
            <thead><tr><th>码</th><th>{p.kind === "homemade" ? "配制时间" : "入库时间"}</th><th>经手人</th><th>有效期</th><th>开封</th><th>分装/备注</th><th>位置</th><th>状态</th><th></th></tr></thead>
            <tbody>
              {d.items.map((i) => (
                <tr key={i.id} className={i.status === "used_up" ? "muted" : ""}>
                  <td>{i.code && <Link href={`/q/${i.code}`}>{i.code}</Link>}</td>
                  <td className="nw">{fmtTime(i.received_at)}</td>
                  <td>{i.operator}</td>
                  <td className="nw">{i.expires_on}</td>
                  <td className="nw">{i.opened_on}</td>
                  <td>{i.aliquot_note}</td>
                  <td>
                    {place(i)}
                    {i.component_places?.map((cp) => (
                      <div key={cp.component_id} className="muted" style={{ fontSize: 12 }}>
                        {cp.label}：{cp.place}
                      </div>
                    ))}
                  </td>
                  <td>{STATUS_LABEL[i.status]}</td>
                  <td className="actions">
                    {i.status === "unopened" && <button className="link" onClick={() => setStatus(i, "in_use")}>开封</button>}
                    {i.status !== "used_up" && <button className="link" onClick={() => setStatus(i, "used_up")}>用完</button>}
                    {i.status === "used_up" && <button className="link" onClick={() => setStatus(i, "in_use")}>撤销用完</button>}
                    <button className="link" onClick={() => setPrinting(i)}>打印码</button>
                    {(me?.role === "admin" || me?.id === i.operator_id) && (
                      <button className="link" onClick={() => window.confirm("删除这条录错的实物？正常用完请点「用完」。") && act(() => api(`/api/v1/reagents/items/${i.id}`, { method: "DELETE" }))}>删除</button>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        ) : <p className="muted">还没有实物</p>}
      </section>

      {editing && <EditProduct detail={d} onClose={() => setEditing(false)} onSaved={() => { setEditing(false); load(); }} />}
      {stocking && <StockIn product={p} initialPurchase={initialMaterial} onClose={() => { setStocking(false); setInitialMaterial(null); load(); }} />}
      {printing && <PrintCodes item={printing} components={d.components} onClose={() => { setPrinting(null); load(); }} />}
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
    <div className="dialog-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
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

function usePrinters() {
  const [printers, setPrinters] = useState<Printer[]>([]);
  useEffect(() => {
    api<{ printers: Printer[] }>("/api/v1/label-print/printers").then((r) => setPrinters(r.printers), () => setPrinters([]));
  }, []);
  return printers;
}

// 入库 / 登记配制：N 盒（瓶），每盒一张码；时间不填按服务器当前时间
function StockIn({ product, initialPurchase, onClose }: { product: Product; initialPurchase?: Purchase | null; onClose: () => void }) {
  const printers = usePrinters();
  const [boxes, setBoxes] = useState<{ id: number; name: string; freezer_name: string; kind: string }[]>([]);
  const [form, setForm] = useState({ count: "1", received_at: "", expires_on: "", location: "", aliquot_note: "", container_id: "", printer_id: "", purchase: "" });
  const [picked, setPicked] = useState<Purchase | null>(initialPurchase ?? null);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [images, setImages] = useState<string[]>();
  const [error, setError] = useState("");
  const purchases = usePurchases(form.purchase, product.kind === "commercial" && !picked);
  useEffect(() => {
    api<{ containers: { id: number; name: string; freezer_name: string; kind: string }[] }>("/api/v1/freezer/containers").then((r) => setBoxes(r.containers.filter((c) => c.kind === "box")), () => {});
  }, []);
  const set = (k: keyof typeof form) => (e: React.ChangeEvent<HTMLInputElement | HTMLSelectElement>) => setForm({ ...form, [k]: e.target.value });

  async function save() {
    setBusy(true);
    setError("");
    try {
      const r = await api<{ ids: number[]; simulated?: boolean; images?: string[]; count?: number }>(`/api/v1/reagents/${product.id}/items`, {
        method: "POST",
        body: JSON.stringify({
          count: Number(form.count), received_at: form.received_at ? new Date(form.received_at).toISOString() : "", expires_on: form.expires_on,
          location: form.location, aliquot_note: form.aliquot_note, container_id: form.container_id, material_id: picked?.id ?? "", printer_id: form.printer_id || null,
        }),
      });
      setMsg(`已登记 ${r.ids.length} 个${form.printer_id ? (r.simulated ? "，模拟打印未出纸" : "，标签已发送") : ""}`);
      setImages(r.images);
      if (!r.images) onClose();
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="dialog-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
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
          <label className="field">
            打印码
            <select value={form.printer_id} onChange={set("printer_id")}>
              <option value="">不打印</option>
              {printers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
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
          <button className="primary" disabled={busy || !!images} onClick={save}>保存</button>
        </div>
      </div>
    </div>
  );
}

// 打印实物码与组分管码
function PrintCodes({ item, components, onClose }: { item: Item; components: (Component & { id: number })[]; onClose: () => void }) {
  const printers = usePrinters();
  const [printer, setPrinter] = useState("");
  const [withItem, setWithItem] = useState(true);
  const [comps, setComps] = useState<Set<number>>(new Set());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [images, setImages] = useState<string[]>();
  const [error, setError] = useState("");
  const chosen = printer || String(printers.find((p) => p.is_default)?.id ?? printers[0]?.id ?? "");
  async function go() {
    setBusy(true);
    setError("");
    try {
      const r = await api<{ count: number; simulated?: boolean; images?: string[] }>(`/api/v1/reagents/items/${item.id}/print`, {
        method: "POST", body: JSON.stringify({ printer_id: Number(chosen), item: withItem, component_ids: [...comps] }),
      });
      setMsg(r.simulated ? `模拟打印 ${r.count} 张，未出纸` : `已发送 ${r.count} 张`);
      setImages(r.images);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="dialog-backdrop" onClick={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog">
        <h2>打印码</h2>
        <label className="check"><input type="checkbox" checked={withItem} onChange={(e) => setWithItem(e.target.checked)} /> 这一{item.code ? `盒（${item.code}）` : "盒"}</label>
        {components.map((c) => (
          <label key={c.id} className="check">
            <input type="checkbox" checked={comps.has(c.id)} onChange={(e) => { const s = new Set(comps); if (e.target.checked) s.add(c.id); else s.delete(c.id); setComps(s); }} />
            组分 {c.code || c.name}{c.code && c.name ? ` · ${c.name}` : ""}
          </label>
        ))}
        <label className="field">
          打印机
          <select value={chosen} onChange={(e) => setPrinter(e.target.value)}>
            {printers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
        </label>
        {error && <div className="error">{error}</div>}
        {msg && <p className="notice">{msg}</p>}
        <SimulatedLabels images={images} />
        <div className="dialog-actions">
          <button onClick={onClose}>关闭</button>
          <button className="primary" disabled={busy || !chosen || (!withItem && !comps.size)} onClick={go}>打印</button>
        </div>
      </div>
    </div>
  );
}
