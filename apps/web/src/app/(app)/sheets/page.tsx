"use client";

import Link from "next/link";
import { useRouter } from "next/navigation";
import { useEffect, useMemo, useState } from "react";
import { api, errText } from "@/lib/client";
import type { SheetMeta, SheetVisibility } from "@/lib/sheets";
import { ColumnEditor, fromDraftColumns, VISIBILITY_LABEL, type DraftColumn } from "./ColumnEditor";

const DEFAULT_COLUMNS: DraftColumn[] = [
  { name: "名称", type: "text", optionsText: "" },
  { name: "状态", type: "select", optionsText: "待处理，进行中，已完成" },
  { name: "日期", type: "date", optionsText: "" },
  { name: "备注", type: "text", optionsText: "" },
];

const TEMP_MARKER = "[临时视图]";
const TEMP_SAMPLE_COLUMNS: DraftColumn[] = [
  { name: "样品名", type: "text", optionsText: "" },
  { name: "浓度(ng/µL)", type: "number", optionsText: "" },
  { name: "体积(µL)", type: "number", optionsText: "" },
  { name: "总量", type: "text", optionsText: "" },
  { name: "项目号", type: "text", optionsText: "" },
  { name: "备注", type: "text", optionsText: "" },
];

type TabKey = "all" | "mine" | "shared" | "temp";

function fmtTime(iso: string) {
  const d = new Date(iso);
  if (isNaN(d.getTime())) return "";
  return d.toLocaleString("zh-CN", { hour12: false, month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit" });
}

export default function SheetsListPage() {
  const router = useRouter();
  const [items, setItems] = useState<SheetMeta[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [tab, setTab] = useState<TabKey>("all");
  const [q, setQ] = useState("");
  const [meId, setMeId] = useState<number | null>(null);

  // 新建表格弹窗
  const [showCreate, setShowCreate] = useState(false);
  const [newName, setNewName] = useState("");
  const [newDesc, setNewDesc] = useState("");
  const [newVis, setNewVis] = useState<SheetVisibility>("private");
  const [newCols, setNewCols] = useState<DraftColumn[]>(DEFAULT_COLUMNS);
  const [submitting, setSubmitting] = useState(false);
  const [dialogErr, setDialogErr] = useState("");

  // 导入建表弹窗
  const [showImport, setShowImport] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importName, setImportName] = useState("");
  const [importVis, setImportVis] = useState<SheetVisibility>("private");
  const [importing, setImporting] = useState(false);
  const [importErr, setImportErr] = useState("");
  const [creatingTemp, setCreatingTemp] = useState(false);

  useEffect(() => {
    let active = true;
    Promise.all([
      api<{ items: SheetMeta[] }>("/api/v1/sheets"),
      api<{ user: { id: number } }>("/api/v1/auth/me"),
    ])
      .then(([listRes, meRes]) => {
        if (!active) return;
        setItems(listRes.items);
        setMeId(meRes.user.id);
      })
      .catch((e) => {
        if (active) setError(errText(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, []);

  useEffect(() => {
    if (!showCreate && !showImport) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (showCreate && !submitting) setShowCreate(false);
      if (showImport && !importing) setShowImport(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [showCreate, submitting, showImport, importing]);

  const filtered = useMemo(() => {
    const kw = q.trim().toLowerCase();
    return items.filter((item) => {
      if (tab === "mine" && meId !== null && item.owner_id !== meId) return false;
      if (tab === "shared" && item.visibility === "private") return false;
      if (tab === "temp" && !item.description.startsWith(TEMP_MARKER)) return false;
      if (kw && !`${item.name} ${item.description} ${item.owner_name}`.toLowerCase().includes(kw)) return false;
      return true;
    });
  }, [items, tab, q, meId]);

  async function handleCreateTemp() {
    setError("");
    setCreatingTemp(true);
    try {
      const today = new Date().toLocaleDateString("sv-SE").slice(5);
      const res = await api<{ item: SheetMeta }>("/api/v1/sheets", {
        method: "POST",
        body: JSON.stringify({
          name: `临时测样 ${today}`,
          description: `${TEMP_MARKER} 支持多行粘贴、自动算总量、勾选直接存入冰箱或打印标签`,
          visibility: "private",
          columns: fromDraftColumns(TEMP_SAMPLE_COLUMNS),
        }),
      });
      router.push(`/sheets/${res.item.id}`);
    } catch (e) {
      setError(errText(e));
      setCreatingTemp(false);
    }
  }

  async function handleCreate(e: React.FormEvent) {
    e.preventDefault();
    setDialogErr("");
    setSubmitting(true);
    try {
      const res = await api<{ item: SheetMeta }>("/api/v1/sheets", {
        method: "POST",
        body: JSON.stringify({
          name: newName,
          description: newDesc,
          visibility: newVis,
          columns: fromDraftColumns(newCols),
        }),
      });
      setShowCreate(false);
      router.push(`/sheets/${res.item.id}`);
    } catch (e) {
      setDialogErr(errText(e));
    } finally {
      setSubmitting(false);
    }
  }

  async function handleImportCreate(e: React.FormEvent) {
    e.preventDefault();
    if (!importFile) {
      setImportErr("请选择 .xlsx 或 .csv 文件");
      return;
    }
    setImportErr("");
    setImporting(true);
    try {
      const form = new FormData();
      form.append("file", importFile);
      form.append("visibility", importVis);
      if (importName.trim()) form.append("name", importName.trim());
      const res = await api<{ item: SheetMeta }>("/api/v1/sheets/import", {
        method: "POST",
        body: form,
      });
      setShowImport(false);
      router.push(`/sheets/${res.item.id}`);
    } catch (e) {
      setImportErr(errText(e));
    } finally {
      setImporting(false);
    }
  }

  async function handleDelete(item: SheetMeta) {
    if (!window.confirm(`确定删除表格「${item.name}」及其全部 ${item.row_count ?? 0} 行数据？此操作不可恢复。`)) return;
    try {
      await api(`/api/v1/sheets/${item.id}`, { method: "DELETE" });
      setItems((prev) => prev.filter((x) => x.id !== item.id));
    } catch (e) {
      setError(errText(e));
    }
  }

  const mineCount = meId === null ? 0 : items.filter((i) => i.owner_id === meId).length;
  const sharedCount = items.filter((i) => i.visibility !== "private").length;
  const tempCount = items.filter((i) => i.description.startsWith(TEMP_MARKER)).length;

  return (
    <>
      <h1>在线表格</h1>
      <div className="tabs">
        <button type="button" className={tab === "all" ? "active" : ""} onClick={() => setTab("all")}>
          全部<span className="count">{items.length}</span>
        </button>
        <button type="button" className={tab === "mine" ? "active" : ""} onClick={() => setTab("mine")}>
          我创建的<span className="count">{mineCount}</span>
        </button>
        <button type="button" className={tab === "shared" ? "active" : ""} onClick={() => setTab("shared")}>
          全员共享<span className="count">{sharedCount}</span>
        </button>
        <button type="button" className={tab === "temp" ? "active" : ""} onClick={() => setTab("temp")}>
          临时测样<span className="count">{tempCount}</span>
        </button>
      </div>

      <div className="toolbar">
        <input
          type="search"
          placeholder="搜索表名、说明或创建人…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          style={{ minWidth: 240 }}
        />
        <span className="spacer" />
        <button type="button" disabled={creatingTemp} onClick={handleCreateTemp}>
          {creatingTemp ? "创建中…" : "+ 临时测样视图"}
        </button>
        <button
          type="button"
          onClick={() => {
            setImportFile(null);
            setImportName("");
            setImportVis("private");
            setImportErr("");
            setShowImport(true);
          }}
        >
          从 Excel/CSV 导入建表
        </button>
        <button
          type="button"
          className="primary"
          onClick={() => {
            setNewName("");
            setNewDesc("");
            setNewVis("private");
            setNewCols(DEFAULT_COLUMNS);
            setDialogErr("");
            setShowCreate(true);
          }}
        >
          + 新建表格
        </button>
      </div>

      {error && <p className="error">{error}</p>}

      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>表格名称</th>
              <th>权限</th>
              <th className="nw">列 / 行</th>
              <th className="nw">创建人</th>
              <th className="nw">最近更新</th>
              <th className="nw">操作</th>
            </tr>
          </thead>
          <tbody>
            {loading ? (
              <tr><td colSpan={6} className="muted">加载中…</td></tr>
            ) : filtered.length === 0 ? (
              <tr><td colSpan={6} className="muted">暂无符合条件的表格，点击右上角新建或导入。</td></tr>
            ) : (
              filtered.map((item) => (
                <tr key={item.id}>
                  <td>
                    <Link href={`/sheets/${item.id}`} style={{ fontWeight: 600 }}>{item.name}</Link>
                    {item.description && <div className="muted" style={{ fontSize: 12 }}>{item.description}</div>}
                  </td>
                  <td className="nw">
                    <span className={`sheet-vis sheet-vis-${item.visibility}`}>{VISIBILITY_LABEL[item.visibility]}</span>
                  </td>
                  <td className="nw muted">{item.columns.length} 列 · {item.row_count ?? 0} 行</td>
                  <td className="nw">{item.owner_name}</td>
                  <td className="nw muted">{fmtTime(item.updated_at)}</td>
                  <td className="actions">
                    <Link href={`/sheets/${item.id}`} style={{ marginRight: 10 }}>打开</Link>
                    {item.can_manage && (
                      <button type="button" className="link danger" onClick={() => handleDelete(item)}>删除</button>
                    )}
                  </td>
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      {/* 新建表格弹窗 */}
      {showCreate && (
        <div className="dialog-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !submitting) setShowCreate(false); }}>
          <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="create-sheet-title">
            <h2 id="create-sheet-title">新建在线表格</h2>
            <form onSubmit={handleCreate}>
              <div className="form-grid">
                <label className="field">
                  表格名称 *
                  <input type="text" required maxLength={80} value={newName} onChange={(e) => setNewName(e.target.value)} placeholder="例如：质粒编号表" />
                </label>
                <label className="field">
                  可见性与权限
                  <select value={newVis} onChange={(e) => setNewVis(e.target.value as SheetVisibility)}>
                    <option value="private">仅自己可见</option>
                    <option value="shared_read">全员只读（仅自己/管理员可改）</option>
                    <option value="shared_edit">全员可编辑（同事均可录改行）</option>
                  </select>
                </label>
                <label className="field wide">
                  说明（可选）
                  <input type="text" maxLength={500} value={newDesc} onChange={(e) => setNewDesc(e.target.value)} placeholder="简述用途或填写规范" />
                </label>
              </div>

              <ColumnEditor columns={newCols} onChange={setNewCols} />
              {dialogErr && <p className="error">{dialogErr}</p>}

              <div className="dialog-actions">
                <button type="button" onClick={() => setShowCreate(false)}>取消</button>
                <button type="submit" className="primary" disabled={submitting}>{submitting ? "创建中…" : "创建并打开"}</button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 导入建表弹窗 */}
      {showImport && (
        <div className="dialog-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !importing) setShowImport(false); }}>
          <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="import-sheet-title">
            <h2 id="import-sheet-title">从 Excel / CSV 导入建表</h2>
            <p className="muted" style={{ fontSize: 13 }}>
              默认取第一个工作表，第一行作为列名，自动识别文本、数字、日期和复选框类型；建表后可随时在「列与设置」里调整列类型。
            </p>
            <form onSubmit={handleImportCreate}>
              <div className="form-grid">
                <label className="field wide">
                  选择文件（.xlsx 或 .csv）*
                  <input
                    type="file"
                    accept=".xlsx,.csv"
                    required
                    onChange={(e) => {
                      const f = e.target.files?.[0] ?? null;
                      setImportFile(f);
                      if (f && !importName) setImportName(f.name.replace(/\.(xlsx|csv)$/i, ""));
                    }}
                  />
                </label>
                <label className="field">
                  表格名称（留空则用文件名）
                  <input type="text" maxLength={80} value={importName} onChange={(e) => setImportName(e.target.value)} />
                </label>
                <label className="field">
                  可见性与权限
                  <select value={importVis} onChange={(e) => setImportVis(e.target.value as SheetVisibility)}>
                    <option value="private">仅自己可见</option>
                    <option value="shared_read">全员只读</option>
                    <option value="shared_edit">全员可编辑</option>
                  </select>
                </label>
              </div>
              {importErr && <p className="error">{importErr}</p>}
              <div className="dialog-actions">
                <button type="button" onClick={() => setShowImport(false)}>取消</button>
                <button type="submit" className="primary" disabled={importing}>{importing ? "导入中…" : "导入并打开"}</button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}
