"use client";

import { useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { api, errText } from "@/lib/client";
import { parseMaterialDisplayName } from "@/lib/short-name";
import Combobox from "../Combobox";
import ImportBox from "../ImportBox";
import QuickPrintDialog, { type QuickPrintTarget } from "../QuickPrintDialog";
import SortTh, { type Sort } from "../SortTh";

interface Item {
  id: number;
  requested_on: string | null;
  requester: string;
  material_code: string;
  status: string;
  minor_category: string;
  item_name: string;
  brand: string;
  spec_model: string;
  unit: string;
  quantity: string | null;
  project_code: string;
  remarks: string;
  receipt_status: string;
  last_received_on: string | null;
  received_qty: string | null;
  is_used_up: boolean;
  used_up_requested_at: string | null;
}
interface Resp {
  items: Item[];
  total: number;
  page: number;
  page_size: number;
  departments: string[];
  pending_count: number;
  facets: { category: string[]; status: string[]; receipt: string[]; brand: string[]; requester: string[] };
  last_import: { filename: string; created_at: string; accepted_count: number } | null;
}

const num = (v: string | null) => (v === null ? "" : String(Number(v)));

export default function MaterialsPage() {
  const [data, setData] = useState<Resp | null>(null);
  const [f, setF] = useState({ q: "", brand: "", requester: "", category: "", status: "", receipt: "", used_up: "", page: 1 });
  const [sort, setSort] = useState<Sort>({ key: "", dir: "asc" });
  const [isAdmin, setIsAdmin] = useState(false);
  const [canPrint, setCanPrint] = useState(false);
  const [showImport, setShowImport] = useState(false);
  const [error, setError] = useState("");
  const [busy, setBusy] = useState<number | null>(null);
  const [notice, setNotice] = useState("");
  const [refresh, setRefresh] = useState(0);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [quickPrint, setQuickPrint] = useState<QuickPrintTarget | null>(null);

  const load = useCallback(async (signal: AbortSignal) => {
    const sp = new URLSearchParams(Object.entries(f).filter(([, v]) => v !== "").map(([k, v]) => [k, String(v)]));
    if (sort.key) {
      sp.set("sort", sort.key);
      sp.set("dir", sort.dir);
    }
    try {
      setData(await api<Resp>(`/api/v1/materials?${sp}`, { signal }));
      setError("");
    } catch (e) {
      if (!signal.aborted) setError(errText(e));
    }
  }, [f, sort]);

  useEffect(() => {
    api<{ user: { role: string; label_print_enabled?: boolean } }>("/api/v1/auth/me").then(
      (d) => {
        setIsAdmin(d.user.role === "admin");
        setCanPrint(!!d.user.label_print_enabled);
      },
      () => {}
    );
  }, []);
  useEffect(() => {
    const controller = new AbortController();
    const t = setTimeout(() => load(controller.signal), 200);
    return () => { clearTimeout(t); controller.abort(); };
  }, [load, refresh]);

  const upd = (k: string) => (e: React.ChangeEvent<HTMLInputElement>) => setF({ ...f, [k]: e.target.value, page: 1 });
  const pick = (k: string) => (v: string) => setF({ ...f, [k]: v, page: 1 });
  const th = (k: string, label: string) => <SortTh k={k} label={label} sort={sort} onSort={(x) => { setSort(x); setF({ ...f, page: 1 }); }} />;
  const pages = data ? Math.max(1, Math.ceil(data.total / data.page_size)) : 1;

  const visibleIds = (data?.items ?? []).map((m) => m.id);
  const selectedIds = visibleIds.filter((id) => selected.has(id));
  const allChecked = visibleIds.length > 0 && visibleIds.every((id) => selected.has(id));

  function toggleRow(id: number) {
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  async function changeUsage(m: Item, action: "mark" | "restore") {
    const label = parseMaterialDisplayName(m.item_name).short || m.item_name;
    if (!isAdmin && !window.confirm(`确认申请将「${label}」标记为已用完？管理员批准前仍会显示。`)) return;
    setBusy(m.id);
    setError("");
    try {
      const result = await api<{ pending: boolean; done: number }>(`/api/v1/materials/${m.id}/usage`, {
        method: "POST", body: JSON.stringify({ action, confirmed: true }),
      });
      setNotice(result.done ? result.pending ? "已提交申请，等待管理员批准。" : action === "restore" ? "已恢复显示。" : "已标记为已用完。" : "该记录状态已变化，请查看刷新后的列表。");
      setRefresh(v => v + 1);
    } catch (e) { setError(errText(e)); }
    finally { setBusy(null); }
  }

  return (
    <>
      <div style={{ display: "flex", alignItems: "baseline", gap: 12, marginBottom: 12, flexWrap: "wrap" }}>
        <h1 style={{ margin: 0 }}>部门物料</h1>
        {data && (
          <span className="muted" style={{ fontSize: 13 }}>
            部门：{data.departments.join("、") || "未设置"}
            {data.last_import && <> · 更新：{new Date(data.last_import.created_at).toLocaleString("zh-CN")}（{data.last_import.accepted_count} 条）</>}
          </span>
        )}
        <span className="spacer" style={{ flex: 1 }} />
        {isAdmin && <Link href="/admin/materials" style={{ fontSize: 13 }}>已用完审批（{data?.pending_count ?? 0}）</Link>}
        {isAdmin && <button onClick={() => setShowImport(!showImport)}>导入采购导出</button>}
      </div>

      <div className="toolbar">
        <label className="field">
          搜索
          <input style={{ width: 220 }} placeholder="名称 / 货号 / 物料编码 / 项目" value={f.q} onChange={upd("q")} />
        </label>
        <label className="field">
          品牌
          <Combobox value={f.brand} allowEmpty options={data?.facets.brand ?? []} onChange={pick("brand")} />
        </label>
        <label className="field">
          请购人
          <Combobox value={f.requester} allowEmpty options={data?.facets.requester ?? []} onChange={pick("requester")} style={{ minWidth: 100 }} />
        </label>
        <label className="field">
          小类
          <Combobox value={f.category} allowEmpty options={data?.facets.category ?? []} onChange={pick("category")} />
        </label>
        <label className="field">
          状态
          <Combobox value={f.status} allowEmpty options={data?.facets.status ?? []} onChange={pick("status")} style={{ minWidth: 96 }} />
        </label>
        <label className="field">
          收货
          <Combobox value={f.receipt} allowEmpty options={data?.facets.receipt ?? []} onChange={pick("receipt")} style={{ minWidth: 100 }} />
        </label>
        <label className="check" style={{ paddingBottom: 4 }}>
          <input type="checkbox" checked={f.used_up === "1"}
            onChange={(e) => { setF(prev => ({ ...prev, used_up: e.target.checked ? "1" : "", brand: "", requester: "", category: "", status: "", receipt: "", page: 1 })); setNotice(""); }} />
          仅已用完
        </label>
      </div>

      {showImport && (
        <ImportBox
          endpoint="/api/v1/materials/import"
          hint="上传采购系统导出的 .xlsx 或 .csv。新增采购记录、更新已有采购信息，保留已用完标记及待审批申请；不会删除旧记录。"
          confirmText="确认增量更新"
          onDone={() => { setShowImport(false); setRefresh(v => v + 1); }}
          renderPreview={(d) => (
            <p>解析到 {String(d.total)} 条采购记录，将按采购单编码和物料编码匹配，新增或更新；已用完标记和待审批申请保持不变。</p>
          )}
        />
      )}
      {error && <div className="error">{error}</div>}
      {notice && <p role="status" className="notice">{notice}</p>}

      {selectedIds.length > 0 && (
        <div className="selbar">
          <span>已选 <strong>{selectedIds.length}</strong> 条物料</span>
          {canPrint && (
            <Link className="button btn-xs qr" href={`/label-print?source=materials&ids=${selectedIds.join(",")}`}>
              ▦ 去打印台批量打标签 →
            </Link>
          )}
          <button className="link" onClick={() => setSelected(new Set())}>清空</button>
        </div>
      )}

      <div className="table-wrap">
        <table className="table-compact">
          <thead>
            <tr>
              <th style={{ width: 28 }}>
                <input
                  type="checkbox"
                  aria-label="全选当前页"
                  style={{ minHeight: 0 }}
                  checked={allChecked}
                  onChange={() => setSelected(allChecked ? new Set() : new Set(visibleIds))}
                />
              </th>
              {th("requested_on", "请购日期")}{th("item_name", "名称")}{th("brand", "品牌")}{th("spec_model", "规格型号")}
              {th("quantity", "数量")}{th("minor_category", "小类")}{th("requester", "请购人")}
              {th("receipt_status", "收货")}{th("material_code", "物料编码")}
              <th style={{ width: 170 }}>操作</th>
            </tr>
          </thead>
          <tbody>
            {data?.items.map((m) => {
              const parsed = parseMaterialDisplayName(m.item_name);
              const titleText = [m.item_name, m.remarks && `备注：${m.remarks}`, m.project_code && `项目：${m.project_code}`].filter(Boolean).join("\n");
              return (
                <tr key={m.id}>
                  <td>
                    <input
                      type="checkbox"
                      aria-label={`选择 ${parsed.short}`}
                      style={{ minHeight: 0 }}
                      checked={selected.has(m.id)}
                      onChange={() => toggleRow(m.id)}
                    />
                  </td>
                  <td className="nw">{m.requested_on}</td>
                  <td>
                    <span className="cell-trunc" title={titleText}>
                      {m.status !== "启用" && <span className="flag" style={{ marginRight: 6 }}>{m.status}</span>}
                      {parsed.short || m.item_name}
                    </span>
                  </td>
                  <td><span className="cell-trunc sm" title={m.brand}>{m.brand}</span></td>
                  <td><span className="cell-trunc md mono" title={m.spec_model}>{m.spec_model}</span></td>
                  <td className="num nw">{num(m.quantity)} {m.unit}</td>
                  <td><span className="cell-trunc sm" title={m.minor_category}>{m.minor_category}</span></td>
                  <td className="nw">{m.requester}</td>
                  <td className="nw" title={m.last_received_on ? `最近到货：${m.last_received_on}` : undefined}>
                    {m.receipt_status}
                  </td>
                  <td className="mono nw">{m.material_code}</td>
                  <td className="actions">
                    <div className="row-actions">
                      {canPrint && (
                        <button
                          type="button"
                          className="btn-xs qr"
                          onClick={() => setQuickPrint({
                            kind: "material",
                            id: m.id,
                            rawName: m.item_name,
                            brand: m.brand,
                            spec: m.spec_model,
                            code: m.material_code,
                          })}
                        >
                          ▦ 打标签
                        </button>
                      )}
                      <Link className="button btn-xs" href={`/reagents?from_material=${m.id}`}>入库</Link>
                      {m.used_up_requested_at && !m.is_used_up ? (
                        <span className="muted" style={{ fontSize: 12 }}>待批</span>
                      ) : m.is_used_up ? (
                        isAdmin && (
                          <button type="button" className="btn-xs ghost" disabled={busy !== null} onClick={() => changeUsage(m, "restore")}>
                            恢复
                          </button>
                        )
                      ) : (
                        (isAdmin || !m.used_up_requested_at) && (
                          <button type="button" className="btn-xs ghost" disabled={busy !== null} onClick={() => changeUsage(m, "mark")}>
                            {isAdmin ? "用完" : "申用完"}
                          </button>
                        )
                      )}
                    </div>
                  </td>
                </tr>
              );
            })}
            {data && !data.items.length && (
              <tr><td colSpan={11} className="muted">没有符合条件的记录</td></tr>
            )}
          </tbody>
        </table>
      </div>
      {data && (
        <div className="pager">
          <button disabled={data.page <= 1} onClick={() => setF({ ...f, page: data.page - 1 })}>上一页</button>
          <span className="muted">第 {data.page} / {pages} 页，共 {data.total} 条</span>
          <button disabled={data.page >= pages} onClick={() => setF({ ...f, page: data.page + 1 })}>下一页</button>
        </div>
      )}

      {quickPrint && <QuickPrintDialog target={quickPrint} onClose={() => setQuickPrint(null)} />}
    </>
  );
}
