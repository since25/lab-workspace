"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, errText } from "@/lib/client";
import { SimulatedLabels } from "@/app/q/shared";
import { ALIGNS, BUILTIN_STYLES, STYLE_LIMITS, type Align, type LabelStyle } from "@/lib/label-styles";
import type { LabelTemplate } from "@/lib/label-templates";
import type { TemplateKey } from "@/lib/label-sources";
import type { CustomImportOptions, CustomImportPreview } from "@/lib/label-custom-csv";

type SourceKey = "materials" | "freezer" | "freezer_box" | "assets" | "cells" | "reagents" | "custom";
type Item = Record<string, string | number | boolean> & { id: number };
type Field = { key: string; label: string };
type Printer = { id: number; printer_key: string; name: string; enabled: boolean; is_default: boolean; ready?: boolean; reason?: string; jobs?: number; notes?: string };
type Preview = { images: string[]; count: number; media_count?: number; fields: string[]; template?: string; template_label?: string; media?: Media };
type CustomTemplate = LabelTemplate;
type Media = { dpi: number; width_mm: number; height_mm: number; slot_width_mm: number; slot_height_mm: number; columns: number; command_set?: string };
type UploadPreview = Omit<CustomImportPreview, "columns"> & { columns: NonNullable<CustomImportOptions["columns"]> };
type CustomBatch = { id: number; batch_name: string; row_count: number; created_at: string };

// 纸张尺寸兜底值：标签服务不可用或还没返回时，仍能显示 30×15 双列的标注。
const FALLBACK_MEDIA: Media = { dpi: 300, width_mm: 59.5, height_mm: 15.1, slot_width_mm: 29.7, slot_height_mm: 15.1, columns: 2, command_set: "tspl" };

const SOURCES: { key: SourceKey; label: string; hint: string }[] = [
  { key: "materials", label: "部门物料", hint: "采购入库的物料与试剂" },
  { key: "freezer", label: "冰箱样品", hint: "在库样品、项目号与位置" },
  { key: "freezer_box", label: "冰箱盒子", hint: "盒子二维码，手机扫码存取" },
  { key: "assets", label: "固定资产", hint: "设备与台账资产" },
  { key: "cells", label: "细胞冻存", hint: "冻存管、代次与位置" },
  { key: "reagents", label: "试剂实物", hint: "试剂实物与组分管二维码" },
  { key: "custom", label: "自定义批次", hint: "上传 Excel / CSV / 粘贴表格生成批次" },
];

const TEMPLATES: { key: string; label: string; hint: string }[] = [
  { key: "name-detail", label: "名称 + 字段", hint: "名称大字，其余逐行" },
  { key: "uniform", label: "等宽全字段", hint: "字号一致，更紧凑" },
  { key: "name-only", label: "仅名称", hint: "超大名称，货架/抽屉" },
  { key: "qr-name", label: "二维码 + 文字", hint: "手机扫码查看与登记" },
];
// 冰箱盒子只用二维码模板；冰箱样品、细胞冻存、试剂实物可选二维码模板；其余来源不能用（docs/lab-qr-codes.md 6）
const QR_SOURCES: SourceKey[] = ["freezer_box", "freezer", "cells", "reagents"];
const templatesFor = (source: SourceKey) =>
  source === "freezer_box" ? TEMPLATES.filter((t) => t.key === "qr-name") : TEMPLATES.filter((t) => t.key !== "qr-name" || QR_SOURCES.includes(source));
const defaultTemplate = (source: SourceKey) => (source === "freezer_box" || source === "reagents" ? "qr-name" : "name-detail");

const DEFAULT_FIELDS: Record<SourceKey, string[]> = {
  materials: ["item_name", "spec_model"],
  freezer: ["name", "project_no", "sample_type"],
  freezer_box: ["name", "position"],
  assets: ["asset_name", "asset_code", "spec_model"],
  cells: ["cell_name", "passage", "frozen_on", "location", "depositor"],
  reagents: ["name", "received_on", "expires_on"],
  custom: [],
};

// 每次提交一个新编号，服务端据此拦截重复提交
function newRequestId() {
  return typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
}

export default function LabelPrintPage({ isAdmin }: { isAdmin: boolean }) {
  const [source, setSource] = useState<SourceKey>("materials");
  const [items, setItems] = useState<Item[]>([]);
  const [fields, setFields] = useState<Field[]>([]);
  const [columns, setColumns] = useState<Field[]>([]);
  const [selectedFields, setSelectedFields] = useState<string[]>(DEFAULT_FIELDS.materials);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [q, setQ] = useState("");
  const [printers, setPrinters] = useState<Printer[]>([]);
  const [printerId, setPrinterId] = useState("");
  const [blankOpen, setBlankOpen] = useState(false);
  // 内置模板用 key；自定义模板用 "custom:<id>"，字段与顺序由模板决定
  const [template, setTemplate] = useState("name-detail");
  const [customs, setCustoms] = useState<CustomTemplate[]>([]);
  const [preview, setPreview] = useState<(Preview & { requestBody: string }) | null>(null);
  const [busy, setBusy] = useState<"load" | "preview" | "print" | "save" | "">("");
  const [error, setError] = useState("");
  const [notice, setNotice] = useState("");
  const [page, setPage] = useState(1);
  const [pageSize, setPageSize] = useState(20);
  const [total, setTotal] = useState(0);
  const [copies, setCopies] = useState(1);
  const [media, setMedia] = useState<Media>(FALLBACK_MEDIA);
  const [byTubeCount, setByTubeCount] = useState(false);
  const [withComponents, setWithComponents] = useState(false);
  const [hidePending, setHidePending] = useState(false);
  const [tubeCountMap, setTubeCountMap] = useState<Record<number, number>>({});
  const [batches, setBatches] = useState<CustomBatch[]>([]);
  const [selectedBatchId, setSelectedBatchId] = useState<number | null>(null);
  const [uploading, setUploading] = useState(false);
  const [uploadOpen, setUploadOpen] = useState(false);
  const [uploadFile, setUploadFile] = useState<File | null>(null);
  const [uploadText, setUploadText] = useState("");
  const [uploadName, setUploadName] = useState("");
  const [uploadNameEdited, setUploadNameEdited] = useState(false);
  const [uploadPreview, setUploadPreview] = useState<UploadPreview | null>(null);
  const uploadFileInput = useRef<HTMLInputElement | null>(null);
  const [editingCell, setEditingCell] = useState<{ id: number; key: string } | null>(null);
  const [editDraft, setEditDraft] = useState("");
  const [tuning, setTuning] = useState<LabelStyle | null>(null);
  const previewController = useRef<AbortController | null>(null);

  const ids = useMemo(() => [...selected], [selected]);
  const allSelected = items.length > 0 && items.every((item) => selected.has(item.id));
  const pages = Math.max(1, Math.ceil(total / pageSize));
  const totalLabels = useMemo(() => {
    if (source === "cells" && byTubeCount) {
      return ids.reduce((sum, id) => sum + (tubeCountMap[id] ?? 1), 0);
    }
    return ids.length;
  }, [source, byTubeCount, ids, tubeCountMap]);
  const sheets = Math.ceil(totalLabels / 2) * copies;
  const custom = template.startsWith("custom:") ? customs.find((t) => `custom:${t.id}` === template) : undefined;

  const baseTemplate = custom?.base_template ?? (template.startsWith("custom:") ? "name-detail" : template as TemplateKey);
  const defaultStyle: LabelStyle = custom
    ? { name_pt: custom.name_pt, detail_pt: custom.detail_pt, line_gap: custom.line_gap, name_align: custom.name_align, detail_align: custom.detail_align }
    : BUILTIN_STYLES[baseTemplate];
  const style = tuning ?? defaultStyle;
  const styleChanged = (Object.keys(defaultStyle) as (keyof LabelStyle)[]).some((key) => style[key] !== defaultStyle[key]);
  const nameOnly = baseTemplate === "name-only";

  const load = async (nextSource = source, nextPage = page, nextSize = pageSize, nextQ = q, nextBatchId = selectedBatchId, nextHidePending = hidePending) => {
    setBusy("load");
    try {
      const batchParam = nextSource === "custom" && nextBatchId ? `&batch_id=${nextBatchId}` : "";
      const pendingParam = nextSource === "cells" && nextHidePending ? "&hide_pending=1" : "";
      const [itemData, printerData, templateData, batchData] = await Promise.all([
        api<{ items: Item[]; total: number; page: number; page_size: number; fields: Field[]; columns: Field[]; batch_id?: number }>(
          `/api/v1/label-print/items?source=${nextSource}&q=${encodeURIComponent(nextQ)}&page=${nextPage}&page_size=${nextSize}${batchParam}${pendingParam}`),
        api<{ printers: Printer[] }>("/api/v1/label-print/printers"),
        api<{ templates: CustomTemplate[] }>(`/api/v1/label-print/templates?source=${nextSource}`),
        nextSource === "custom" ? api<{ batches: CustomBatch[] }>("/api/v1/label-print/custom-batches") : Promise.resolve({ batches: [] }),
      ]);
      setCustoms(templateData.templates);
      if (template.startsWith("custom:") && !templateData.templates.some((t) => `custom:${t.id}` === template)) { setTemplate(defaultTemplate(nextSource)); setTuning(null); setPreview(null); }
      setItems(itemData.items);
      if (nextSource === "custom") {
        setBatches(batchData.batches);
        if (itemData.batch_id && itemData.batch_id !== selectedBatchId) {
          setSelectedBatchId(itemData.batch_id);
        }
      }
      setTubeCountMap((prev) => {
        const next = { ...prev };
        itemData.items.forEach((item) => {
          const n = Number(item.tube_count);
          next[item.id] = Number.isSafeInteger(n) && n > 0 ? n : 1;
        });
        return next;
      });
      setFields(itemData.fields);
      setColumns(itemData.columns);
      if (nextSource === "custom" && itemData.fields.length > 0) {
        setSelectedFields((old) => old.length ? old : itemData.fields.slice(0, 3).map((f) => f.key));
      }
      setTotal(itemData.total);
      setPage(itemData.page);
      setPageSize(itemData.page_size);
      setPrinters(printerData.printers);
      const curPrinter = (!printerId || !printerData.printers.some((p) => String(p.id) === printerId))
        ? (printerData.printers.find((p) => p.is_default) ?? printerData.printers[0])
        : printerData.printers.find((p) => String(p.id) === printerId);
      if (curPrinter) {
        setPrinterId(String(curPrinter.id));
        api<Media>(`/api/v1/label-print/media?printer_id=${encodeURIComponent(curPrinter.printer_key)}`).then(setMedia, () => {});
      } else {
        api<Media>("/api/v1/label-print/media").then(setMedia, () => {});
      }
      setError("");
    } catch (e) { setError(errText(e)); }
    finally { setBusy(""); }
  };

  // 初次进入页面加载；来源切换、搜索、翻页由交互显式触发。
  // 从盒子页、冰箱页「打印二维码」进入时带 ?source=freezer_box|freezer|cells&ids=<编号,…>（旧链接用 id=）：
  // 直接切到该来源、选中这些记录、用「二维码 + 文字」模板
  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const from = sp.get("source") as SourceKey | null;
    if (from && QR_SOURCES.includes(from)) {
      const ids = (sp.get("ids") ?? sp.get("id") ?? "").split(",").map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
      /* eslint-disable react-hooks/set-state-in-effect */
      setSource(from);
      setTemplate("qr-name");
      setSelectedFields(DEFAULT_FIELDS[from]);
      if (ids.length) setSelected(new Set(ids));
      /* eslint-enable react-hooks/set-state-in-effect */
      void load(from, 1, 20);
      return;
    }
    if (from === "custom") {
      const bid = Number(sp.get("batch_id"));
      setSource("custom");
      setTemplate("name-detail");
      if (Number.isSafeInteger(bid) && bid > 0) setSelectedBatchId(bid);
      void load("custom", 1, 20, "", Number.isSafeInteger(bid) && bid > 0 ? bid : null);
      return;
    }
    void load("materials", 1, 20);
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  function switchSource(next: SourceKey) {
    closeUpload();
    setSource(next);
    setTuning(null);
    setSelected(new Set());
    setPreview(null);
    setByTubeCount(false);
    setWithComponents(false);
    setSelectedFields(DEFAULT_FIELDS[next]);
    setTemplate(defaultTemplate(next));
    setQ("");
    void load(next, 1, pageSize, "", selectedBatchId, hidePending);
  }

  function handleBatchChange(newBatchId: number) {
    setSelectedBatchId(newBatchId);
    setSelected(new Set());
    setPreview(null);
    setSelectedFields([]);
    void load("custom", 1, pageSize, q, newBatchId);
  }

  function closeUpload() {
    setUploadOpen(false);
    setUploadFile(null);
    setUploadText("");
    setUploadName("");
    setUploadNameEdited(false);
    setUploadPreview(null);
  }

  function uploadForm(mode: "preview" | "commit", options: CustomImportOptions) {
    const form = new FormData();
    if (uploadFile) form.set("file", uploadFile);
    else form.set("text", uploadText);
    form.set("mode", mode);
    form.set("batch_name", uploadName);
    form.set("options", JSON.stringify(options));
    return form;
  }

  async function recognizeUpload(options: CustomImportOptions = {}) {
    setUploading(true);
    setError("");
    setNotice("");
    setUploadPreview(null);
    try {
      const result = await api<CustomImportPreview>("/api/v1/label-print/custom-batches", {
        method: "POST", body: uploadForm("preview", options),
      });
      setUploadPreview({ ...result, columns: result.columns.map((column) => ({ ...column, keep: true })) });
      if (!uploadNameEdited) {
        const name = uploadFile ? uploadFile.name.replace(/\.[^.]+$/, "") : `粘贴-${new Date().toISOString().slice(0, 10)}`;
        setUploadName(name + (result.sheets.length > 1 ? `-${result.sheet}` : ""));
      }
    } catch (err) { setError(errText(err)); }
    finally { setUploading(false); }
  }

  async function commitUpload() {
    if (!uploadPreview) return;
    setUploading(true);
    setError("");
    setNotice("");
    try {
      const { sheet, header_row, title_col, columns } = uploadPreview;
      const res = await api<{ batch: CustomBatch }>("/api/v1/label-print/custom-batches", {
        method: "POST", body: uploadForm("commit", { sheet, header_row, title_col, columns }),
      });
      setSelectedBatchId(res.batch.id);
      setSelected(new Set());
      setPreview(null);
      setSelectedFields([]);
      setQ("");
      closeUpload();
      await load("custom", 1, pageSize, "", res.batch.id);
      setNotice(`批次「${res.batch.batch_name}」导入成功，共 ${res.batch.row_count} 条`);
    } catch (err) { setError(errText(err)); }
    finally { setUploading(false); }
  }

  async function handleDeleteBatch() {
    if (!selectedBatchId) return;
    const cur = batches.find((b) => b.id === selectedBatchId);
    const name = cur?.batch_name || "当前批次";
    if (!confirm(`确定要删除批次「${name}」及其全部数据吗？此操作不可恢复。`)) return;
    setBusy("load");
    setError("");
    setNotice("");
    try {
      await api(`/api/v1/label-print/custom-batches?id=${selectedBatchId}`, { method: "DELETE" });
      const remaining = batches.filter((b) => b.id !== selectedBatchId);
      setBatches(remaining);
      setSelected(new Set());
      setPreview(null);
      const nextBatch = remaining[0];
      if (nextBatch) {
        setSelectedBatchId(nextBatch.id);
        await load("custom", 1, pageSize, "", nextBatch.id);
      } else {
        setSelectedBatchId(null);
        setItems([]);
        setFields([]);
        setColumns([]);
        setSelectedFields([]);
        setTotal(0);
      }
      setNotice(`批次「${name}」已成功删除`);
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy("");
    }
  }

  async function saveCellEdit(itemId: number, key: string, nextVal: string) {
    setEditingCell(null);
    const target = items.find((it) => it.id === itemId);
    if (!target) return;
    const currentVal = String(target[key] ?? "");
    if (currentVal === nextVal) return;

    setItems((prev) =>
      prev.map((it) =>
        it.id === itemId
          ? { ...it, [key]: nextVal, ...(columns[0]?.key === key ? { title: nextVal } : {}) }
          : it
      )
    );
    setPreview(null);

    try {
      await api(`/api/v1/label-print/custom-items/${itemId}`, {
        method: "PATCH",
        body: JSON.stringify({ field: key, value: nextVal }),
      });
      setNotice(`单元格「${key}」已更新为：${nextVal || "（空）"}`);
    } catch (err) {
      setError(`保存单元格修改失败：${errText(err)}`);
      setItems((prev) =>
        prev.map((it) => (it.id === itemId ? { ...it, [key]: target[key] } : it))
      );
    }
  }

  function toggleField(key: string) {
    setSelectedFields((old) => old.includes(key) ? old.filter((v) => v !== key) : [...old, key]);
    setPreview(null);
  }

  function toggleItem(id: number) {
    setSelected((old) => { const next = new Set(old); if (next.has(id)) next.delete(id); else next.add(id); return next; });
    setPreview(null);
  }

  function toggleAll() {
    setSelected((old) => {
      const next = new Set(old);
      if (allSelected) items.forEach((item) => next.delete(item.id)); else items.forEach((item) => next.add(item.id));
      return next;
    });
    setPreview(null);
  }

  function switchTemplate(key: string) {
    setTemplate(key);
    setTuning(null);
    const picked = customs.find((t) => `custom:${t.id}` === key);
    if (picked) setSelectedFields(picked.fields.map((f) => f.key));
    setPreview(null);
  }

  // 预览与打印共用本次样式；完全恢复默认时不发送覆盖。
  function templateBody() {
    return { ...(custom ? { template_id: custom.id } : { template }), ...(styleChanged ? { style_override: style } : {}) };
  }

  const previewRequest = JSON.stringify({
    source, ids, fields: selectedFields, by_tube_count: byTubeCount, with_components: withComponents,
    printer_id: printers.find((p) => String(p.id) === printerId)?.printer_key,
    ...templateBody(),
  });
  const previewReady = preview?.requestBody === previewRequest;

  const makePreview = useCallback(async (requestBody: string) => {
    const request = JSON.parse(requestBody) as { ids: number[]; fields: string[] };
    setError(""); setNotice("");
    if (!request.ids.length) return setError("请先勾选要打印的记录");
    if (!request.fields.length) return setError("请至少选择一个打印字段");
    previewController.current?.abort();
    const controller = new AbortController();
    previewController.current = controller;
    setBusy("preview");
    try {
      const result = await api<Preview>("/api/v1/label-print/preview", {
        method: "POST", body: requestBody, signal: controller.signal,
      });
      if (!controller.signal.aborted) setPreview({ ...result, requestBody });
    } catch (e) { if (!controller.signal.aborted) setError(errText(e)); }
    finally { if (previewController.current === controller) setBusy(""); }
  }, []);

  // 参数改变或离开页面后丢弃旧预览，避免旧响应覆盖当前效果。
  useEffect(() => () => { previewController.current?.abort(); }, [previewRequest]);
  const shownPreviewRequest = preview?.requestBody;
  useEffect(() => {
    if (shownPreviewRequest === undefined || shownPreviewRequest === previewRequest) return;
    const timer = window.setTimeout(() => { void makePreview(previewRequest); }, 400);
    return () => window.clearTimeout(timer);
  }, [shownPreviewRequest, previewRequest, makePreview]);

  async function saveTemplate() {
    const name = window.prompt("新模板名称");
    if (name === null) return;
    if (!name.trim()) return setError("模板名称不能为空");
    setBusy("save"); setError(""); setNotice("");
    try {
      const result = await api<{ template: CustomTemplate }>("/api/v1/admin/label-templates", {
        method: "POST",
        body: JSON.stringify({ source, name: name.trim(), base_template: baseTemplate, ...style,
          fields: custom?.fields ?? selectedFields.map((key, i) => ({ key, prefix: i === 0 ? "" : `${fields.find((f) => f.key === key)?.label ?? key}：` })),
        }),
      });
      const data = await api<{ templates: CustomTemplate[] }>(`/api/v1/label-print/templates?source=${source}`);
      setCustoms(data.templates);
      setTemplate(`custom:${result.template.id}`);
      setSelectedFields(result.template.fields.map((f) => f.key));
      setTuning(null); setPreview(null);
      setNotice(`已保存并选用模板「${result.template.name}」`);
    } catch (e) { setError(errText(e)); }
    finally { setBusy(""); }
  }

  async function print() {
    setError(""); setNotice("");
    if (!preview || !previewReady) return setError("请先预览，预览确认后才能打印");
    if (!printerId) return setError("请先选择打印机");
    setBusy("print");
    try {
      const result = await api<{ message?: string; sent?: number; printer?: string }>("/api/v1/label-print/print", {
        method: "POST",
        body: JSON.stringify({
          request_id: newRequestId(),
          source, ids, fields: selectedFields, by_tube_count: byTubeCount, with_components: withComponents, ...templateBody(), printer_id: Number(printerId), copies,
        }),
      });
      setNotice(`${result.message || `已送出 ${result.sent ?? preview.count} 张`}，打印机：${result.printer || "已选设备"}`);
    } catch (e) { setError(errText(e)); }
    finally { setBusy(""); }
  }

  const value = (item: Item, key: string) => String(item[key] ?? "") || "—";
  const curMedia = preview?.media ?? media;
  const slotSize = `${Math.round(curMedia.slot_width_mm)} × ${Math.round(curMedia.slot_height_mm)}`;
  const cmdSet = (curMedia.command_set || "").toUpperCase();
  const sheetSize = `${curMedia.width_mm} × ${curMedia.height_mm} mm${cmdSet ? ` (${cmdSet})` : ""}`;

  return (
    <>
      <div className="toolbar">
        <h1 style={{ margin: 0 }}>标签打印</h1>
      </div>
      <p className="muted">选择来源与记录，挑模板和字段，预览后提交到本机标签服务。浏览器不直接访问打印服务端口。</p>
      {source === "cells" && (
        <div className="notice" style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap" }}>
          <span>新冻存细胞无需先印空白码：可直接一次打印 N 份同码标签，冻存时扫码补录密度与活率。</span>
          <Link href="/cells" style={{ fontWeight: 600 }}>前往「细胞冻存 → 新建冻存标签」→</Link>
        </div>
      )}
      {blankOpen && <BlankCodes printers={printers} printerId={printerId} onClose={() => setBlankOpen(false)} />}

      <section className="panel">
        <div className="toolbar">
          <button title="先印码，贴上后手机扫码绑定" onClick={() => setBlankOpen(true)} disabled={!printers.length}>▦ 空白码</button>
          <span className="toolbar-sep" aria-hidden="true" />
          {SOURCES.map((s) => (
            <button key={s.key} className={s.key === source ? "primary" : ""} title={s.hint} onClick={() => switchSource(s.key)} disabled={busy !== "" || uploading}>
              {s.label}
            </button>
          ))}
          <span className="spacer" />
          {source === "cells" && (
            <label style={{ display: "flex", gap: 6, alignItems: "center", cursor: "pointer" }}>
              <input
                type="checkbox"
                style={{ minHeight: 0 }}
                checked={hidePending}
                onChange={(e) => {
                  const next = e.target.checked;
                  setHidePending(next);
                  void load("cells", 1, pageSize, q, selectedBatchId, next);
                }}
              />
              隐藏待补录
            </label>
          )}
          <span className="muted">共 {total} 条 · 第 {page} / {pages} 页</span>
          <label className="field">搜索
            <input value={q} placeholder="名称 / 编码 / 代次 / 存放人" onChange={(e) => setQ(e.target.value)} onKeyDown={(e) => { if (e.key === "Enter") void load(source, 1, pageSize); }} />
          </label>
          <button onClick={() => void load(source, 1, pageSize)} disabled={busy !== ""}>搜索</button>
          <label className="field">每页
            <select value={pageSize} onChange={(e) => { const size = Number(e.target.value); setPageSize(size); void load(source, 1, size); }}>
              {[20, 50, 100].map((size) => <option key={size} value={size}>{size} 条</option>)}
            </select>
          </label>
          <button onClick={() => void load(source, page - 1, pageSize)} disabled={busy !== "" || page <= 1}>上一页</button>
          <button onClick={() => void load(source, page + 1, pageSize)} disabled={busy !== "" || page >= pages}>下一页</button>
        </div>
        {source === "custom" && (
          <div
            className="toolbar"
            style={{
              borderTop: "1px solid var(--border)",
              paddingTop: 12,
              marginTop: 12,
              alignItems: "center",
              gap: 8,
              marginBottom: 0,
            }}
          >
            <div style={{ display: "inline-flex", alignItems: "center", gap: 6 }}>
              <span style={{ fontSize: "13px", color: "var(--muted)", whiteSpace: "nowrap" }}>当前批次：</span>
              <select
                value={selectedBatchId ?? ""}
                onChange={(e) => handleBatchChange(Number(e.target.value))}
                disabled={busy !== "" || uploading}
                style={{ minWidth: 280, height: 34, padding: "0 10px", margin: 0, boxSizing: "border-box" }}
              >
                {!batches.length && <option value="">暂无已上传批次</option>}
                {batches.map((b) => (
                  <option key={b.id} value={b.id}>
                    {b.batch_name}（{b.row_count} 条，{b.created_at}）
                  </option>
                ))}
              </select>
            </div>
            <button type="button" className="primary" onClick={() => setUploadOpen(true)} disabled={uploading || busy !== ""}>
              上传新批次
            </button>
            {!!selectedBatchId && (
              <button
                type="button"
                className="button danger"
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  justifyContent: "center",
                  height: 34,
                  padding: "0 14px",
                  margin: 0,
                  fontSize: "13px",
                  cursor: "pointer",
                  whiteSpace: "nowrap",
                  boxSizing: "border-box",
                }}
                disabled={busy !== "" || uploading}
                onClick={() => void handleDeleteBatch()}
              >
                删除当前批次
              </button>
            )}
            <span className="muted" style={{ fontSize: "12px", marginLeft: 4, whiteSpace: "nowrap" }}>
              预览确认后导入 · 双击任意单元格可在线修改内容
            </span>
          </div>
        )}
      </section>

      {source === "custom" && uploadOpen && (
        <section className="panel" aria-label="上传新批次">
          <fieldset disabled={uploading} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
            <div className="toolbar">
              <label className="field">选择文件（最多 20 MB）
                <input ref={uploadFileInput} type="file" accept=".xlsx,.csv,.tsv,.txt" onChange={(e) => {
                  setUploadFile(e.target.files?.[0] ?? null);
                  setUploadText(""); setUploadPreview(null); setUploadNameEdited(false); setUploadName("");
                }} />
              </label>
            </div>
            <label className="field">或粘贴表格（从 Excel / WPS 复制）
              <textarea rows={4} value={uploadText} style={{ width: "100%", boxSizing: "border-box" }} onChange={(e) => {
                setUploadText(e.target.value); setUploadFile(null); setUploadPreview(null); setUploadNameEdited(false); setUploadName("");
                if (uploadFileInput.current) uploadFileInput.current.value = "";
              }} />
            </label>
            <div className="toolbar">
              <button onClick={() => void recognizeUpload()} disabled={!uploadFile && !uploadText.trim()}>{uploading ? "处理中…" : "识别"}</button>
              <button onClick={closeUpload}>取消</button>
            </div>
            {uploadPreview && (
              <>
                <div className="toolbar">
                  <label className="field">批次名
                    <input value={uploadName} onChange={(e) => { setUploadName(e.target.value); setUploadNameEdited(true); }} />
                  </label>
                  {uploadPreview.sheets.length > 1 && (
                    <label className="field">工作表
                      <select value={uploadPreview.sheet} onChange={(e) => void recognizeUpload({ sheet: e.target.value })}>
                        {uploadPreview.sheets.map((name) => <option key={name} value={name}>{name}</option>)}
                      </select>
                    </label>
                  )}
                  <label className="field">表头行
                    <select value={uploadPreview.header_row} onChange={(e) => void recognizeUpload({ sheet: uploadPreview.sheet, header_row: Number(e.target.value) })}>
                      {Array.from({ length: 10 }, (_, index) => <option key={index} value={index}>第 {index + 1} 行</option>)}
                    </select>
                  </label>
                  <span className="muted">识别到 {uploadPreview.total_rows} 行，展示前 10 行；单批次最多 500 行，导入时跳过所选列全空的行。</span>
                </div>
                <div className="table-wrap">
                  <table>
                    <thead><tr>{uploadPreview.columns.map((column) => (
                      <th key={column.index}>
                        <label><input type="checkbox" checked={column.keep} onChange={(e) => {
                          const keep = e.target.checked;
                          setUploadPreview((old) => {
                            if (!old) return old;
                            const next = old.columns.map((entry) => entry.index === column.index ? { ...entry, keep } : entry);
                            const titleCol = next.some((entry) => entry.keep && entry.index === old.title_col)
                              ? old.title_col : next.find((entry) => entry.keep)?.index ?? -1;
                            return { ...old, columns: next, title_col: titleCol };
                          });
                        }} /> 保留</label>
                        <input aria-label={`第 ${column.index + 1} 列名称`} value={column.name} disabled={!column.keep} onChange={(e) => {
                          const name = e.target.value;
                          setUploadPreview((old) => old && ({ ...old, columns: old.columns.map((entry) => entry.index === column.index ? { ...entry, name } : entry) }));
                        }} />
                        <label><input type="radio" name="upload-title-column" checked={uploadPreview.title_col === column.index} disabled={!column.keep} onChange={() => {
                          setUploadPreview((old) => old && ({ ...old, title_col: column.index }));
                        }} /> 标题</label>
                      </th>
                    ))}</tr></thead>
                    <tbody>{uploadPreview.rows_preview.map((row, rowIndex) => (
                      <tr key={rowIndex}>{uploadPreview.columns.map((column, colIndex) => (
                        <td key={column.index} style={{ opacity: column.keep ? 1 : 0.4, whiteSpace: "pre-wrap" }}>{row[colIndex] || "—"}</td>
                      ))}</tr>
                    ))}</tbody>
                  </table>
                </div>
                {!uploadPreview.columns.length && <p className="muted">未识别到数据列，请调整工作表或表头行。</p>}
                <button className="primary" onClick={() => void commitUpload()} disabled={!uploadPreview.total_rows || !uploadPreview.columns.some((column) => column.keep)}>
                  确认导入
                </button>
              </>
            )}
          </fieldset>
        </section>
      )}

      <section className="panel">
        <div className="table-wrap">
          <table>
            <thead>
              <tr>
                <th style={{ width: 40 }}><input type="checkbox" aria-label="全选当前页" style={{ minHeight: 0 }} checked={allSelected} onChange={toggleAll} /></th>
                {columns.map((c) => <th key={c.key} style={{ whiteSpace: "nowrap" }}>{c.label}</th>)}
              </tr>
            </thead>
            <tbody>
              {items.map((item) => (
                <tr key={item.id}>
                  <td><input type="checkbox" aria-label={`选择 ${String(item[columns[0]?.key] ?? item.id)}`} style={{ minHeight: 0 }} checked={selected.has(item.id)} onChange={() => toggleItem(item.id)} /></td>
                  {columns.map((c, idx) => {
                    const isEditing = source === "custom" && editingCell?.id === item.id && editingCell?.key === c.key;
                    return (
                      <td
                        key={c.key}
                        className={c.key.includes("code") ? "mono" : (source !== "custom" && idx === 0 ? "text-col" : "")}
                        style={{ whiteSpace: "nowrap", padding: isEditing ? "2px 4px" : undefined }}
                      >
                        {isEditing ? (
                          <input
                            autoFocus
                            value={editDraft}
                            style={{
                              padding: "3px 6px",
                              fontSize: 13,
                              border: "1px solid var(--primary, #0066cc)",
                              borderRadius: 3,
                              outline: "none",
                              minWidth: 80,
                              background: "var(--surface, #fff)",
                            }}
                            onChange={(e) => setEditDraft(e.target.value)}
                            onKeyDown={(e) => {
                              if (e.key === "Enter") {
                                e.preventDefault();
                                void saveCellEdit(item.id, c.key, editDraft);
                              } else if (e.key === "Escape") {
                                setEditingCell(null);
                              }
                            }}
                            onBlur={() => {
                              void saveCellEdit(item.id, c.key, editDraft);
                            }}
                          />
                        ) : (
                          <span
                            title={source === "custom" ? "双击修改内容" : undefined}
                            onDoubleClick={source === "custom" ? () => {
                              setEditingCell({ id: item.id, key: c.key });
                              setEditDraft(String(item[c.key] ?? ""));
                            } : undefined}
                            style={source === "custom" ? { cursor: "cell", display: "inline-block", minWidth: 20 } : undefined}
                          >
                            {value(item, c.key)}
                            {source === "cells" && idx === 0 && item.entry_status === "pending" && (
                              <span className="flag" style={{ marginLeft: 6 }}>待补录</span>
                            )}
                          </span>
                        )}
                      </td>
                    );
                  })}
                </tr>
              ))}
              {!items.length && <tr><td colSpan={columns.length + 1} className="muted">没有符合条件的可打印记录</td></tr>}
            </tbody>
          </table>
        </div>
      </section>

      <section className="panel">
        <div className="toolbar">
          <strong>模板</strong>
          {templatesFor(source).map((t) => (
            <label key={t.key} style={{ display: "flex", gap: 6, alignItems: "center", marginRight: 12 }}>
              <input type="radio" name="template" style={{ minHeight: 0 }} checked={template === t.key} onChange={() => switchTemplate(t.key)} />
              {t.label}<span className="flag">{slotSize} mm</span><span className="muted">{t.hint}</span>
            </label>
          ))}
          {customs.map((t) => (
            <label key={t.id} style={{ display: "flex", gap: 6, alignItems: "center", marginRight: 12 }}>
              <input type="radio" name="template" style={{ minHeight: 0 }} checked={template === `custom:${t.id}`} onChange={() => switchTemplate(`custom:${t.id}`)} />
              {t.name}<span className="flag">自定义</span>
            </label>
          ))}
        </div>
        <div className="toolbar" style={{ flexWrap: "wrap" }}>
          <strong>打印字段</strong>
          {fields.map((field) => (
            <label key={field.key} style={{ display: "flex", gap: 6, alignItems: "center" }}>
              <input type="checkbox" style={{ minHeight: 0 }} checked={selectedFields.includes(field.key)} disabled={!!custom} onChange={() => toggleField(field.key)} />
              {field.label}
            </label>
          ))}
          <span className="muted">{custom
            ? `字段与顺序由模板「${custom.name}」决定：${custom.fields.map((f) => fields.find((x) => x.key === f.key)?.label ?? f.key).join(" → ")}`
            : template === "name-only" ? "仅名称模板只打印第一个选中字段" : "第一个选中字段作为大字标题，其余逐行"}</span>
        </div>
      </section>

      <section className="panel" style={{ position: "sticky", bottom: 0, zIndex: 2 }}>
        <div className="toolbar">
          <span>已选 <strong>{ids.length}</strong> 条{source === "cells" && byTubeCount && <>（共 <strong>{totalLabels}</strong> 管）</>}</span>
          <span className="muted">双列纸约 {sheets} 张</span>
          <button className="link" onClick={() => { setSelected(new Set()); setPreview(null); }} disabled={!ids.length}>清空选择</button>
          <span className="muted">纸张 {sheetSize} · {media.columns} 列</span>
          <span className="spacer" />
          {source === "cells" && (
            <label style={{ display: "flex", gap: 6, alignItems: "center", cursor: "pointer", marginRight: 12 }}>
              <input
                type="checkbox"
                style={{ minHeight: 0 }}
                checked={byTubeCount}
                onChange={(e) => {
                  setByTubeCount(e.target.checked);
                  setPreview(null);
                }}
              />
              按在库管数打印对应张数（每管一张）
            </label>
          )}
          {source === "reagents" && (
            <label style={{ display: "flex", gap: 6, alignItems: "center", cursor: "pointer", marginRight: 12 }}>
              <input
                type="checkbox"
                style={{ minHeight: 0 }}
                checked={withComponents}
                onChange={(e) => {
                  setWithComponents(e.target.checked);
                  setPreview(null);
                }}
              />
              展开组分管码（含试剂盒内各组分）
            </label>
          )}
          <label className="field">份数
            <input type="number" min={1} max={20} step={1} style={{ width: 80 }} value={copies} onChange={(e) => setCopies(Math.min(20, Math.max(1, Number(e.target.value) || 1)))} />
          </label>
          <label className="field">打印机
            <select
              value={printerId}
              onChange={(e) => {
                const nextId = e.target.value;
                setPrinterId(nextId);
                setPreview(null);
                const p = printers.find((x) => String(x.id) === nextId);
                const qKey = p ? `?printer_id=${encodeURIComponent(p.printer_key)}` : "";
                api<Media>(`/api/v1/label-print/media${qKey}`).then(setMedia, () => {});
              }}
            >
              <option value="">请选择打印机</option>
              {printers.map((printer) => <option key={printer.id} value={printer.id} disabled={!printer.enabled || printer.ready === false}>{printer.name}{printer.ready === false ? `（不可用：${printer.reason || "状态未知"}）` : ""}</option>)}
            </select>
          </label>
          <button className="primary" onClick={() => void makePreview(previewRequest)} disabled={busy !== "" || !ids.length}>预览</button>
        </div>
        <div className="muted">{printers.map((printer) => <span key={printer.id} style={{ marginRight: 14 }}>{printer.name}：{printer.ready === false ? `未就绪${printer.reason ? `（${printer.reason}）` : ""}` : "就绪"}{printer.jobs ? `，队列 ${printer.jobs}` : ""}</span>)}</div>
        {error && <div className="error">{error}</div>}
        {notice && <p role="status">{notice}</p>}
      </section>

      {preview && (
        <section className="panel">
          <div className="toolbar" style={{ flexWrap: "wrap" }}>
            <strong>微调</strong>
            {(["name_pt", "detail_pt"] as const).map((key) => {
              const label = key === "name_pt" ? "名称字号" : "字段字号";
              const disabled = busy === "print" || busy === "save" || (key === "detail_pt" && nameOnly);
              return <div key={key} style={{ display: "flex", gap: 6, alignItems: "center" }}>
                <span>{label}</span>
                <button aria-label={`减小${label}`} disabled={disabled || style[key] <= STYLE_LIMITS[key][0]} onClick={() => setTuning({ ...style, [key]: Math.max(STYLE_LIMITS[key][0], style[key] - 2) })}>−</button>
                <span>{style[key]}</span>
                <button aria-label={`增大${label}`} disabled={disabled || style[key] >= STYLE_LIMITS[key][1]} onClick={() => setTuning({ ...style, [key]: Math.min(STYLE_LIMITS[key][1], style[key] + 2) })}>+</button>
              </div>;
            })}
            {(["name_align", "detail_align"] as const).map((key) => <div key={key} role="group" aria-label={key === "name_align" ? "名称对齐" : "字段对齐"} style={{ display: "flex", gap: 4, alignItems: "center" }}>
              <span>{key === "name_align" ? "名称对齐" : "字段对齐"}</span>
              {ALIGNS.map((align) => <button key={align} className={style[key] === align ? "primary" : ""} aria-pressed={style[key] === align} disabled={busy === "print" || busy === "save" || (key === "detail_align" && nameOnly)} onClick={() => setTuning({ ...style, [key]: align })}>
                {({ left: "左", center: "中", right: "右" } satisfies Record<Align, string>)[align]}
              </button>)}
            </div>)}
            <button onClick={() => setTuning(null)} disabled={!styleChanged || busy === "print" || busy === "save"}>恢复默认</button>
            {isAdmin && template !== "qr-name" && <button onClick={() => void saveTemplate()} disabled={busy !== "" || !previewReady}>存为新模板</button>}
          </div>
          {!previewReady && <p className="muted" role="status">微调尚未完成预览，请等待更新；若更新失败，可点击「预览」重试。</p>}
          <h2>预览</h2>
          <p className="muted">
            共 {preview.count} 个标签，{preview.media_count ?? preview.images.length} 张标签纸；份数 {copies}；
            模板：{preview.template_label ?? TEMPLATES.find((t) => t.key === (preview.template ?? template))?.label ?? template}；
            字段：{preview.fields.map((key) => fields.find((f) => f.key === key)?.label ?? key).join("、")}
          </p>
          <div className="preview-grid">{preview.images.map((image, i) => (
            <figure key={i} className="label-figure">
              <div className="label-frame">
                <span className="label-dim">整张 {(preview.media?.width_mm ?? media.width_mm)} × {(preview.media?.height_mm ?? media.height_mm)} mm</span>
                <img src={`data:image/png;base64,${image}`} alt={`第 ${i + 1} 张标签纸预览`} />
                <span className="label-cut" aria-hidden="true" />
                <span className="label-dim slot">单格 {slotSize} mm</span>
              </div>
              <figcaption className="muted">第 {i + 1} 张标签纸 · 预览按实际比例等比显示</figcaption>
            </figure>
          ))}</div>
          <button className="primary" onClick={() => void print()} disabled={busy !== "" || !printerId || !previewReady}>确认打印（{copies} 份）</button>
        </section>
      )}
    </>
  );
}

// 印空白码（docs/lab-qr-codes.md 3.3）：一次生成 N 张不同的码，贴上后手机扫码绑定
function BlankCodes({ printers, printerId, onClose }: { printers: Printer[]; printerId: string; onClose: () => void }) {
  const [count, setCount] = useState("10");
  const [preset, setPreset] = useState("");
  const [printer, setPrinter] = useState(printerId);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [images, setImages] = useState<string[]>();
  const [error, setError] = useState("");
  async function submit() {
    setBusy(true);
    setError("");
    setMsg("");
    try {
      const r = await api<{ count: number; simulated?: boolean; images?: string[] }>("/api/v1/qr/blank", {
        method: "POST",
        body: JSON.stringify({ count: Number(count), preset_name: preset, printer_id: Number(printer) }),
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
    <div className="dialog-backdrop" onMouseDown={(e) => e.target === e.currentTarget && onClose()}>
      <div className="dialog">
        <h2 style={{ marginTop: 0 }}>印空白码</h2>
        <div className="form-grid">
          <label className="field">张数<input type="number" min={1} max={100} value={count} onChange={(e) => setCount(e.target.value)} /></label>
          <label className="field">预印名称<input value={preset} maxLength={40} placeholder="可空，如 PBS" onChange={(e) => setPreset(e.target.value)} /></label>
          <label className="field wide">
            打印机
            <select value={printer} onChange={(e) => setPrinter(e.target.value)}>
              {printers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
            </select>
          </label>
        </div>
        {error && <div className="error">{error}</div>}
        {msg && <p className="notice">{msg}</p>}
        <SimulatedLabels images={images} />
        <div className="dialog-actions">
          <button onClick={onClose}>关闭</button>
          <button className="primary" disabled={busy || !printer || !(Number(count) >= 1)} onClick={submit}>{busy ? "打印中…" : `打印 ${count || 0} 张`}</button>
        </div>
      </div>
    </div>
  );
}
