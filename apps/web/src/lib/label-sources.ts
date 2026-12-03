import { HttpError, str } from "./http";
import { displayDepartments } from "./materials-data";
import { assetDisplayDepartments } from "./assets-list";
import { formatLocation } from "./freezer";
import { canViewAllFreezer, type SessionUser } from "./auth";
import type { MaterialQuery } from "./materials-list";
import { withTransaction } from "./db";
import { ensureCode, publicBase, type QrKind } from "./qr";
import { buildQrLabelRow, formatPassage, shortPosition } from "./qr-label-format";

// 标签打印的数据来源：部门物料、冰箱样品、冰箱盒子（二维码）、固定资产、细胞冻存、试剂实物、自定义 CSV。
// 每个来源声明可打印字段（同时作为表格列）和取数 SQL，页面与接口都按这里生成，
// 新增来源只需要在 SOURCES 里加一项并补 FROM / WHERE 分支。
export type SourceKey = "materials" | "freezer" | "freezer_box" | "assets" | "cells" | "reagents" | "custom";
export type SourceField = { key: string; label: string };
export type SourceItem = Record<string, string | number | boolean> & { id: number };

export type SourceDef = {
  key: SourceKey;
  label: string;
  fields: SourceField[];
  columns: SourceField[];
};

export const SOURCES: SourceDef[] = [
  {
    key: "materials",
    label: "部门物料",
    fields: [
      { key: "item_name", label: "物料名称" },
      { key: "material_code", label: "物料编码" },
      { key: "spec_model", label: "规格型号" },
      { key: "brand", label: "品牌" },
      { key: "department", label: "部门" },
      { key: "unit", label: "单位" },
    ],
    columns: [
      { key: "item_name", label: "名称" },
      { key: "material_code", label: "物料编码" },
      { key: "brand", label: "品牌" },
      { key: "spec_model", label: "规格型号" },
      { key: "department", label: "部门" },
    ],
  },
  {
    key: "freezer",
    label: "冰箱样品",
    fields: [
      { key: "name", label: "样品信息" },
      { key: "project_no", label: "项目号" },
      { key: "sample_type", label: "样品类型" },
      { key: "location", label: "位置" },
      { key: "stored_on", label: "存入日期" },
      { key: "remarks", label: "备注" },
    ],
    columns: [
      { key: "name", label: "样品信息" },
      { key: "project_no", label: "项目号" },
      { key: "sample_type", label: "样品类型" },
      { key: "location", label: "位置" },
      { key: "stored_on", label: "存入日期" },
    ],
  },
  {
    // 盒子二维码标签（docs/freezer-box-qr.md）：只用「二维码 + 盒名」模板，二维码内容为盒子页网址
    key: "freezer_box",
    label: "冰箱盒子",
    fields: [
      { key: "name", label: "盒子名" },
      { key: "position", label: "位置" },
    ],
    columns: [
      { key: "name", label: "盒子名" },
      { key: "location", label: "位置" },
      { key: "sample_count", label: "在库管数" },
    ],
  },
  {
    key: "assets",
    label: "固定资产",
    fields: [
      { key: "asset_name", label: "资产名称" },
      { key: "asset_code", label: "资产编号" },
      { key: "spec_model", label: "规格型号" },
      { key: "location", label: "存放地点" },
      { key: "user_name", label: "使用人" },
      { key: "department", label: "使用部门" },
    ],
    columns: [
      { key: "asset_name", label: "名称" },
      { key: "asset_code", label: "资产编号" },
      { key: "spec_model", label: "规格型号" },
      { key: "location", label: "存放地点" },
      { key: "user_name", label: "使用人" },
    ],
  },
  {
    key: "cells",
    label: "细胞冻存",
    fields: [
      { key: "cell_name", label: "细胞名称" },
      { key: "passage", label: "代次" },
      { key: "frozen_on", label: "冻存日期" },
      { key: "location", label: "位置" },
      { key: "depositor", label: "冻存人" },
      { key: "density", label: "细胞密度" },
      { key: "source", label: "来源" },
      { key: "freezing_medium", label: "冻存液" },
      { key: "tube_count", label: "管数" },
      { key: "remarks", label: "备注" },
    ],
    columns: [
      { key: "cell_name", label: "细胞名称" },
      { key: "passage", label: "代次" },
      { key: "location", label: "位置" },
      { key: "depositor", label: "冻存人" },
      { key: "frozen_on", label: "冻存日期" },
      { key: "tube_count", label: "管数" },
    ],
  },
  {
    key: "reagents",
    label: "试剂实物",
    fields: [
      { key: "name", label: "试剂名称" },
      { key: "brand", label: "品牌" },
      { key: "catalog_no", label: "货号" },
      { key: "spec", label: "规格" },
      { key: "received_on", label: "入库/配制日期" },
      { key: "expires_on", label: "有效期" },
      { key: "place", label: "位置" },
      { key: "operator", label: "经手人" },
      { key: "status_label", label: "状态" },
    ],
    columns: [
      { key: "name", label: "试剂名称" },
      { key: "brand", label: "品牌" },
      { key: "catalog_no", label: "货号" },
      { key: "spec", label: "规格" },
      { key: "component_codes", label: "组分" },
      { key: "place", label: "位置" },
      { key: "expires_on", label: "有效期" },
      { key: "status_label", label: "状态" },
    ],
  },
  {
    key: "custom",
    label: "自定义 CSV",
    fields: [
      { key: "title", label: "标题" },
      { key: "col2", label: "第2列" },
      { key: "col3", label: "第3列" },
    ],
    columns: [
      { key: "title", label: "标题" },
      { key: "col2", label: "第2列" },
    ],
  },
];

export const TEMPLATES = [
  { key: "name-detail", label: "名称 + 字段", hint: "名称大字，其余字段逐行；最常用" },
  { key: "uniform", label: "等宽全字段", hint: "名称与字段同字号，信息更紧凑" },
  { key: "name-only", label: "仅名称", hint: "超大名称，适合货架、抽屉" },
  { key: "qr-name", label: "二维码 + 文字", hint: "左侧二维码，手机扫码查看与登记；用于冰箱盒子、冰箱样品、细胞冻存、试剂实物" },
] as const;
export type TemplateKey = typeof TEMPLATES[number]["key"];
export const TEMPLATE_KEYS = TEMPLATES.map((t) => t.key) as TemplateKey[];

export const MATERIAL_PAGE_SIZE = 20;

export function parseSource(value: unknown): SourceKey {
  const key = str(value) || "materials";
  if (!SOURCES.some((s) => s.key === key)) throw new HttpError(400, "未知的打印来源");
  return key as SourceKey;
}

export function parseTemplate(value: unknown): TemplateKey {
  const key = str(value) || "name-detail";
  if (!TEMPLATE_KEYS.includes(key as TemplateKey)) throw new HttpError(400, "不支持的标签模板");
  return key as TemplateKey;
}

export function sourceDef(key: SourceKey): SourceDef {
  const def = SOURCES.find((s) => s.key === key);
  if (!def) throw new HttpError(400, "未知的打印来源");
  return def;
}

export function parseSourceFields(source: SourceKey, value: unknown): string[] {
  if (!Array.isArray(value)) throw new HttpError(400, "请选择至少一个打印字段");
  if (source === "custom") {
    const fields = [...new Set(value.map((v) => str(v)).filter(Boolean))];
    if (!fields.length) throw new HttpError(400, "请选择至少一个有效打印字段");
    return fields;
  }
  const def = sourceDef(source);
  const fields = [...new Set(value.map((v) => str(v)))].filter((v) => def.fields.some((f) => f.key === v));
  if (!fields.length) throw new HttpError(400, "请选择至少一个有效打印字段");
  return fields;
}

const FROM: Record<SourceKey, string> = {
  materials: "material_items m",
  freezer: "freezer_samples s JOIN freezer_containers ct ON ct.id = s.container_id JOIN freezers f ON f.id = ct.freezer_id",
  freezer_box: "freezer_containers ct JOIN freezers f ON f.id = ct.freezer_id",
  assets: "fixed_assets a",
  cells: "cell_inventory c",
  reagents: "reagent_items i JOIN reagent_products p ON p.id = i.product_id LEFT JOIN users u ON u.id = i.operator_id LEFT JOIN freezer_containers ct ON ct.id = i.container_id LEFT JOIN freezers f ON f.id = ct.freezer_id",
  custom: "label_custom_items ci",
};

function listWhere(source: SourceKey, sp: URLSearchParams, user: SessionUser): { where: string; params: unknown[] } {
  const params: unknown[] = [];
  const q = (sp.get("q") ?? "").trim();
  const like = q ? `%${q}%` : "";
  const add = (v: unknown) => `$${params.push(v)}`;
  if (source === "materials") {
    // 部门范围沿用「部门物料」页面的展示配置。
    let where = `m.department = ANY(${add(displayDepartments())}::text[])`;
    if (q) where += ` AND (m.item_name ILIKE ${add(like)} OR m.material_code ILIKE ${add(like)} OR m.spec_model ILIKE ${add(like)} OR m.brand ILIKE ${add(like)})`;
    return { where, params };
  }
  if (source === "freezer") {
    // 在库样品才可打印；普通成员只看自己的，管理员或有「冰箱总览」的人看全部。
    let where = "s.status = 'stored'";
    if (!canViewAllFreezer(user)) where += ` AND s.owner_id = ${add(user.id)}`;
    if (q) where += ` AND (s.name ILIKE ${add(like)} OR s.project_no ILIKE ${add(like)} OR s.sample_type ILIKE ${add(like)} OR s.remarks ILIKE ${add(like)} OR ct.name ILIKE ${add(like)})`;
    return { where, params };
  }
  if (source === "freezer_box") {
    // 只能给自己的盒子打二维码；公共盒由管理员打印
    let where = user.role === "admin" ? `(ct.owner_id = ${add(user.id)} OR ct.is_shared)` : `ct.owner_id = ${add(user.id)}`;
    if (q) where += ` AND (ct.name ILIKE ${add(like)} OR f.name ILIKE ${add(like)})`;
    return { where, params };
  }
  if (source === "cells") {
    // 细胞冻存：全体在库管数大于 0 或未标记管数的记录可打印；支持搜索名称、代次、存放人、来源或备注，及隐藏待补录占位记录。
    let where = "(c.tube_count > 0 OR c.tube_count IS NULL)";
    if (sp.get("hide_pending") === "1") where += " AND c.entry_status <> 'pending'";
    if (q) where += ` AND (c.cell_name ILIKE ${add(like)} OR c.passage ILIKE ${add(like)} OR c.depositor ILIKE ${add(like)} OR c.source ILIKE ${add(like)} OR c.remarks ILIKE ${add(like)})`;
    return { where, params };
  }
  if (source === "reagents") {
    let where = "i.status <> 'used_up'";
    if (q) {
      const pLike = add(like);
      where += ` AND (p.name ILIKE ${pLike} OR p.brand ILIKE ${pLike} OR p.catalog_no ILIKE ${pLike} OR p.spec ILIKE ${pLike} OR i.location ILIKE ${pLike} OR coalesce(ct.name, '') ILIKE ${pLike} OR EXISTS (SELECT 1 FROM reagent_components rc WHERE rc.product_id = p.id AND (rc.code ILIKE ${pLike} OR rc.name ILIKE ${pLike})))`;
    }
    return { where, params };
  }
  if (source === "custom") {
    const batchId = Number(sp.get("batch_id"));
    let where = user.role === "admin" ? "true" : `ci.user_id = ${add(user.id)}`;
    if (Number.isSafeInteger(batchId) && batchId > 0) {
      where += ` AND ci.batch_id = ${add(batchId)}`;
    }
    if (q) where += ` AND (ci.title ILIKE ${add(like)} OR ci.data::text ILIKE ${add(like)})`;
    return { where, params };
  }
  const departments = assetDisplayDepartments();
  let where = departments.includes("*") ? "true" : `a.department = ANY(${add(departments)}::text[])`;
  if (q) where += ` AND (a.asset_name ILIKE ${add(like)} OR a.asset_code ILIKE ${add(like)} OR a.asset_code_new ILIKE ${add(like)} OR a.spec_model ILIKE ${add(like)} OR a.location ILIKE ${add(like)})`;
  return { where, params };
}

const SELECT: Record<SourceKey, string> = {
  materials: `SELECT m.id, m.item_name, m.material_code, m.spec_model, m.brand, m.department, m.unit
                FROM ${FROM.materials}`,
  freezer: `SELECT s.id, s.name, s.project_no, s.sample_type, s.remarks,
                   to_char(s.stored_on, 'YYYY-MM-DD') AS stored_on,
                   f.name AS freezer_name, f.temperature, ct.shelf_no, ct.rack_no, ct.slot_no, ct.tier_no, ct.depth_no,
                   ct.kind AS container_kind, ct.name AS container_name
              FROM ${FROM.freezer}`,
  freezer_box: `SELECT ct.id, ct.name, f.name AS freezer_name, f.temperature, ct.shelf_no, ct.rack_no, ct.slot_no, ct.tier_no, ct.depth_no,
                       ct.kind AS container_kind, ct.name AS container_name,
                       (SELECT count(*)::int FROM freezer_samples s WHERE s.container_id = ct.id AND s.status = 'stored') AS sample_count
                  FROM ${FROM.freezer_box}`,
  assets: `SELECT a.id, a.asset_name, COALESCE(NULLIF(a.asset_code_new, ''), NULLIF(a.asset_code, ''), '') AS asset_code,
                  a.spec_model, a.location, a.user_name, a.department
             FROM ${FROM.assets}`,
  cells: `SELECT c.id, c.cell_name, c.passage, c.density, c.source, c.freezing_medium,
                 c.tube_count, c.depositor, to_char(c.frozen_on, 'YYYY-MM-DD') AS frozen_on,
                 c.rack_no, c.layer_no, c.remarks, c.entry_status
            FROM ${FROM.cells}`,
  reagents: `SELECT i.id, i.product_id, p.name, p.brand, p.catalog_no, p.spec,
                    to_char(i.received_at, 'YYYY-MM-DD') AS received_on,
                    coalesce(i.expires_on::text, '') AS expires_on,
                    i.location, coalesce(ct.name, '') AS box_name, coalesce(f.name, '') AS freezer_name,
                    coalesce(u.display_name, '') AS operator, i.status,
                    CASE i.status WHEN 'unopened' THEN '未开封' WHEN 'in_use' THEN '在用' ELSE '用完' END AS status_label,
                    coalesce((SELECT string_agg(rc.code, ' / ' ORDER BY rc.sort, rc.id) FROM reagent_components rc WHERE rc.product_id = p.id AND rc.code <> ''), '') AS component_codes
               FROM ${FROM.reagents}`,
  custom: `SELECT ci.id, ci.batch_id, ci.title, ci.data, ci.row_idx, to_char(ci.created_at, 'YYYY-MM-DD') AS created_at
             FROM ${FROM.custom}`,
};

const ORDER: Record<SourceKey, string> = {
  materials: "m.item_name ASC, m.id ASC",
  freezer: "s.name ASC, s.id ASC",
  freezer_box: "f.name ASC, ct.shelf_no ASC, ct.rack_no ASC NULLS LAST, ct.name ASC, ct.id ASC",
  assets: "a.asset_name ASC, a.id ASC",
  cells: "c.rack_no ASC, c.layer_no ASC, c.cell_name ASC, c.id ASC",
  reagents: "i.received_at DESC, i.id DESC",
  custom: "ci.batch_id DESC, ci.row_idx ASC, ci.id ASC",
};

const ALIAS: Record<SourceKey, string> = { materials: "m", freezer: "s", freezer_box: "ct", assets: "a", cells: "c", reagents: "i", custom: "ci" };

// 冰箱样品、细胞冻存与试剂实物把层架/盒子信息拼成易读的「位置」。
function withLocation(source: SourceKey, rows: SourceItem[]): SourceItem[] {
  if (source === "cells") {
    return rows.map((row) => ({
      ...row,
      location: row.rack_no && row.layer_no ? `${row.rack_no}号架 / ${row.layer_no}层` : "",
    }));
  }
  if (source === "reagents") {
    return rows.map((row) => ({
      ...row,
      place: row.box_name ? `${row.freezer_name ? `${row.freezer_name} · ` : ""}盒子「${row.box_name}」` : String(row.location ?? ""),
    }));
  }
  if (source !== "freezer" && source !== "freezer_box") return rows;
  const num = (v: unknown) => (v === null || v === undefined ? null : Number(v));
  return rows.map((row) => ({
    ...row,
    // 盒子标签上地方小，位置用短写：「-80 1号 · 2层 · 3架 · 3-2」
    ...(source === "freezer_box"
      ? {
          position: shortPosition({
            freezer_name: String(row.freezer_name ?? ""),
            shelf_no: Number(row.shelf_no ?? 0),
            rack_no: num(row.rack_no),
            slot_no: num(row.slot_no),
            tier_no: num(row.tier_no),
            depth_no: num(row.depth_no),
          }),
        }
      : {}),
    location: formatLocation({
      freezer_name: String(row.freezer_name ?? ""),
      temperature: String(row.temperature ?? ""),
      shelf_no: Number(row.shelf_no ?? 0),
      rack_no: num(row.rack_no),
      slot_no: num(row.slot_no),
      tier_no: num(row.tier_no),
      depth_no: num(row.depth_no),
      kind: String(row.container_kind ?? ""),
      name: String(row.container_name ?? ""),
    }),
  }));
}

export async function listSourceItems(db: MaterialQuery, source: SourceKey, sp: URLSearchParams, user: SessionUser) {
  const pageSize = Math.min(Math.max(Number(sp.get("page_size")) || MATERIAL_PAGE_SIZE, 1), 100);
  const page = Math.max(Number(sp.get("page")) || 1, 1);

  if (source === "custom") {
    let batchId = Number(sp.get("batch_id"));
    if (!Number.isSafeInteger(batchId) || batchId <= 0) {
      const [latest] = await db<{ id: number }>(
        `SELECT id FROM label_custom_batches WHERE ${user.role === "admin" ? "true" : "user_id = $1"} ORDER BY id DESC LIMIT 1`,
        user.role === "admin" ? [] : [user.id]
      );
      batchId = latest?.id ?? 0;
    }
    if (!batchId) {
      return { source, items: [], total: 0, page: 1, page_size: pageSize, fields: [], columns: [], batch_id: null, batch_name: "" };
    }
    const [batch] = await db<{ id: number; headers: string[]; batch_name: string }>(
      `SELECT id, headers, batch_name FROM label_custom_batches WHERE id = $1`,
      [batchId]
    );
    const headers: string[] = Array.isArray(batch?.headers) ? batch.headers : [];
    const fields = headers.map((h) => ({ key: h, label: h }));
    const columns = headers.map((h) => ({ key: h, label: h }));

    const querySp = new URLSearchParams(sp);
    querySp.set("batch_id", String(batchId));
    const { where, params } = listWhere(source, querySp, user);
    const [{ count }] = await db<{ count: number }>(`SELECT count(*)::int AS count FROM ${FROM[source]} WHERE ${where}`, params);
    const rows = await db<{ id: number; title: string; data: Record<string, string> }>(
      `${SELECT[source]} WHERE ${where} ORDER BY ${ORDER[source]} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
      params,
    );
    const items: SourceItem[] = rows.map((r) => ({
      id: r.id,
      ...(r.data || {}),
      ...(headers[0] ? { [headers[0]]: r.title } : { title: r.title }),
      title: r.title,
    }));
    return { source, items, total: count, page, page_size: pageSize, fields, columns, batch_id: batchId, batch_name: batch?.batch_name };
  }

  const { where, params } = listWhere(source, sp, user);
  const [{ count }] = await db<{ count: number }>(`SELECT count(*)::int AS count FROM ${FROM[source]} WHERE ${where}`, params);
  const rows = await db<SourceItem>(
    `${SELECT[source]} WHERE ${where} ORDER BY ${ORDER[source]} LIMIT ${pageSize} OFFSET ${(page - 1) * pageSize}`,
    params,
  );
  return { source, items: withLocation(source, rows), total: count, page, page_size: pageSize, fields: sourceDef(source).fields, columns: sourceDef(source).columns };
}

export async function getSourceItems(db: MaterialQuery, source: SourceKey, ids: number[], user: SessionUser): Promise<SourceItem[]> {
  if (source === "custom") {
    const where = user.role === "admin" ? "ci.id = ANY($1::int[])" : "ci.id = ANY($1::int[]) AND ci.user_id = $2";
    const params = user.role === "admin" ? [ids] : [ids, user.id];
    const rows = await db<{ id: number; batch_id: number; title: string; data: Record<string, string> }>(
      `SELECT ci.id, ci.batch_id, ci.title, ci.data FROM label_custom_items ci WHERE ${where} ORDER BY array_position($1::int[], ci.id)`,
      params
    );
    if (rows.length !== ids.length) throw new HttpError(404, "部分自定义记录不存在或已被删除，请刷新后重试");
    return rows.map((r) => ({
      id: r.id,
      ...(r.data || {}),
      title: r.title,
    }));
  }

  const { where, params } = listWhere(source, new URLSearchParams(), user);
  const rows = await db<SourceItem>(
    `${SELECT[source]} WHERE ${where} AND ${ALIAS[source]}.id = ANY($${params.length + 1}::int[]) ORDER BY array_position($${params.length + 1}::int[], ${ALIAS[source]}.id)`,
    [...params, ids],
  );
  if (rows.length !== ids.length) throw new HttpError(404, "部分记录不存在或不在当前展示范围内，请刷新后重试");
  return withLocation(source, rows);
}

const itemCodeKey = (item: SourceItem) => (item.component_id ? `${item.id}:${item.component_id}` : String(item.id));

export type LabelTextOverride = { sample?: string; note?: string };

// 校验前端传来的逐条打印文本覆盖：{ [id]: { sample?, note? } }，单字段限制 200 字符。
export function parseLabelOverrides(raw: unknown): Record<string, LabelTextOverride> | undefined {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return undefined;
  const out: Record<string, LabelTextOverride> = {};
  let hasAny = false;
  for (const [k, v] of Object.entries(raw as Record<string, unknown>)) {
    if (!k || !v || typeof v !== "object" || Array.isArray(v)) continue;
    const rec = v as Record<string, unknown>;
    const entry: LabelTextOverride = {};
    if (typeof rec.sample === "string") entry.sample = rec.sample.slice(0, 200);
    if (typeof rec.note === "string") entry.note = rec.note.slice(0, 200);
    if (entry.sample !== undefined || entry.note !== undefined) {
      out[k] = entry;
      hasAny = true;
    }
  }
  return hasAny ? out : undefined;
}

// 名称走 sample（大字），其余字段按「标签：值」逐行拼进 note；空值自动跳过。
// 自定义模板传 prefixes 时，字段前缀按模板原样拼（可为空，表示只打值）。
// codes：二维码模板时每条记录对应的码（id 或 id:component_id → 短码），统一使用 qr-label-format 与手机单张重打对齐。
// overrides：打印台针对超长名称的手工短名/副行覆写，仅对主记录生效。
export function labelRows(
  items: SourceItem[],
  source: SourceKey,
  fields: string[],
  prefixes?: Record<string, string>,
  codes?: Map<number | string, string>,
  overrides?: Record<string, LabelTextOverride>,
) {
  const def = source !== "custom" ? sourceDef(source) : null;
  return items.map((item) => {
    const code = codes?.get(itemCodeKey(item)) ?? codes?.get(item.id);
    if (item._is_component) {
      const compSample = String(item.component_code || item.component_name || item.name || "");
      const compDetails = [String(item.name ?? ""), item.component_code ? String(item.component_name ?? "") : ""];
      if (code) return buildQrLabelRow({ sample: compSample, details: compDetails, code, kind: source });
      return { sample: compSample, note: compDetails.filter(Boolean).join("；") };
    }
    const ov = overrides?.[String(item.id)];
    const values = fields
      .map((key) => ({ key, label: def?.fields.find((f) => f.key === key)?.label ?? key, value: String(item[key] ?? "").trim() }))
      .filter((v) => v.value);
    const customSample = ov?.sample?.trim();
    const customNote = ov?.note !== undefined ? ov.note.trim() : undefined;
    if (!values.length && !customSample) {
      throw new HttpError(400, `记录「${String(item.name ?? item.item_name ?? item.asset_name ?? item.cell_name ?? item.title ?? item.id)}」没有可打印内容`);
    }
    const [first, ...rest] = values;
    const sampleText = customSample || first.value;
    const prefix = (v: { key: string; label: string }) => prefixes && v.key in prefixes ? prefixes[v.key] : `${v.label}：`;
    if (code) {
      const details = customNote !== undefined
        ? (customNote ? [customNote] : [])
        : rest.map((v) => (source === "cells" && v.key === "passage" ? formatPassage(v.value) : v.value));
      return buildQrLabelRow({
        sample: sampleText,
        details,
        code,
        kind: source,
      });
    }
    const noteText = customNote !== undefined
      ? customNote
      : rest.map((v) => `${prefix(v)}${v.value}`).join("；");
    return { sample: sampleText, note: noteText };
  });
}

// 能打二维码的来源 → 码绑定的对象类型（docs/lab-qr-codes.md 6）
export const QR_SOURCE_KIND: Partial<Record<SourceKey, QrKind>> = {
  freezer_box: "freezer_box",
  freezer: "freezer_sample",
  cells: "cell_batch",
  reagents: "reagent_item",
};

// 二维码模板：为每条记录（含试剂组分管）取码（已有就用原来那张，重打同一张码）；其他模板返回 undefined
export async function qrCodesFor(source: SourceKey, template: TemplateKey, items: SourceItem[], userId: number) {
  const kind = QR_SOURCE_KIND[source];
  if (template !== "qr-name" || !kind) return undefined;
  publicBase(); // 地址未配置时直接提示，不生成码
  return withTransaction(async (c) => {
    const out = new Map<string, string>();
    for (const item of items) {
      const k = itemCodeKey(item);
      if (out.has(k)) continue;
      const compId = typeof item.component_id === "number" && item.component_id > 0 ? item.component_id : null;
      out.set(k, await ensureCode(c, kind, item.id, userId, compId));
    }
    return out;
  });
}

// 试剂实物场景：展开组分管码时，每盒实物后追加其各组分行（共用 item.id，带 component_id 区分管码）
export async function expandReagentComponents(db: MaterialQuery, items: SourceItem[]): Promise<SourceItem[]> {
  const productIds = [...new Set(items.map((i) => Number(i.product_id)).filter((n) => Number.isInteger(n) && n > 0))];
  if (!productIds.length) return items;
  const comps = await db<{ id: number; product_id: number; code: string; name: string; storage: string }>(
    `SELECT id, product_id, code, name, storage FROM reagent_components WHERE product_id = ANY($1::int[]) ORDER BY sort, id`,
    [productIds]
  );
  const byProd = new Map<number, typeof comps>();
  for (const c of comps) {
    const arr = byProd.get(c.product_id) ?? [];
    arr.push(c);
    byProd.set(c.product_id, arr);
  }
  const out: SourceItem[] = [];
  for (const item of items) {
    out.push(item);
    for (const c of byProd.get(Number(item.product_id)) ?? []) {
      out.push({
        ...item,
        _is_component: true,
        component_id: c.id,
        component_code: c.code,
        component_name: c.name,
        component_storage: c.storage,
      });
    }
  }
  return out;
}

// 冰箱盒子只用二维码模板；二维码模板只用于能扫码的来源
export function checkTemplateForSource(source: SourceKey, template: TemplateKey) {
  if (source === "freezer_box" && template !== "qr-name") throw new HttpError(400, "冰箱盒子只能用「二维码 + 文字」模板");
  if (template === "qr-name" && !QR_SOURCE_KIND[source]) throw new HttpError(400, "「二维码 + 文字」模板只用于冰箱盒子、冰箱样品、细胞冻存和试剂实物");
}

// 细胞冻存场景：若开启按管数打印，每条记录按在库管数展开多份（单条上限 50 份，<=0 或空按 1 份）
export function expandByTubeCount(items: SourceItem[]): SourceItem[] {
  const expanded: SourceItem[] = [];
  for (const item of items) {
    const raw = Number(item.tube_count);
    const count = Number.isSafeInteger(raw) && raw > 0 ? Math.min(raw, 50) : 1;
    for (let i = 0; i < count; i++) {
      expanded.push(item);
    }
  }
  return expanded;
}

// 供预览/打印接口复用的入参校验
export function parseItemIds(value: unknown): number[] {
  if (!Array.isArray(value) || !value.length || value.length > 500 || value.some((id) => !Number.isSafeInteger(id) || id <= 0)) {
    throw new HttpError(400, "请选择 1 至 500 条有效记录");
  }
  return [...new Set(value as number[])];
}

export function parseCopies(value: unknown): number {
  const copies = Number(value ?? 1);
  if (!Number.isSafeInteger(copies) || copies < 1 || copies > 20) throw new HttpError(400, "份数必须是 1 至 20 的整数");
  return copies;
}
