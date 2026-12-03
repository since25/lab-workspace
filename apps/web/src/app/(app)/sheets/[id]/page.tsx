"use client";

import Link from "next/link";
import { useParams, useRouter } from "next/navigation";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, download, errText } from "@/lib/client";
import type { SheetColumn, SheetMeta, SheetRow, SheetVisibility } from "@/lib/sheets";
import { CONTAINER_WORD, KIND_LABELS, tempLabel } from "@/lib/freezer";
import Combobox from "../../Combobox";
import RackSlotPicker from "../../freezer/RackSlotPicker";
import { type Container, type ContainerForm, EMPTY_CONTAINER, type Freezer, containerLabel, hasLayout } from "../../freezer/types";
import { ColumnEditor, fromDraftColumns, toDraftColumns, VISIBILITY_LABEL, type DraftColumn } from "../ColumnEditor";

interface ConflictState {
  rowId: number;
  colKey: string;
  attemptedValue: unknown;
  latest: SheetRow;
}

function toInputText(col: SheetColumn, val: unknown): string {
  if (val === null || val === undefined) return "";
  if (col.type === "checkbox") {
    if (typeof val === "boolean") return val ? "true" : "false";
    return String(val) === "true" ? "true" : "false";
  }
  return String(val);
}

function formatTotalAmount(concRaw: unknown, volRaw: unknown): string | null {
  const c = Number(concRaw);
  const v = Number(volRaw);
  if (concRaw === "" || concRaw === null || concRaw === undefined || volRaw === "" || volRaw === null || volRaw === undefined) return null;
  if (!Number.isFinite(c) || !Number.isFinite(v) || c < 0 || v < 0) return null;
  const ng = c * v;
  return ng >= 1000 ? `${(ng / 1000).toFixed(2)} µg` : `${Math.round(ng)} ng`;
}

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? "" : String(v);
  return /[",\r\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
}

function compareCells(col: SheetColumn, a: unknown, b: unknown): number {
  const emptyA = a === null || a === undefined || a === "";
  const emptyB = b === null || b === undefined || b === "";
  if (emptyA && emptyB) return 0;
  if (emptyA) return 1;
  if (emptyB) return -1;
  if (col.type === "number") return Number(a) - Number(b);
  if (col.type === "checkbox") return Number(Boolean(a)) - Number(Boolean(b));
  if (col.type === "date") return String(a).localeCompare(String(b));
  return String(a).localeCompare(String(b), "zh-CN", { numeric: true });
}

export default function SheetDetailPage() {
  const params = useParams<{ id: string }>();
  const router = useRouter();
  const sheetId = Number(params.id);

  const [sheet, setSheet] = useState<SheetMeta | null>(null);
  const [rows, setRows] = useState<SheetRow[]>([]);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [saveState, setSaveState] = useState<"idle" | "saving" | "saved" | "error">("idle");

  // 本地单元格草稿（仅在编辑中存在，key = `${rowId}:${colKey}`）
  const [drafts, setDrafts] = useState<Record<string, string>>({});
  const [conflict, setConflict] = useState<ConflictState | null>(null);

  // 按行追踪最新 version/data 并串行化同行 PATCH，避免连续编辑同行不同列时误报 409
  const rowVersionRef = useRef<Map<number, number>>(new Map());
  const rowDataRef = useRef<Map<number, Record<string, unknown>>>(new Map());
  const rowQueueRef = useRef<Map<number, Promise<void>>>(new Map());
  // Esc 取消编辑标记，阻止同步 blur 把草稿提交出去
  const cancellingCellRef = useRef<string | null>(null);
  const draftsRef = useRef<Record<string, string>>({});

  useEffect(() => {
    draftsRef.current = drafts;
  }, [drafts]);

  // 搜索、按列筛选、排序
  const [q, setQ] = useState("");
  const [showFilters, setShowFilters] = useState(false);
  const [colFilters, setColFilters] = useState<Record<string, string>>({});
  const [sortCol, setSortCol] = useState<string | null>(null);
  const [sortDir, setSortDir] = useState<"asc" | "desc">("asc");

  // 列与设置弹窗
  const [showSettings, setShowSettings] = useState(false);
  const [editName, setEditName] = useState("");
  const [editDesc, setEditDesc] = useState("");
  const [editVis, setEditVis] = useState<SheetVisibility>("private");
  const [editCols, setEditCols] = useState<DraftColumn[]>([]);
  const [savingSettings, setSavingSettings] = useState(false);
  const [settingsErr, setSettingsErr] = useState("");

  // 导入追加弹窗
  const [showImport, setShowImport] = useState(false);
  const [importFile, setImportFile] = useState<File | null>(null);
  const [importing, setImporting] = useState(false);
  const [importErr, setImportErr] = useState("");

  // 勾选行与闭环操作（批量存入冰箱 / 一键打印标签）
  const [selectedIds, setSelectedIds] = useState<Set<number>>(new Set());
  const [storeOpen, setStoreOpen] = useState(false);
  const [storedIds, setStoredIds] = useState<number[] | null>(null);
  const [printingBatch, setPrintingBatch] = useState(false);

  const gridRef = useRef<HTMLTableElement | null>(null);

  const syncRowRefs = useCallback((list: SheetRow[]) => {
    const vMap = new Map<number, number>();
    const dMap = new Map<number, Record<string, unknown>>();
    for (const r of list) {
      vMap.set(r.id, r.version);
      dMap.set(r.id, r.data);
    }
    rowVersionRef.current = vMap;
    rowDataRef.current = dMap;
  }, []);

  async function refresh() {
    setLoading(true);
    setError("");
    try {
      const res = await api<{ sheet: SheetMeta; rows: SheetRow[] }>(`/api/v1/sheets/${sheetId}`);
      setSheet(res.sheet);
      setRows(res.rows);
      syncRowRefs(res.rows);
      setDrafts({});
      setSelectedIds(new Set());
      setConflict(null);
    } catch (e) {
      setError(errText(e));
    } finally {
      setLoading(false);
    }
  }

  useEffect(() => {
    if (!Number.isInteger(sheetId) || sheetId <= 0) return;
    let active = true;
    api<{ sheet: SheetMeta; rows: SheetRow[] }>(`/api/v1/sheets/${sheetId}`)
      .then((res) => {
        if (!active) return;
        setSheet(res.sheet);
        setRows(res.rows);
        syncRowRefs(res.rows);
        setDrafts({});
        setConflict(null);
      })
      .catch((e) => {
        if (active) setError(errText(e));
      })
      .finally(() => {
        if (active) setLoading(false);
      });
    return () => { active = false; };
  }, [sheetId, syncRowRefs]);

  // Esc 关闭已打开弹窗（提交中除外）
  useEffect(() => {
    if (!showSettings && !showImport) return;
    const onKey = (e: KeyboardEvent) => {
      if (e.key !== "Escape") return;
      if (showSettings && !savingSettings) setShowSettings(false);
      if (showImport && !importing) setShowImport(false);
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [showSettings, savingSettings, showImport, importing]);

  const visibleRows = useMemo(() => {
    if (!sheet) return [];
    const kw = q.trim().toLowerCase();
    const activeFilters = Object.entries(colFilters).filter(([, v]) => typeof v === "string" && v.trim() !== "");

    const list = rows.filter((r) => {
      if (kw) {
        const hit = sheet.columns.some((c) => {
          const v = r.data[c.key];
          if (c.type === "checkbox") return (v ? "是" : "否").includes(kw);
          return String(v ?? "").toLowerCase().includes(kw);
        });
        if (!hit) return false;
      }
      for (const [colKey, fv] of activeFilters) {
        const col = sheet.columns.find((c) => c.key === colKey);
        if (!col) continue;
        const val = r.data[colKey];
        if (col.type === "checkbox") {
          if (fv === "true" && !val) return false;
          if (fv === "false" && Boolean(val)) return false;
        } else if (col.type === "select") {
          if (String(val ?? "") !== fv) return false;
        } else {
          if (!String(val ?? "").toLowerCase().includes(fv.trim().toLowerCase())) return false;
        }
      }
      return true;
    });

    if (sortCol) {
      const col = sheet.columns.find((c) => c.key === sortCol);
      if (col) {
        return [...list].sort((a, b) => {
          const cmp = compareCells(col, a.data[col.key], b.data[col.key]);
          return sortDir === "asc" ? cmp : -cmp;
        });
      }
    }
    return list;
  }, [sheet, rows, q, colFilters, sortCol, sortDir]);

  function toggleSort(colKey: string) {
    if (sortCol !== colKey) {
      setSortCol(colKey);
      setSortDir("asc");
    } else if (sortDir === "asc") {
      setSortDir("desc");
    } else {
      setSortCol(null);
    }
  }

  function focusCell(rIdx: number, cIdx: number) {
    if (!gridRef.current) return;
    const el = gridRef.current.querySelector<HTMLElement>(`[data-cell="${rIdx}:${cIdx}"]`);
    if (el) el.focus();
  }

  function clearDraft(cellKey: string) {
    setDrafts((d) => {
      if (!(cellKey in d)) return d;
      const copy = { ...d };
      delete copy[cellKey];
      return copy;
    });
  }

  // 测样闭环列识别（按列名匹配）
  const colsByRole = useMemo(() => {
    const cols = sheet?.columns ?? [];
    const find = (re: RegExp) => cols.find((c) => re.test(c.name));
    return {
      name: find(/样品|名称/) ?? cols[0],
      conc: find(/浓度/),
      vol: find(/体积/),
      total: find(/总量/),
      project: find(/项目/),
      sampleType: find(/类型/),
      remark: find(/备注/),
    };
  }, [sheet]);

  function toggleRow(id: number) {
    setSelectedIds((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  const visibleSelected = useMemo(
    () => visibleRows.filter((r) => selectedIds.has(r.id)),
    [visibleRows, selectedIds]
  );
  const allVisibleSelected = visibleRows.length > 0 && visibleRows.every((r) => selectedIds.has(r.id));

  function buildSampleFromRow(row: SheetRow) {
    const d = row.data;
    const name = colsByRole.name ? String(d[colsByRole.name.key] ?? "").trim() : "";
    const conc = colsByRole.conc ? String(d[colsByRole.conc.key] ?? "").trim() : "";
    const vol = colsByRole.vol ? String(d[colsByRole.vol.key] ?? "").trim() : "";
    const total = colsByRole.total ? String(d[colsByRole.total.key] ?? "").trim() : "";
    const rawRemark = colsByRole.remark ? String(d[colsByRole.remark.key] ?? "").trim() : "";
    const remarks = [
      conc ? `${conc}ng/µL` : "",
      vol ? `${vol}µL` : "",
      total ? `总量 ${total}` : "",
      rawRemark,
    ]
      .filter(Boolean)
      .join(", ");
    return {
      name,
      project_no: colsByRole.project ? String(d[colsByRole.project.key] ?? "").trim() : "",
      sample_type: colsByRole.sampleType ? String(d[colsByRole.sampleType.key] ?? "").trim() : "",
      remarks,
    };
  }

  async function handlePrintSelected() {
    if (!sheet || !visibleSelected.length) return;
    setError("");
    setPrintingBatch(true);
    try {
      const cols = sheet.columns;
      const lines = [
        cols.map((c) => csvCell(c.name)).join(","),
        ...visibleSelected.map((r) =>
          cols
            .map((c) => {
              const v = r.data[c.key];
              if (c.type === "checkbox") return csvCell(v ? "是" : "");
              return csvCell(v);
            })
            .join(",")
        ),
      ];
      const batchName = `${sheet.name}-${new Date().toISOString().slice(11, 16)}`;
      const res = await api<{ batch: { id: number } }>("/api/v1/label-print/custom-batches", {
        method: "POST",
        body: JSON.stringify({ batch_name: batchName, csv_text: lines.join("\n") }),
      });
      router.push(`/label-print?source=custom&batch_id=${res.batch.id}`);
    } catch (e) {
      setError(errText(e));
      setPrintingBatch(false);
    }
  }

  // 按行串行保存单元格，读取最新的 rowVersionRef / rowDataRef，避免连续编辑同行多列误报 409
  function enqueueSaveCell(rowId: number, col: SheetColumn, nextValue: unknown, force = false, skipAutoTotal = false) {
    const prev = rowQueueRef.current.get(rowId) ?? Promise.resolve();
    const task = prev.then(async () => {
      const cellKey = `${rowId}:${col.key}`;
      const latestData = rowDataRef.current.get(rowId) ?? {};
      const prevValue = latestData[col.key];
      const currentVersion = rowVersionRef.current.get(rowId);

      if (!force && toInputText(col, prevValue) === toInputText(col, nextValue)) {
        clearDraft(cellKey);
        return;
      }

      setSaveState("saving");
      setError("");
      try {
        const res = await api<{ row: SheetRow }>(`/api/v1/sheets/${sheetId}/rows/${rowId}`, {
          method: "PATCH",
          body: JSON.stringify({
            data: { [col.key]: nextValue },
            version: currentVersion,
            force,
          }),
        });
        rowVersionRef.current.set(rowId, res.row.version);
        rowDataRef.current.set(rowId, res.row.data);
        setRows((list) => list.map((r) => (r.id === rowId ? res.row : r)));
        clearDraft(cellKey);
        setConflict((c) => (c && c.rowId === rowId ? null : c));
        setSaveState("saved");

        if (
          !skipAutoTotal &&
          colsByRole.total &&
          colsByRole.conc &&
          colsByRole.vol &&
          (col.key === colsByRole.conc.key || col.key === colsByRole.vol.key) &&
          col.key !== colsByRole.total.key
        ) {
          const totalStr = formatTotalAmount(res.row.data[colsByRole.conc.key], res.row.data[colsByRole.vol.key]);
          if (totalStr !== null) {
            enqueueSaveCell(rowId, colsByRole.total, totalStr, false, true);
          }
        }
      } catch (e) {
        const err = e as Error & { status?: number; data?: { conflict?: boolean; latest?: SheetRow } };
        if (err.status === 409 && err.data?.conflict && err.data.latest) {
          setConflict({
            rowId,
            colKey: col.key,
            attemptedValue: nextValue,
            latest: err.data.latest,
          });
          setSaveState("error");
        } else {
          setError(errText(e));
          setSaveState("error");
        }
      }
    });
    rowQueueRef.current.set(rowId, task.catch(() => {}));
  }

  async function handleCellPaste(e: React.ClipboardEvent<HTMLInputElement>, rIdx: number, cIdx: number) {
    if (!sheet || !sheet.can_edit) return;
    const raw = e.clipboardData.getData("text");
    if (!raw || (!raw.includes("\n") && !raw.includes("\t"))) return;
    e.preventDefault();
    const lines = raw
      .replace(/\r\n/g, "\n")
      .split("\n")
      .filter((l) => l.trim() !== "");
    if (!lines.length) return;

    const toCreate: Record<string, unknown>[] = [];
    for (let i = 0; i < lines.length; i++) {
      const cells = lines[i].split("\t");
      const targetIdx = rIdx + i;
      if (targetIdx < visibleRows.length) {
        const row = visibleRows[targetIdx];
        for (let j = 0; j < cells.length; j++) {
          const col = sheet.columns[cIdx + j];
          if (!col || col.type === "checkbox") continue;
          const cellKey = `${row.id}:${col.key}`;
          clearDraft(cellKey);
          enqueueSaveCell(row.id, col, cells[j].trim());
        }
      } else {
        const data: Record<string, unknown> = {};
        for (let j = 0; j < cells.length; j++) {
          const col = sheet.columns[cIdx + j];
          if (!col || col.type === "checkbox") continue;
          data[col.key] = cells[j].trim();
        }
        if (colsByRole.conc && colsByRole.vol && colsByRole.total && data[colsByRole.total.key] === undefined) {
          const totalStr = formatTotalAmount(data[colsByRole.conc.key], data[colsByRole.vol.key]);
          if (totalStr !== null) data[colsByRole.total.key] = totalStr;
        }
        toCreate.push(data);
      }
    }

    if (toCreate.length) {
      setSaveState("saving");
      try {
        const res = await api<{ rows: SheetRow[] }>(`/api/v1/sheets/${sheetId}/rows`, {
          method: "POST",
          body: JSON.stringify({ rows: toCreate }),
        });
        for (const r of res.rows) {
          rowVersionRef.current.set(r.id, r.version);
          rowDataRef.current.set(r.id, r.data);
        }
        setRows((prev) => [...prev, ...res.rows]);
        setSaveState("saved");
      } catch (err) {
        setError(errText(err));
        setSaveState("error");
        return;
      }
    }
    setNotice(`已从剪贴板粘贴 ${lines.length} 行`);
  }

  async function addRow() {
    if (!sheet || !sheet.can_edit) return;
    setError("");
    setSaveState("saving");
    try {
      const res = await api<{ row: SheetRow }>(`/api/v1/sheets/${sheetId}/rows`, {
        method: "POST",
        body: JSON.stringify({ data: {} }),
      });
      rowVersionRef.current.set(res.row.id, res.row.version);
      rowDataRef.current.set(res.row.id, res.row.data);
      setRows((prev) => [...prev, res.row]);
      setSaveState("saved");
      setTimeout(() => {
        const el = gridRef.current?.querySelector<HTMLElement>(`[data-row-first="${res.row.id}"]`);
        if (el) el.focus();
      }, 30);
    } catch (e) {
      setError(errText(e));
      setSaveState("error");
    }
  }

  async function removeRow(row: SheetRow) {
    if (!sheet || !sheet.can_edit) return;
    const hasData = Object.values(row.data).some((v) => v !== null && v !== undefined && v !== "" && v !== false);
    if ((sheet.visibility === "shared_edit" || hasData) && !window.confirm("确定删除这一行数据？此操作不可恢复。")) {
      return;
    }
    setError("");
    try {
      await api(`/api/v1/sheets/${sheetId}/rows/${row.id}`, { method: "DELETE" });
      rowVersionRef.current.delete(row.id);
      rowDataRef.current.delete(row.id);
      setRows((prev) => prev.filter((r) => r.id !== row.id));
      setSelectedIds((prev) => {
        if (!prev.has(row.id)) return prev;
        const next = new Set(prev);
        next.delete(row.id);
        return next;
      });
      if (conflict?.rowId === row.id) setConflict(null);
    } catch (e) {
      setError(errText(e));
    }
  }

  function openSettings() {
    if (!sheet) return;
    setEditName(sheet.name);
    setEditDesc(sheet.description);
    setEditVis(sheet.visibility);
    setEditCols(toDraftColumns(sheet.columns));
    setSettingsErr("");
    setShowSettings(true);
  }

  async function saveSettings(e: React.FormEvent) {
    e.preventDefault();
    setSettingsErr("");
    setSavingSettings(true);
    try {
      const res = await api<{ sheet: SheetMeta }>(`/api/v1/sheets/${sheetId}`, {
        method: "PATCH",
        body: JSON.stringify({
          name: editName,
          description: editDesc,
          visibility: editVis,
          columns: fromDraftColumns(editCols),
        }),
      });
      setSheet(res.sheet);
      setShowSettings(false);
      setNotice("表格设置已更新");
    } catch (e) {
      setSettingsErr(errText(e));
    } finally {
      setSavingSettings(false);
    }
  }

  async function handleImportAppend(e: React.FormEvent) {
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
      const res = await api<{ imported: number; skipped: number; matched_cols: number; rows: SheetRow[]; columns?: SheetColumn[] }>(
        `/api/v1/sheets/${sheetId}/import`,
        { method: "POST", body: form }
      );
      for (const r of res.rows) {
        rowVersionRef.current.set(r.id, r.version);
        rowDataRef.current.set(r.id, r.data);
      }
      setRows((prev) => [...prev, ...res.rows]);
      if (res.columns) {
        setSheet((s) => (s ? { ...s, columns: res.columns! } : s));
      }
      setShowImport(false);
      setNotice(`已匹配 ${res.matched_cols} 列，新增 ${res.imported} 行${res.skipped ? `（跳过 ${res.skipped} 行格式不符）` : ""}`);
    } catch (e) {
      setImportErr(errText(e));
    } finally {
      setImporting(false);
    }
  }

  async function handleDeleteSheet() {
    if (!sheet) return;
    if (!window.confirm(`确定删除表格「${sheet.name}」及全部 ${rows.length} 行数据？此操作不可恢复。`)) return;
    try {
      await api(`/api/v1/sheets/${sheetId}`, { method: "DELETE" });
      router.push("/sheets");
    } catch (e) {
      setError(errText(e));
    }
  }

  function handleExport(format: "xlsx" | "csv") {
    if (!sheet) return;
    setError("");
    download(`/api/v1/sheets/${sheetId}/export?format=${format}`, `${sheet.name}.${format}`).catch((e) =>
      setError(errText(e))
    );
  }

  // 键盘导航：不在此处直接调用 saveCell，统一交由 focusCell 触发的 onBlur 提交（避免双发 PATCH）
  function handleCellKeyDown(
    e: React.KeyboardEvent<HTMLElement>,
    rIdx: number,
    cIdx: number,
    row: SheetRow,
    col: SheetColumn
  ) {
    const colCount = sheet?.columns.length ?? 0;
    const cellKey = `${row.id}:${col.key}`;

    if (e.key === "Escape") {
      e.preventDefault();
      cancellingCellRef.current = cellKey;
      clearDraft(cellKey);
      (e.currentTarget as HTMLElement).blur();
      return;
    }

    if (e.key === "Enter") {
      e.preventDefault();
      if (!e.shiftKey && rIdx === visibleRows.length - 1 && sheet?.can_edit) {
        (e.currentTarget as HTMLElement).blur();
        void addRow();
        return;
      }
      const nextR = e.shiftKey ? rIdx - 1 : rIdx + 1;
      if (nextR >= 0 && nextR < visibleRows.length) {
        focusCell(nextR, cIdx);
      } else {
        (e.currentTarget as HTMLElement).blur();
      }
      return;
    }

    // date 原生依赖 Tab / 上下键在年/月/日分段间切换，不拦截
    if (col.type === "date") return;

    if (e.key === "Tab") {
      e.preventDefault();
      let nextR = rIdx;
      let nextC = e.shiftKey ? cIdx - 1 : cIdx + 1;
      if (nextC >= colCount) {
        nextC = 0;
        nextR = rIdx + 1;
      } else if (nextC < 0) {
        nextC = colCount - 1;
        nextR = rIdx - 1;
      }
      if (nextR >= 0 && nextR < visibleRows.length) {
        focusCell(nextR, nextC);
      } else {
        (e.currentTarget as HTMLElement).blur();
      }
      return;
    }

    if ((e.key === "ArrowDown" || e.key === "ArrowUp") && col.type !== "select") {
      e.preventDefault();
      const nextR = e.key === "ArrowDown" ? rIdx + 1 : rIdx - 1;
      if (nextR >= 0 && nextR < visibleRows.length) focusCell(nextR, cIdx);
    }
  }

  if (loading) return <p className="muted">加载中…</p>;
  if (!sheet) {
    return (
      <div>
        <p className="error">{error || "未找到该表格"}</p>
        <Link href="/sheets">← 返回在线表格</Link>
      </div>
    );
  }

  const activeFilterCount = Object.values(colFilters).filter((v) => typeof v === "string" && v.trim() !== "").length;

  return (
    <>
      <div style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", marginBottom: 8 }}>
        <Link href="/sheets" className="muted" style={{ fontSize: 13 }}>← 在线表格</Link>
        <span className="muted">/</span>
        <h1 style={{ margin: 0 }}>{sheet.name}</h1>
        <span className={`sheet-vis sheet-vis-${sheet.visibility}`}>{VISIBILITY_LABEL[sheet.visibility]}</span>
        <span className="muted" style={{ fontSize: 12 }}>创建人：{sheet.owner_name}</span>
        <span style={{ marginLeft: "auto", fontSize: 12 }} className="muted">
          {saveState === "saving" ? "保存中…" : saveState === "saved" ? "已自动保存" : saveState === "error" ? "保存未完成" : `共 ${rows.length} 行`}
        </span>
      </div>
      {sheet.description && <p className="muted" style={{ marginBottom: 12, fontSize: 13 }}>{sheet.description}</p>}

      {/* 并发冲突提醒条 */}
      {conflict && (
        <div className="notice warn" style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <span>
            编辑冲突：该行刚被 <strong>{conflict.latest.updated_by_name || "其他成员"}</strong> 更新（版本 v{conflict.latest.version}）。
          </span>
          <button
            type="button"
            onClick={() => {
              rowVersionRef.current.set(conflict.rowId, conflict.latest.version);
              rowDataRef.current.set(conflict.rowId, conflict.latest.data);
              setRows((prev) => prev.map((r) => (r.id === conflict.rowId ? conflict.latest : r)));
              clearDraft(`${conflict.rowId}:${conflict.colKey}`);
              setConflict(null);
              setSaveState("idle");
            }}
          >
            采用最新数据
          </button>
          <button
            type="button"
            className="primary"
            onClick={() => {
              const col = sheet.columns.find((c) => c.key === conflict.colKey);
              if (col) enqueueSaveCell(conflict.rowId, col, conflict.attemptedValue, true);
            }}
          >
            强制覆盖
          </button>
        </div>
      )}

      {notice && (
        <div className="notice" style={{ display: "flex", justifyContent: "space-between", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <span>{notice}</span>
          <span style={{ display: "flex", gap: 10, alignItems: "center" }}>
            {storedIds && storedIds.length > 0 && (
              <Link href={`/label-print?source=freezer&ids=${storedIds.join(",")}`} style={{ fontWeight: 600 }}>
                ▦ 立即打印这 {storedIds.length} 管二维码 →
              </Link>
            )}
            <button type="button" className="link" onClick={() => { setNotice(""); setStoredIds(null); }}>关闭</button>
          </span>
        </div>
      )}
      {error && <p className="error">{error}</p>}

      <div className="toolbar">
        <input
          type="search"
          placeholder="全局搜索任意单元格…"
          value={q}
          onChange={(e) => setQ(e.target.value)}
          style={{ minWidth: 200 }}
        />
        <button type="button" onClick={() => setShowFilters((v) => !v)}>
          按列筛选{activeFilterCount > 0 ? ` (${activeFilterCount})` : ""}
        </button>
        {activeFilterCount > 0 && (
          <button type="button" className="link" onClick={() => setColFilters({})}>清空筛选</button>
        )}
        {visibleSelected.length > 0 && (
          <>
            <button type="button" className="primary" onClick={() => setStoreOpen(true)}>
              ❄️ 批量存入冰箱（{visibleSelected.length}）
            </button>
            <button type="button" disabled={printingBatch} onClick={handlePrintSelected}>
              {printingBatch ? "生成批次中…" : `▦ 一键打印标签（${visibleSelected.length}）`}
            </button>
          </>
        )}
        <span className="spacer" />
        {sheet.can_edit && (
          <button type="button" className="primary" onClick={addRow}>+ 新增行</button>
        )}
        {sheet.can_manage && (
          <button type="button" onClick={openSettings}>列与设置</button>
        )}
        {sheet.can_edit && (
          <button
            type="button"
            onClick={() => {
              setImportFile(null);
              setImportErr("");
              setShowImport(true);
            }}
          >
            导入追加
          </button>
        )}
        <button type="button" onClick={() => handleExport("xlsx")}>导出 Excel</button>
        <button type="button" onClick={() => handleExport("csv")}>导出 CSV</button>
        <button type="button" onClick={refresh} title="重新加载最新数据">刷新</button>
      </div>

      {/* 表格主体 */}
      <div className="sheet-grid-wrap">
        <table ref={gridRef} className="sheet-table">
          <thead>
            <tr>
              <th style={{ width: 30, textAlign: "center" }}>
                <input
                  type="checkbox"
                  aria-label="全选"
                  style={{ minHeight: 0 }}
                  checked={allVisibleSelected}
                  onChange={() => setSelectedIds(allVisibleSelected ? new Set() : new Set(visibleRows.map((r) => r.id)))}
                />
              </th>
              <th className="sheet-rn">#</th>
              {sheet.columns.map((col) => (
                <th
                  key={col.key}
                  className="sortable"
                  onClick={() => toggleSort(col.key)}
                  title="点击按此列排序"
                >
                  {col.name}
                  <span className="arrow">
                    {sortCol === col.key ? (sortDir === "asc" ? "▲" : "▼") : ""}
                  </span>
                </th>
              ))}
              {sheet.can_edit && <th style={{ width: 44, textAlign: "center" }}>删</th>}
            </tr>
            {showFilters && (
              <tr className="sheet-filter-row">
                <th />
                <th className="sheet-rn" />
                {sheet.columns.map((col) => (
                  <th key={col.key}>
                    {col.type === "select" ? (
                      <select
                        className="sheet-filter-input"
                        value={colFilters[col.key] ?? ""}
                        onChange={(e) => setColFilters((prev) => ({ ...prev, [col.key]: e.target.value }))}
                      >
                        <option value="">全部</option>
                        {(col.options ?? []).map((opt) => (
                          <option key={opt} value={opt}>{opt}</option>
                        ))}
                      </select>
                    ) : col.type === "checkbox" ? (
                      <select
                        className="sheet-filter-input"
                        value={colFilters[col.key] ?? ""}
                        onChange={(e) => setColFilters((prev) => ({ ...prev, [col.key]: e.target.value }))}
                      >
                        <option value="">全部</option>
                        <option value="true">已勾选</option>
                        <option value="false">未勾选</option>
                      </select>
                    ) : (
                      <input
                        type="text"
                        className="sheet-filter-input"
                        placeholder="筛选…"
                        value={colFilters[col.key] ?? ""}
                        onChange={(e) => setColFilters((prev) => ({ ...prev, [col.key]: e.target.value }))}
                      />
                    )}
                  </th>
                ))}
                {sheet.can_edit && <th />}
              </tr>
            )}
          </thead>
          <tbody>
            {visibleRows.length === 0 ? (
              <tr>
                <td colSpan={sheet.columns.length + (sheet.can_edit ? 3 : 2)} className="muted" style={{ padding: 16 }}>
                  {rows.length === 0 ? "暂无数据行，点击「+ 新增行」或直接粘贴多行内容开始录入。" : "没有匹配当前筛选条件的行。"}
                </td>
              </tr>
            ) : (
              visibleRows.map((row, rIdx) => (
                <tr key={row.id}>
                  <td style={{ textAlign: "center", padding: "0 4px" }}>
                    <input
                      type="checkbox"
                      aria-label={`选择第 ${rIdx + 1} 行`}
                      style={{ minHeight: 0 }}
                      checked={selectedIds.has(row.id)}
                      onChange={() => toggleRow(row.id)}
                    />
                  </td>
                  <td className="sheet-rn">{rIdx + 1}</td>
                  {sheet.columns.map((col, cIdx) => {
                    const cellKey = `${row.id}:${col.key}`;
                    const isDirty = Object.hasOwn(drafts, cellKey);
                    const isConflict = conflict?.rowId === row.id && conflict.colKey === col.key;
                    const savedVal = row.data[col.key];
                    const valStr = isDirty ? drafts[cellKey] : toInputText(col, savedVal);
                    const cellClass = `sheet-cell type-${col.type}${isDirty ? " dirty" : ""}${isConflict ? " conflict" : ""}`;
                    const rowFirstAttr = cIdx === 0 ? String(row.id) : undefined;

                    if (!sheet.can_edit) {
                      return (
                        <td key={col.key} className={cellClass}>
                          <div className={`sheet-static${col.type === "number" ? " num" : ""}`}>
                            {col.type === "checkbox" ? (savedVal ? "✓" : "") : toInputText(col, savedVal)}
                          </div>
                        </td>
                      );
                    }

                    if (col.type === "checkbox") {
                      return (
                        <td key={col.key} className={cellClass}>
                          <input
                            type="checkbox"
                            data-cell={`${rIdx}:${cIdx}`}
                            data-row-first={rowFirstAttr}
                            checked={Boolean(savedVal)}
                            onChange={(e) => enqueueSaveCell(row.id, col, e.target.checked)}
                            onKeyDown={(e) => {
                              if (e.key === "Tab" || e.key === "ArrowUp" || e.key === "ArrowDown") {
                                handleCellKeyDown(e, rIdx, cIdx, row, col);
                              }
                            }}
                          />
                        </td>
                      );
                    }

                    if (col.type === "select") {
                      const opts = col.options ?? [];
                      const extraVal = valStr && !opts.includes(valStr) ? valStr : "";
                      return (
                        <td key={col.key} className={cellClass}>
                          <select
                            className="sheet-input"
                            data-cell={`${rIdx}:${cIdx}`}
                            data-row-first={rowFirstAttr}
                            value={valStr}
                            onChange={(e) => enqueueSaveCell(row.id, col, e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Tab" || e.key === "Enter" || e.key === "Escape") {
                                handleCellKeyDown(e, rIdx, cIdx, row, col);
                              }
                            }}
                          >
                            <option value="">—</option>
                            {extraVal && <option value={extraVal}>{extraVal}</option>}
                            {opts.map((opt) => (
                              <option key={opt} value={opt}>{opt}</option>
                            ))}
                          </select>
                        </td>
                      );
                    }

                    return (
                      <td key={col.key} className={cellClass}>
                        <input
                          type={col.type === "date" ? "date" : "text"}
                          inputMode={col.type === "number" ? "decimal" : undefined}
                          className={`sheet-input${col.type === "number" ? " num" : ""}`}
                          data-cell={`${rIdx}:${cIdx}`}
                          data-row-first={rowFirstAttr}
                          value={valStr}
                          onChange={(e) => setDrafts((d) => ({ ...d, [cellKey]: e.target.value }))}
                          onBlur={(e) => {
                            if (cancellingCellRef.current === cellKey) {
                              cancellingCellRef.current = null;
                              return;
                            }
                            if (!Object.hasOwn(draftsRef.current, cellKey)) return;
                            enqueueSaveCell(row.id, col, e.target.value);
                          }}
                          onKeyDown={(e) => handleCellKeyDown(e, rIdx, cIdx, row, col)}
                          onPaste={(e) => void handleCellPaste(e, rIdx, cIdx)}
                        />
                      </td>
                    );
                  })}
                  {sheet.can_edit && (
                    <td style={{ textAlign: "center", padding: "0 4px" }}>
                      <button
                        type="button"
                        className="link danger"
                        title="删除这一行"
                        onClick={() => removeRow(row)}
                      >
                        ×
                      </button>
                    </td>
                  )}
                </tr>
              ))
            )}
          </tbody>
        </table>
      </div>

      <p className="muted" style={{ fontSize: 12, marginTop: 8 }}>
        提示：直接点击单元格编辑，失焦或按 Enter 自动保存（末行按 Enter 自动新增行）；支持从 Excel/剪贴板多行粘贴、Tab/方向键切换单元格、Esc 撤销当前编辑。
        {visibleRows.length !== rows.length && ` 当前筛选显示 ${visibleRows.length} / ${rows.length} 行。`}
      </p>

      {storeOpen && (
        <StoreSheetRowsDialog
          samples={visibleSelected.map(buildSampleFromRow).filter((s) => s.name)}
          onClose={() => setStoreOpen(false)}
          onSaved={(ids, warning) => {
            setStoreOpen(false);
            setSelectedIds(new Set());
            setStoredIds(ids);
            setNotice(`已存入 ${ids.length} 管到冰箱${warning ? `。${warning}` : ""}`);
          }}
        />
      )}

      {/* 列与设置弹窗 */}
      {showSettings && (
        <div
          className="dialog-backdrop"
          onMouseDown={(e) => { if (e.target === e.currentTarget && !savingSettings) setShowSettings(false); }}
        >
          <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="sheet-settings-title">
            <h2 id="sheet-settings-title">列与表格设置</h2>
            <form onSubmit={saveSettings}>
              <div className="form-grid">
                <label className="field">
                  表格名称 *
                  <input type="text" required maxLength={80} value={editName} onChange={(e) => setEditName(e.target.value)} />
                </label>
                <label className="field">
                  可见性与权限
                  <select value={editVis} onChange={(e) => setEditVis(e.target.value as SheetVisibility)}>
                    <option value="private">仅自己可见</option>
                    <option value="shared_read">全员只读</option>
                    <option value="shared_edit">全员可编辑</option>
                  </select>
                </label>
                <label className="field wide">
                  说明
                  <input type="text" maxLength={500} value={editDesc} onChange={(e) => setEditDesc(e.target.value)} />
                </label>
              </div>
              <ColumnEditor columns={editCols} onChange={setEditCols} />
              {settingsErr && <p className="error">{settingsErr}</p>}
              <div className="dialog-actions">
                <button type="button" className="danger" onClick={handleDeleteSheet} disabled={savingSettings} style={{ marginRight: "auto" }}>
                  删除此表格
                </button>
                <button type="button" onClick={() => setShowSettings(false)} disabled={savingSettings}>取消</button>
                <button type="submit" className="primary" disabled={savingSettings}>
                  {savingSettings ? "保存中…" : "保存设置"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}

      {/* 导入追加弹窗 */}
      {showImport && (
        <div
          className="dialog-backdrop"
          onMouseDown={(e) => { if (e.target === e.currentTarget && !importing) setShowImport(false); }}
        >
          <div className="dialog" role="dialog" aria-modal="true" aria-labelledby="sheet-import-title">
            <h2 id="sheet-import-title">导入 Excel / CSV 追加数据</h2>
            <p className="muted" style={{ fontSize: 13 }}>
              按第一行表头与当前列名精确匹配导入，未匹配的列将自动忽略；单选列的新值会自动补充到候选项中。
            </p>
            <form onSubmit={handleImportAppend}>
              <label className="field">
                选择文件（.xlsx 或 .csv）*
                <input
                  type="file"
                  accept=".xlsx,.csv"
                  required
                  onChange={(e) => setImportFile(e.target.files?.[0] ?? null)}
                />
              </label>
              {importErr && <p className="error">{importErr}</p>}
              <div className="dialog-actions">
                <button type="button" onClick={() => setShowImport(false)} disabled={importing}>取消</button>
                <button type="submit" className="primary" disabled={importing}>
                  {importing ? "导入中…" : "开始导入"}
                </button>
              </div>
            </form>
          </div>
        </div>
      )}
    </>
  );
}

function StoreSheetRowsDialog({
  samples,
  onClose,
  onSaved,
}: {
  samples: { name: string; project_no: string; sample_type: string; remarks: string }[];
  onClose: () => void;
  onSaved: (ids: number[], warning: string) => void;
}) {
  const [containers, setContainers] = useState<Container[]>([]);
  const [freezers, setFreezers] = useState<Freezer[]>([]);
  const [mode, setMode] = useState<"existing" | "new">("existing");
  const [containerId, setContainerId] = useState("");
  const [form, setForm] = useState<ContainerForm>(EMPTY_CONTAINER);
  const [storedOn, setStoredOn] = useState(() => new Date().toLocaleDateString("sv-SE"));
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    Promise.all([
      api<{ containers: Container[] }>("/api/v1/freezer/containers"),
      api<{ freezers: Freezer[] }>("/api/v1/freezer/freezers"),
    ]).then(
      ([cRes, fRes]) => {
        setContainers(cRes.containers);
        setFreezers(fRes.freezers);
        if (!cRes.containers.length) setMode("new");
      },
      (e) => setError(errText(e))
    );
  }, []);

  const selectedFreezer = freezers.find((f) => String(f.id) === form.freezer_id);
  const layout = hasLayout(selectedFreezer);

  async function save() {
    if (!samples.length) return setError("所选行样品名称均为空，请先填写样品名");
    setBusy(true);
    setError("");
    try {
      const body = mode === "new" ? { new_container: form, stored_on: storedOn, samples } : { container_id: containerId, stored_on: storedOn, samples };
      const r = await api<{ ids: number[]; warning: string }>("/api/v1/freezer/samples", {
        method: "POST",
        body: JSON.stringify(body),
      });
      onSaved(r.ids, r.warning);
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  }

  return (
    <div className="dialog-backdrop" onMouseDown={(e) => { if (e.target === e.currentTarget && !busy) onClose(); }}>
      <div className="dialog wide" role="dialog" aria-modal="true">
        <h2 style={{ marginTop: 0 }}>批量存入冰箱（{samples.length} 管）</h2>
        <div className="seg" style={{ marginBottom: 12 }}>
          <button type="button" className={mode === "existing" ? "active" : ""} onClick={() => setMode("existing")}>已有{CONTAINER_WORD}</button>
          <button type="button" className={mode === "new" ? "active" : ""} onClick={() => setMode("new")}>新建{CONTAINER_WORD}</button>
        </div>
        {mode === "existing" ? (
          <label className="field" style={{ marginBottom: 12 }}>
            放到哪个{CONTAINER_WORD}
            <Combobox value={containerId} placeholder="选择" options={containers.map((c) => ({ value: String(c.id), label: containerLabel(c) }))} onChange={setContainerId} />
          </label>
        ) : (
          <div className="form-grid" style={{ marginBottom: 12 }}>
            <label className="field">
              冰箱
              <Combobox
                value={form.freezer_id}
                options={freezers.filter((f) => f.is_active).map((f) => ({ value: String(f.id), label: `${f.name}（${tempLabel(f.temperature)}）` }))}
                onChange={(v) => setForm({ ...form, freezer_id: v, shelf_no: "", rack_no: "", tier_no: "", depth_no: "", slot_no: "" })}
              />
            </label>
            <label className="field">
              类型
              <div className="seg">
                {Object.entries(KIND_LABELS).map(([k, label]) => (
                  <button key={k} type="button" className={form.kind === k ? "active" : ""} onClick={() => setForm({ ...form, kind: k })}>{label}</button>
                ))}
              </div>
            </label>
            <label className="field wide">
              {form.kind === "basket" ? "框" : "盒子"}名称
              <input value={form.name} onChange={(e) => setForm({ ...form, name: e.target.value })} placeholder="如：测样暂存盒 1" />
            </label>
            {layout && form.kind === "box" ? (
              <div className="field wide">
                存放格位
                <RackSlotPicker
                  freezerId={form.freezer_id}
                  value={{ shelf_no: form.shelf_no, rack_no: form.rack_no, tier_no: form.tier_no, depth_no: form.depth_no }}
                  allowLoose
                  shelfCount={selectedFreezer?.shelf_count}
                  onChange={(next) => setForm({ ...form, ...next, slot_no: "" })}
                />
              </div>
            ) : (
              <>
                <label className="field">冰箱第几层<input type="number" min={1} value={form.shelf_no} onChange={(e) => setForm({ ...form, shelf_no: e.target.value })} /></label>
                <label className="field">第几个架子（选填）<input type="number" min={1} value={form.rack_no} onChange={(e) => setForm({ ...form, rack_no: e.target.value })} /></label>
              </>
            )}
          </div>
        )}
        <label className="field" style={{ maxWidth: 200, marginBottom: 10 }}>
          存入日期
          <input type="date" value={storedOn} onChange={(e) => setStoredOn(e.target.value)} />
        </label>
        <div className="table-wrap" style={{ maxHeight: 180, overflowY: "auto" }}>
          <table>
            <thead><tr><th>样品信息</th><th>项目号</th><th>备注（含浓度/体积/总量）</th></tr></thead>
            <tbody>
              {samples.map((s, idx) => (
                <tr key={idx}><td>{s.name}</td><td>{s.project_no}</td><td>{s.remarks}</td></tr>
              ))}
            </tbody>
          </table>
        </div>
        {error && <p className="error">{error}</p>}
        <div className="dialog-actions">
          <button type="button" onClick={onClose} disabled={busy}>取消</button>
          <button type="button" className="primary" onClick={save} disabled={busy || !samples.length}>
            {busy ? "存入中…" : `确认存入 ${samples.length} 管`}
          </button>
        </div>
      </div>
    </div>
  );
}
