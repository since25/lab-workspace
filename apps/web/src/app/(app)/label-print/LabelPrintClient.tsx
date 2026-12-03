"use client";

import Link from "next/link";
import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { api, errText } from "@/lib/client";
import { SimulatedLabels } from "@/app/q/shared";
import { ALIGNS, BUILTIN_STYLES, STYLE_LIMITS, type Align, type LabelStyle } from "@/lib/label-styles";
import type { LabelTemplate } from "@/lib/label-templates";
import type { LabelTextOverride, TemplateKey } from "@/lib/label-sources";
import type { CustomImportOptions, CustomImportPreview } from "@/lib/label-custom-csv";
import { parseMaterialDisplayName, shortLabelText } from "@/lib/short-name";

type SourceKey = "materials" | "freezer" | "freezer_box" | "assets" | "cells" | "reagents" | "custom";
type Item = Record<string, string | number | boolean> & { id: number };
type Field = { key: string; label: string };
type Printer = { id: number; printer_key: string; name: string; enabled: boolean; is_default: boolean; ready?: boolean; reason?: string; jobs?: number; notes?: string };
type Preview = { images: string[]; count: number; media_count?: number; fields: string[]; template?: string; template_label?: string; media?: Media };
type CustomTemplate = LabelTemplate;
type Media = { dpi: number; width_mm: number; height_mm: number; slot_width_mm: number; slot_height_mm: number; columns: number; command_set?: string };
type UploadPreview = Omit<CustomImportPreview, "columns"> & { columns: NonNullable<CustomImportOptions["columns"]> };
type CustomBatch = { id: number; batch_name: string; row_count: number; created_at: string };

const FALLBACK_MEDIA: Media = { dpi: 300, width_mm: 59.5, height_mm: 15.1, slot_width_mm: 29.7, slot_height_mm: 15.1, columns: 2, command_set: "tspl" };

const SOURCES: { key: SourceKey; label: string }[] = [
  { key: "materials", label: "部门物料" },
  { key: "freezer", label: "冰箱样品" },
  { key: "freezer_box", label: "冰箱盒子" },
  { key: "assets", label: "固定资产" },
  { key: "cells", label: "细胞冻存" },
  { key: "reagents", label: "试剂实物" },
  { key: "custom", label: "自定义批次" },
];

const TEMPLATES: { key: string; label: string; hint: string }[] = [
  { key: "qr-name", label: "二维码 + 文字", hint: "扫码查看与登记" },
  { key: "name-detail", label: "名称 + 字段", hint: "大字标题，逐行字段" },
  { key: "uniform", label: "等宽全字段", hint: "字号一致，更紧凑" },
  { key: "name-only", label: "仅名称", hint: "超大字号，货架/抽屉" },
];

const QR_SOURCES: SourceKey[] = ["freezer_box", "freezer", "cells", "reagents"];
const templatesFor = (source: SourceKey) =>
  source === "freezer_box" ? TEMPLATES.filter((t) => t.key === "qr-name") : TEMPLATES.filter((t) => t.key !== "qr-name" || QR_SOURCES.includes(source));
const defaultTemplate = (source: SourceKey) => (source === "freezer_box" || source === "reagents" || source === "freezer" ? "qr-name" : "name-detail");

const DEFAULT_FIELDS: Record<SourceKey, string[]> = {
  materials: ["item_name", "brand", "spec_model"],
  freezer: ["name", "project_no", "sample_type"],
  freezer_box: ["name", "position"],
  assets: ["asset_name", "asset_code", "spec_model"],
  cells: ["cell_name", "passage", "frozen_on", "location", "depositor"],
  reagents: ["name", "received_on", "expires_on"],
  custom: [],
};

// 左栏表格精简列宽，防止 7 列挤在一起互相遮罩
const COL_WIDTH: Record<string, string> = {
  item_name: "42%",
  name: "36%",
  asset_name: "34%",
  cell_name: "28%",
  brand: "16%",
  spec_model: "24%",
  material_code: "18%",
  project_no: "16%",
  sample_type: "14%",
  location: "28%",
  stored_on: "16%",
  sample_count: "16%",
  asset_code: "18%",
  user_name: "16%",
  passage: "12%",
  depositor: "14%",
  frozen_on: "16%",
  tube_count: "10%",
  catalog_no: "16%",
  spec: "16%",
  component_codes: "14%",
  place: "22%",
  expires_on: "15%",
  status_label: "12%",
};

// 从某来源当前可见列中收窄最关键的 3-4 列展示在左栏，避免水平挤爆
function compactColumns(source: SourceKey, cols: Field[]): Field[] {
  if (source === "materials") return cols.filter((c) => ["item_name", "brand", "spec_model"].includes(c.key));
  if (source === "reagents") return cols.filter((c) => ["name", "brand", "spec", "status_label"].includes(c.key));
  if (source === "cells") return cols.filter((c) => ["cell_name", "passage", "location", "tube_count"].includes(c.key));
  if (source === "freezer") return cols.filter((c) => ["name", "project_no", "location"].includes(c.key));
  if (source === "assets") return cols.filter((c) => ["asset_name", "asset_code", "location"].includes(c.key));
  return cols;
}

function primaryTextOf(source: SourceKey, item: Item, firstFieldKey?: string): string {
  if (source === "materials") return String(item.item_name ?? "");
  if (source === "assets") return String(item.asset_name ?? "");
  if (source === "cells") return String(item.cell_name ?? "");
  if (source === "custom") return String((firstFieldKey ? item[firstFieldKey] : item.title) ?? item.title ?? "");
  return String(item.name ?? "");
}

function shouldSuggestShort(raw: string): boolean {
  const clean = raw.replace(/\s+/g, " ").trim();
  return clean.includes("|") || clean.length > 20;
}

function newRequestId() {
  return typeof crypto !== "undefined" && crypto.randomUUID ? crypto.randomUUID() : `${Date.now()}-${Math.random()}`;
}

export default function LabelPrintClient({ isAdmin }: { isAdmin: boolean }) {
  const [source, setSource] = useState<SourceKey>("materials");
  const [items, setItems] = useState<Item[]>([]);
  const [fields, setFields] = useState<Field[]>([]);
  const [columns, setColumns] = useState<Field[]>([]);
  const [selectedFields, setSelectedFields] = useState<string[]>(DEFAULT_FIELDS.materials);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  // 跨页保留已选记录的快照，便于在右栏待打队列中展示和编辑短名
  const [itemCache, setItemCache] = useState<Record<number, Item>>({});
  // 逐条覆盖（主行短名 + 副行），只对已编辑/自动精简的记录保存
  const [overrides, setOverrides] = useState<Record<number, LabelTextOverride>>({});
  const [q, setQ] = useState("");
  const [printers, setPrinters] = useState<Printer[]>([]);
  const [printerId, setPrinterId] = useState("");
  const [blankOpen, setBlankOpen] = useState(false);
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
  const sheets = Math.ceil(totalLabels / Math.max(1, media.columns || 2)) * copies;
  const custom = template.startsWith("custom:") ? customs.find((t) => `custom:${t.id}` === template) : undefined;

  const baseTemplate = custom?.base_template ?? (template.startsWith("custom:") ? "name-detail" : template as TemplateKey);
  const defaultStyle: LabelStyle = custom
    ? { name_pt: custom.name_pt, detail_pt: custom.detail_pt, line_gap: custom.line_gap, name_align: custom.name_align, detail_align: custom.detail_align }
    : BUILTIN_STYLES[baseTemplate];
  const style = tuning ?? defaultStyle;
  const styleChanged = (Object.keys(defaultStyle) as (keyof LabelStyle)[]).some((key) => style[key] !== defaultStyle[key]);
  const nameOnly = baseTemplate === "name-only";

  // 计算每条已选记录的默认自动短名（不必靠 useEffect setState）
  const autoShortFor = useCallback((id: number): LabelTextOverride | undefined => {
    const item = itemCache[id];
    if (!item) return undefined;
    const raw = primaryTextOf(source, item, selectedFields[0]);
    return shouldSuggestShort(raw) ? { sample: shortLabelText(raw, 18) } : undefined;
  }, [itemCache, source, selectedFields]);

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
      if (template.startsWith("custom:") && !templateData.templates.some((t) => `custom:${t.id}` === template)) {
        setTemplate(defaultTemplate(nextSource));
        setTuning(null);
        setPreview(null);
      }
      setItems(itemData.items);
      setItemCache((prev) => {
        const merged = { ...prev };
        for (const it of itemData.items) merged[it.id] = it;
        return merged;
      });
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

  useEffect(() => {
    const sp = new URLSearchParams(window.location.search);
    const from = sp.get("source") as SourceKey | null;
    if (from && SOURCES.some((s) => s.key === from)) {
      const urlIds = (sp.get("ids") ?? sp.get("id") ?? "").split(",").map(Number).filter((n) => Number.isSafeInteger(n) && n > 0);
      /* eslint-disable react-hooks/set-state-in-effect */
      setSource(from);
      setTemplate(defaultTemplate(from));
      if (from !== "custom") setSelectedFields(DEFAULT_FIELDS[from]);
      if (urlIds.length) setSelected(new Set(urlIds));
      /* eslint-enable react-hooks/set-state-in-effect */
      if (from === "custom") {
        const bid = Number(sp.get("batch_id"));
        if (Number.isSafeInteger(bid) && bid > 0) setSelectedBatchId(bid); // eslint-disable-line react-hooks/set-state-in-effect
        void load("custom", 1, 20, "", Number.isSafeInteger(bid) && bid > 0 ? bid : null);
      } else {
        void load(from, 1, 20);
      }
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
    setItemCache({});
    setOverrides({});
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
    setItemCache({});
    setOverrides({});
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
      setItemCache({});
      setOverrides({});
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
        it.id === itemId ? { ...it, [key]: nextVal, ...(columns[0]?.key === key ? { title: nextVal } : {}) } : it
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
      setItems((prev) => prev.map((it) => (it.id === itemId ? { ...it, [key]: target[key] } : it)));
    }
  }

  function toggleField(key: string) {
    setSelectedFields((old) => {
      if (old.includes(key)) {
        if (old.length <= 1) return old; // 至少保留 1 个字段
        return old.filter((v) => v !== key);
      }
      return [...old, key];
    });
  }

  function toggleItem(id: number) {
    setSelected((old) => {
      const next = new Set(old);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }

  function toggleAll() {
    setSelected((old) => {
      const next = new Set(old);
      if (allSelected) items.forEach((item) => next.delete(item.id));
      else items.forEach((item) => next.add(item.id));
      return next;
    });
  }

  function switchTemplate(key: string) {
    setTemplate(key);
    setTuning(null);
    const picked = customs.find((t) => `custom:${t.id}` === key);
    if (picked) setSelectedFields(picked.fields.map((f) => f.key));
  }

  function templateBody() {
    return { ...(custom ? { template_id: custom.id } : { template }), ...(styleChanged ? { style_override: style } : {}) };
  }

  // 把手动覆写与自动短名合并发往服务端（无需在 effect 中同步写入 state）
  const activeOverrides = useMemo(() => {
    const out: Record<string, LabelTextOverride> = {};
    let count = 0;
    for (const id of ids) {
      const ov = overrides[id] ?? autoShortFor(id);
      if (ov && (ov.sample !== undefined || ov.note !== undefined)) {
        out[String(id)] = ov;
        count++;
      }
    }
    return count > 0 ? out : undefined;
  }, [ids, overrides, autoShortFor]);

  const previewRequest = useMemo(() => JSON.stringify({
    source,
    ids,
    fields: selectedFields,
    by_tube_count: byTubeCount,
    with_components: withComponents,
    ...(activeOverrides ? { overrides: activeOverrides } : {}),
    printer_id: printers.find((p) => String(p.id) === printerId)?.printer_key,
    ...templateBody(),
  // eslint-disable-next-line react-hooks/exhaustive-deps
  }), [source, ids, selectedFields, byTubeCount, withComponents, activeOverrides, printers, printerId, template, style, styleChanged, custom]);

  const previewReady = preview?.requestBody === previewRequest;

  const makePreview = useCallback(async (requestBody: string) => {
    const request = JSON.parse(requestBody) as { ids: number[]; fields: string[] };
    if (!request.ids.length || !request.fields.length) return;
    previewController.current?.abort();
    const controller = new AbortController();
    previewController.current = controller;
    setBusy("preview");
    setError("");
    try {
      const result = await api<Preview>("/api/v1/label-print/preview", {
        method: "POST", body: requestBody, signal: controller.signal,
      });
      if (!controller.signal.aborted) setPreview({ ...result, requestBody });
    } catch (e) {
      if (!controller.signal.aborted) setError(errText(e));
    } finally {
      if (previewController.current === controller) setBusy("");
    }
  }, []);

  // 选中记录或调整模板/字段/短名后自动防抖生成预览，真正所见即所得
  useEffect(() => {
    previewController.current?.abort();
    if (!ids.length || !selectedFields.length) return;
    if (preview?.requestBody === previewRequest) return;
    const timer = window.setTimeout(() => { void makePreview(previewRequest); }, 350);
    return () => window.clearTimeout(timer);
  }, [ids.length, selectedFields.length, previewRequest, preview?.requestBody, makePreview]);

  const shownPreview = ids.length && selectedFields.length ? preview : null;

  async function saveTemplate() {
    const name = window.prompt("新模板名称");
    if (name === null) return;
    if (!name.trim()) return setError("模板名称不能为空");
    setBusy("save"); setError(""); setNotice("");
    try {
      const result = await api<{ template: CustomTemplate }>("/api/v1/admin/label-templates", {
        method: "POST",
        body: JSON.stringify({
          source, name: name.trim(), base_template: baseTemplate, ...style,
          fields: custom?.fields ?? selectedFields.map((key, i) => ({ key, prefix: i === 0 ? "" : `${fields.find((f) => f.key === key)?.label ?? key}：` })),
        }),
      });
      const data = await api<{ templates: CustomTemplate[] }>(`/api/v1/label-print/templates?source=${source}`);
      setCustoms(data.templates);
      setTemplate(`custom:${result.template.id}`);
      setSelectedFields(result.template.fields.map((f) => f.key));
      setTuning(null);
      setNotice(`已保存并选用模板「${result.template.name}」`);
    } catch (e) { setError(errText(e)); }
    finally { setBusy(""); }
  }

  async function print() {
    setError(""); setNotice("");
    if (!ids.length) return setError("请先勾选要打印的记录");
    if (!printerId) return setError("请先选择打印机");
    setBusy("print");
    try {
      const result = await api<{ message?: string; sent?: number; printer?: string; simulated?: boolean; images?: string[] }>("/api/v1/label-print/print", {
        method: "POST",
        body: JSON.stringify({
          request_id: newRequestId(),
          source, ids, fields: selectedFields, by_tube_count: byTubeCount, with_components: withComponents,
          ...(activeOverrides ? { overrides: activeOverrides } : {}),
          ...templateBody(), printer_id: Number(printerId), copies,
        }),
      });
      setNotice(`${result.message || `已送出 ${result.sent ?? totalLabels} 张`}，打印机：${result.printer || "已选设备"}`);
    } catch (e) { setError(errText(e)); }
    finally { setBusy(""); }
  }

  const shownCols = useMemo(() => compactColumns(source, columns), [source, columns]);
  const curMedia = preview?.media ?? media;
  const slotSize = `${Math.round(curMedia.slot_width_mm)} × ${Math.round(curMedia.slot_height_mm)}`;

  const cellText = (item: Item, key: string) => {
    const raw = String(item[key] ?? "");
    if (source === "materials" && key === "item_name") {
      return parseMaterialDisplayName(raw).short || "—";
    }
    return raw || "—";
  };

  return (
    <>
      <div style={{ display: "flex", alignItems: "center", gap: 12, marginBottom: 10, flexWrap: "wrap" }}>
        <h1 style={{ margin: 0 }}>标签打印</h1>
        <span className="spacer" style={{ flex: 1 }} />
        <button title="先印码，贴上后手机扫码绑定" onClick={() => setBlankOpen(true)} disabled={!printers.length}>
          ▦ 印空白码
        </button>
      </div>

      <div className="tabs" role="tablist">
        {SOURCES.map((s) => (
          <button
            key={s.key}
            role="tab"
            aria-selected={s.key === source}
            className={s.key === source ? "active" : ""}
            onClick={() => switchSource(s.key)}
            disabled={busy === "load" || uploading}
          >
            {s.label}
          </button>
        ))}
      </div>

      {source === "cells" && (
        <div className="notice" style={{ display: "flex", alignItems: "center", gap: 10, flexWrap: "wrap", padding: "8px 12px" }}>
          <span>新冻存细胞可直接一次打印 N 份同码标签，冻存时扫码补录。</span>
          <Link href="/cells" style={{ fontWeight: 600 }}>前往「细胞冻存」→</Link>
        </div>
      )}
      {blankOpen && <BlankCodes printers={printers} printerId={printerId} onClose={() => setBlankOpen(false)} />}

      <div className="lp-studio">
        {/* 左栏：选记录区 */}
        <div>
          <div className="panel" style={{ padding: "12px 14px", marginBottom: 12 }}>
            <div className="toolbar" style={{ marginBottom: source === "custom" ? 10 : 0 }}>
              <input
                style={{ flex: "1 1 200px" }}
                value={q}
                placeholder="搜索名称 / 编码 / 品牌 / 位置…"
                onChange={(e) => setQ(e.target.value)}
                onKeyDown={(e) => { if (e.key === "Enter") void load(source, 1, pageSize); }}
              />
              <button onClick={() => void load(source, 1, pageSize)} disabled={busy === "load"}>搜索</button>
              {source === "cells" && (
                <label className="check" style={{ fontSize: 13 }}>
                  <input
                    type="checkbox"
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
              <select
                value={pageSize}
                aria-label="每页条数"
                onChange={(e) => { const size = Number(e.target.value); setPageSize(size); void load(source, 1, size); }}
              >
                {[20, 50, 100].map((size) => <option key={size} value={size}>{size}/页</option>)}
              </select>
            </div>

            {source === "custom" && (
              <div className="toolbar" style={{ borderTop: "1px solid var(--border-soft)", paddingTop: 10, marginBottom: 0 }}>
                <select
                  value={selectedBatchId ?? ""}
                  onChange={(e) => handleBatchChange(Number(e.target.value))}
                  disabled={busy === "load" || uploading}
                  style={{ flex: "1 1 200px" }}
                >
                  {!batches.length && <option value="">暂无已上传批次</option>}
                  {batches.map((b) => (
                    <option key={b.id} value={b.id}>{b.batch_name}（{b.row_count} 条）</option>
                  ))}
                </select>
                <button type="button" className="primary" onClick={() => setUploadOpen(!uploadOpen)} disabled={uploading || busy === "load"}>
                  {uploadOpen ? "收起上传" : "上传新批次"}
                </button>
                {!!selectedBatchId && (
                  <button type="button" className="danger" disabled={busy === "load" || uploading} onClick={() => void handleDeleteBatch()}>
                    删除批次
                  </button>
                )}
              </div>
            )}
          </div>

          {source === "custom" && uploadOpen && (
            <section className="panel" aria-label="上传新批次" style={{ marginBottom: 12 }}>
              <fieldset disabled={uploading} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
                <div className="toolbar">
                  <label className="field">选择文件（.xlsx / .csv / .tsv）
                    <input ref={uploadFileInput} type="file" accept=".xlsx,.csv,.tsv,.txt" onChange={(e) => {
                      setUploadFile(e.target.files?.[0] ?? null);
                      setUploadText(""); setUploadPreview(null); setUploadNameEdited(false); setUploadName("");
                    }} />
                  </label>
                </div>
                <label className="field">或粘贴表格（从 Excel / WPS 复制）
                  <textarea rows={3} value={uploadText} style={{ width: "100%" }} onChange={(e) => {
                    setUploadText(e.target.value); setUploadFile(null); setUploadPreview(null); setUploadNameEdited(false); setUploadName("");
                    if (uploadFileInput.current) uploadFileInput.current.value = "";
                  }} />
                </label>
                <div className="toolbar" style={{ marginTop: 8 }}>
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
                    </div>
                    <div className="table-wrap" style={{ marginBottom: 8 }}>
                      <table className="table-compact">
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
                            <input aria-label={`第 ${column.index + 1} 列名称`} value={column.name} disabled={!column.keep} style={{ width: 90, margin: "4px 0" }} onChange={(e) => {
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
                            <td key={column.index} style={{ opacity: column.keep ? 1 : 0.4 }}>{row[colIndex] || "—"}</td>
                          ))}</tr>
                        ))}</tbody>
                      </table>
                    </div>
                    <button className="primary" onClick={() => void commitUpload()} disabled={!uploadPreview.total_rows || !uploadPreview.columns.some((column) => column.keep)}>
                      确认导入
                    </button>
                  </>
                )}
              </fieldset>
            </section>
          )}

          {/* 固定列宽表格：彻底杜绝超长文本跨列遮罩 */}
          <div className="table-wrap">
            <table className="table-compact lp-table">
              <thead>
                <tr>
                  <th style={{ width: 38 }}>
                    <input type="checkbox" aria-label="全选当前页" style={{ minHeight: 0 }} checked={allSelected} onChange={toggleAll} />
                  </th>
                  {shownCols.map((c) => (
                    <th key={c.key} style={COL_WIDTH[c.key] ? { width: COL_WIDTH[c.key] } : undefined}>{c.label}</th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {items.map((item) => {
                  const isSel = selected.has(item.id);
                  return (
                    <tr
                      key={item.id}
                      className={isSel ? "lp-row-selected" : undefined}
                      onClick={(e) => {
                        if ((e.target as HTMLElement).tagName === "INPUT") return;
                        toggleItem(item.id);
                      }}
                    >
                      <td onClick={(e) => e.stopPropagation()}>
                        <input
                          type="checkbox"
                          aria-label={`选择 ${String(item[shownCols[0]?.key] ?? item.id)}`}
                          style={{ minHeight: 0 }}
                          checked={isSel}
                          onChange={() => toggleItem(item.id)}
                        />
                      </td>
                      {shownCols.map((c, idx) => {
                        const isEditing = source === "custom" && editingCell?.id === item.id && editingCell?.key === c.key;
                        const rawVal = String(item[c.key] ?? "");
                        const shown = cellText(item, c.key);
                        return (
                          <td
                            key={c.key}
                            title={rawVal}
                            className={c.key.includes("code") ? "mono" : undefined}
                            style={isEditing ? { padding: "2px 4px" } : undefined}
                            onDoubleClick={source === "custom" ? (e) => {
                              e.stopPropagation();
                              setEditingCell({ id: item.id, key: c.key });
                              setEditDraft(rawVal);
                            } : undefined}
                          >
                            {isEditing ? (
                              <input
                                autoFocus
                                value={editDraft}
                                style={{ width: "100%", minHeight: 26, padding: "2px 6px", fontSize: 13 }}
                                onClick={(e) => e.stopPropagation()}
                                onChange={(e) => setEditDraft(e.target.value)}
                                onKeyDown={(e) => {
                                  if (e.key === "Enter") {
                                    e.preventDefault();
                                    void saveCellEdit(item.id, c.key, editDraft);
                                  } else if (e.key === "Escape") {
                                    setEditingCell(null);
                                  }
                                }}
                                onBlur={() => void saveCellEdit(item.id, c.key, editDraft)}
                              />
                            ) : (
                              <>
                                {shown}
                                {source === "cells" && idx === 0 && item.entry_status === "pending" && (
                                  <span className="flag" style={{ marginLeft: 6 }}>待补录</span>
                                )}
                              </>
                            )}
                          </td>
                        );
                      })}
                    </tr>
                  );
                })}
                {!items.length && (
                  <tr><td colSpan={shownCols.length + 1} className="muted">没有符合条件的可打印记录</td></tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="pager">
            <button onClick={() => void load(source, page - 1, pageSize)} disabled={busy === "load" || page <= 1}>上一页</button>
            <span className="muted">第 {page} / {pages} 页 · 共 {total} 条</span>
            <button onClick={() => void load(source, page + 1, pageSize)} disabled={busy === "load" || page >= pages}>下一页</button>
            {source === "custom" && <span className="muted" style={{ marginLeft: "auto", fontSize: 12 }}>双击单元格可在线修改</span>}
          </div>
        </div>

        {/* 右栏：吸顶打印工作台 */}
        <aside className="lp-workbench">
          {/* 1. 待打队列（含短名称即时编辑） */}
          <section className="panel" style={{ marginBottom: 0 }}>
            <div style={{ display: "flex", alignItems: "center", gap: 8, marginBottom: 8 }}>
              <h2 style={{ margin: 0, fontSize: 15 }}>待打队列（{ids.length} 条 · 约 {sheets} 张纸）</h2>
              <span className="spacer" style={{ flex: 1 }} />
              {ids.length > 0 && (
                <button className="link" style={{ fontSize: 12 }} onClick={() => { setSelected(new Set()); setOverrides({}); setPreview(null); }}>
                  清空
                </button>
              )}
            </div>

            {source === "cells" && (
              <label className="check" style={{ marginBottom: 8, fontSize: 13 }}>
                <input type="checkbox" checked={byTubeCount} onChange={(e) => setByTubeCount(e.target.checked)} />
                按在库管数展开打印（共 {totalLabels} 管）
              </label>
            )}
            {source === "reagents" && (
              <label className="check" style={{ marginBottom: 8, fontSize: 13 }}>
                <input type="checkbox" checked={withComponents} onChange={(e) => setWithComponents(e.target.checked)} />
                展开组分管码（含试剂盒各组分）
              </label>
            )}

            {!ids.length ? (
              <p className="muted" style={{ margin: 0, fontSize: 13 }}>请在左侧列表点击或勾选要打印的记录；超长名称会自动精简为标签短名，也可在此直接改字。</p>
            ) : (
              <div className="lp-queue-list">
                {ids.map((id) => {
                  const item = itemCache[id];
                  const rawPrimary = item ? primaryTextOf(source, item, selectedFields[0]) : `#${id}`;
                  const ov = overrides[id] ?? autoShortFor(id);
                  const sampleVal = ov?.sample ?? rawPrimary;
                  const noteVal = ov?.note ?? "";
                  const trimmed = shouldSuggestShort(rawPrimary);
                  return (
                    <div key={id} className="lp-queue-item">
                      <div className="lp-queue-head">
                        <span className="cell-trunc md muted" title={rawPrimary}>
                          {trimmed && <span className="tag">已精简</span>}
                          {rawPrimary}
                        </span>
                        <span className="row-actions">
                          <span className={sampleVal.length > 20 ? "lp-char-warn" : "muted"}>{sampleVal.length}字</span>
                          <button
                            type="button"
                            className="btn-xs ghost"
                            title="移出队列"
                            onClick={() => toggleItem(id)}
                          >
                            ×
                          </button>
                        </span>
                      </div>
                      <div className="lp-queue-inputs">
                        <input
                          value={sampleVal}
                          placeholder="标签主行文字"
                          onChange={(e) => setOverrides((prev) => ({ ...prev, [id]: { ...prev[id], sample: e.target.value } }))}
                        />
                        <input
                          value={noteVal}
                          placeholder="副行覆盖（留空用选中字段）"
                          onChange={(e) => {
                            const val = e.target.value;
                            setOverrides((prev) => ({ ...prev, [id]: { ...prev[id], note: val || undefined } }));
                          }}
                        />
                      </div>
                    </div>
                  );
                })}
              </div>
            )}
          </section>

          {/* 2. 模板与字段 */}
          <section className="panel" style={{ marginBottom: 0 }}>
            <div className="lp-tpl-grid" style={{ marginBottom: 10 }}>
              {templatesFor(source).map((t) => (
                <button
                  key={t.key}
                  type="button"
                  className={`lp-tpl-btn${template === t.key ? " active" : ""}`}
                  onClick={() => switchTemplate(t.key)}
                >
                  <strong>{t.label}</strong>
                  <span>{t.hint} · {slotSize}mm</span>
                </button>
              ))}
              {customs.map((t) => (
                <button
                  key={t.id}
                  type="button"
                  className={`lp-tpl-btn${template === `custom:${t.id}` ? " active" : ""}`}
                  onClick={() => switchTemplate(`custom:${t.id}`)}
                >
                  <strong>{t.name}</strong>
                  <span>自定义模板</span>
                </button>
              ))}
            </div>

            <div className="lp-field-chips">
              {fields.map((field) => {
                const active = selectedFields.includes(field.key);
                return (
                  <button
                    key={field.key}
                    type="button"
                    disabled={!!custom}
                    className={`lp-field-chip${active ? " active" : ""}`}
                    onClick={() => toggleField(field.key)}
                  >
                    {active ? "✓ " : ""}{field.label}
                  </button>
                );
              })}
            </div>

            <details className="lp-details" style={{ marginTop: 8 }}>
              <summary>字号与对齐微调{styleChanged ? "（已修改）" : ""}</summary>
              <div className="lp-details-body">
                {(["name_pt", "detail_pt"] as const).map((key) => {
                  const label = key === "name_pt" ? "名称字号" : "字段字号";
                  const disabled = busy === "print" || busy === "save" || (key === "detail_pt" && nameOnly);
                  return (
                    <div key={key} style={{ display: "flex", gap: 6, alignItems: "center", fontSize: 13 }}>
                      <span style={{ width: 64 }}>{label}</span>
                      <button type="button" className="btn-xs" disabled={disabled || style[key] <= STYLE_LIMITS[key][0]} onClick={() => setTuning({ ...style, [key]: Math.max(STYLE_LIMITS[key][0], style[key] - 2) })}>−</button>
                      <span style={{ minWidth: 24, textAlign: "center" }}>{style[key]}</span>
                      <button type="button" className="btn-xs" disabled={disabled || style[key] >= STYLE_LIMITS[key][1]} onClick={() => setTuning({ ...style, [key]: Math.min(STYLE_LIMITS[key][1], style[key] + 2) })}>+</button>
                    </div>
                  );
                })}
                {(["name_align", "detail_align"] as const).map((key) => (
                  <div key={key} style={{ display: "flex", gap: 4, alignItems: "center", fontSize: 13 }}>
                    <span style={{ width: 64 }}>{key === "name_align" ? "名称对齐" : "字段对齐"}</span>
                    {ALIGNS.map((align) => (
                      <button
                        key={align}
                        type="button"
                        className={`btn-xs${style[key] === align ? " primary" : ""}`}
                        disabled={busy === "print" || busy === "save" || (key === "detail_align" && nameOnly)}
                        onClick={() => setTuning({ ...style, [key]: align })}
                      >
                        {({ left: "左", center: "中", right: "右" } satisfies Record<Align, string>)[align]}
                      </button>
                    ))}
                  </div>
                ))}
                <div style={{ display: "flex", gap: 8 }}>
                  <button type="button" className="btn-xs" onClick={() => setTuning(null)} disabled={!styleChanged}>恢复默认</button>
                  {isAdmin && template !== "qr-name" && (
                    <button type="button" className="btn-xs" onClick={() => void saveTemplate()} disabled={busy !== "" || !previewReady}>存为新模板</button>
                  )}
                </div>
              </div>
            </details>
          </section>

          {/* 3. 实时预览 + 4. 一键打印 */}
          <section className="panel" style={{ marginBottom: 0 }}>
            <div style={{ display: "flex", alignItems: "center", justifyContent: "space-between", marginBottom: 8 }}>
              <strong style={{ fontSize: 14 }}>实时预览</strong>
              <span className="muted" style={{ fontSize: 12 }}>
                {busy === "preview" ? "正在渲染…" : shownPreview ? `共 ${shownPreview.count} 枚 · ${shownPreview.media_count ?? shownPreview.images.length} 张纸（${slotSize}mm）` : `单格 ${slotSize} mm`}
              </span>
            </div>

            {shownPreview && shownPreview.images.length > 0 ? (
              <div className="lp-preview-box lp-preview-grid" style={{ marginBottom: 10 }}>
                {shownPreview.images.map((image, i) => (
                  <div key={i} className="label-frame" style={{ width: "100%" }}>
                    <img src={`data:image/png;base64,${image}`} alt={`第 ${i + 1} 张标签纸预览`} />
                    <span className="label-cut" aria-hidden="true" />
                  </div>
                ))}
              </div>
            ) : (
              <div className="lp-preview-box muted" style={{ fontSize: 13, marginBottom: 10, textAlign: "center", padding: 18 }}>
                {ids.length ? (busy === "preview" ? "正在生成标签预览…" : "等待预览") : "勾选左侧记录后自动预览"}
              </div>
            )}

            <div className="form-grid" style={{ marginBottom: 10 }}>
              <label className="field">
                打印机
                <select
                  value={printerId}
                  onChange={(e) => {
                    const nextId = e.target.value;
                    setPrinterId(nextId);
                    const p = printers.find((x) => String(x.id) === nextId);
                    const qKey = p ? `?printer_id=${encodeURIComponent(p.printer_key)}` : "";
                    api<Media>(`/api/v1/label-print/media${qKey}`).then(setMedia, () => {});
                  }}
                >
                  <option value="">请选择打印机</option>
                  {printers.map((printer) => (
                    <option key={printer.id} value={printer.id} disabled={!printer.enabled || printer.ready === false}>
                      {printer.name}{printer.ready === false ? `（${printer.reason || "未就绪"}）` : ""}
                    </option>
                  ))}
                </select>
              </label>
              <label className="field">
                份数
                <input type="number" min={1} max={20} step={1} value={copies} onChange={(e) => setCopies(Math.min(20, Math.max(1, Number(e.target.value) || 1)))} />
              </label>
            </div>

            {error && <div className="error">{error}</div>}
            {notice && <div className="notice" role="status">{notice}</div>}

            <button
              type="button"
              className="primary"
              style={{ width: "100%", minHeight: 38 }}
              onClick={() => void print()}
              disabled={busy === "print" || !ids.length || !printerId}
            >
              {busy === "print" ? "发送打印中…" : `确认打印（${totalLabels} 枚 × ${copies} 份）`}
            </button>
          </section>
        </aside>
      </div>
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
