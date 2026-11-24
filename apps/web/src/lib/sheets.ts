import { randomBytes } from "node:crypto";
import type { SessionUser } from "./auth";
import { query as defaultQuery } from "./db";
import { HttpError } from "./http";
import { isoDate, parseLooseDate, parseNumber, text, type Cell } from "./imports/sheet";

export type SheetVisibility = "private" | "shared_read" | "shared_edit";
export type ColumnType = "text" | "number" | "date" | "select" | "checkbox";

export interface SheetColumn {
  key: string;
  name: string;
  type: ColumnType;
  options?: string[];
}

export interface SheetMeta {
  id: number;
  name: string;
  description: string;
  owner_id: number;
  owner_name: string;
  visibility: SheetVisibility;
  columns: SheetColumn[];
  row_count?: number;
  can_edit: boolean;
  can_manage: boolean;
  created_at: string;
  updated_at: string;
}

export interface SheetRow {
  id: number;
  table_id: number;
  row_order: number;
  data: Record<string, unknown>;
  version: number;
  updated_by: number | null;
  updated_by_name: string | null;
  created_at: string;
  updated_at: string;
}

export type QueryFn = <T = Record<string, unknown>>(sql: string, params?: unknown[]) => Promise<T[]>;

export const MAX_COLUMNS = 50;
export const MAX_COLUMN_NAME = 60;
export const MAX_TABLE_NAME = 80;
export const MAX_SELECT_OPTIONS = 100;
export const MAX_SELECT_OPTION_LEN = 100;
export const MAX_CELL_TEXT = 5000;
export const MAX_IMPORT_ROWS = 10000;
export const MAX_TABLE_ROWS = 10000;

const VALID_VISIBILITIES = new Set<SheetVisibility>(["private", "shared_read", "shared_edit"]);
const VALID_TYPES = new Set<ColumnType>(["text", "number", "date", "select", "checkbox"]);
const SAFE_COL_KEY = /^c_[a-f0-9]{8}$/;

export function canViewTable(table: { owner_id: number; visibility: SheetVisibility }, user: Pick<SessionUser, "id" | "role">): boolean {
  return table.owner_id === user.id || table.visibility !== "private";
}

export function canEditRows(table: { owner_id: number; visibility: SheetVisibility }, user: Pick<SessionUser, "id" | "role">): boolean {
  if (table.owner_id === user.id) return true;
  if (table.visibility === "shared_edit") return true;
  if (user.role === "admin" && table.visibility !== "private") return true;
  return false;
}

export function canManageTable(table: { owner_id: number; visibility: SheetVisibility }, user: Pick<SessionUser, "id" | "role">): boolean {
  if (table.owner_id === user.id) return true;
  if (user.role === "admin" && table.visibility !== "private") return true;
  return false;
}

export function parseVisibility(v: unknown, fallback: SheetVisibility = "private"): SheetVisibility {
  if (v === undefined || v === null || v === "") return fallback;
  const s = String(v) as SheetVisibility;
  if (!VALID_VISIBILITIES.has(s)) throw new HttpError(400, "不支持的可见性设置");
  return s;
}

export function parseTableName(v: unknown): string {
  const name = typeof v === "string" ? v.trim() : "";
  if (!name) throw new HttpError(400, "请输入表格名称");
  if (name.length > MAX_TABLE_NAME) throw new HttpError(400, `表格名称不能超过 ${MAX_TABLE_NAME} 字`);
  return name;
}

function genColumnKey(used: Set<string>): string {
  for (let i = 0; i < 32; i++) {
    const key = `c_${randomBytes(4).toString("hex")}`;
    if (!used.has(key)) return key;
  }
  throw new HttpError(500, "生成列标识失败");
}

export function parseColumns(raw: unknown): SheetColumn[] {
  if (!Array.isArray(raw) || raw.length === 0) {
    throw new HttpError(400, "至少需要定义 1 列");
  }
  if (raw.length > MAX_COLUMNS) {
    throw new HttpError(400, `列数不能超过 ${MAX_COLUMNS} 列`);
  }
  const usedKeys = new Set<string>();
  const usedNames = new Set<string>();
  const out: SheetColumn[] = [];

  for (const item of raw) {
    if (!item || typeof item !== "object") throw new HttpError(400, "列定义格式不正确");
    const rec = item as Record<string, unknown>;
    const name = typeof rec.name === "string" ? rec.name.trim() : "";
    if (!name) throw new HttpError(400, "列名不能为空");
    if (name.length > MAX_COLUMN_NAME) throw new HttpError(400, `列名「${name.slice(0, 12)}…」不能超过 ${MAX_COLUMN_NAME} 字`);
    if (usedNames.has(name)) throw new HttpError(400, `列名「${name}」重复`);
    usedNames.add(name);

    const type = (rec.type ?? "text") as ColumnType;
    if (!VALID_TYPES.has(type)) throw new HttpError(400, `列「${name}」的类型不支持`);

    // 仅允许安全前缀的既有列 key，避免原型链属性名（__proto__ / toString / constructor 等）
    let key = typeof rec.key === "string" ? rec.key.trim() : "";
    if (!SAFE_COL_KEY.test(key) || usedKeys.has(key)) {
      key = genColumnKey(usedKeys);
    }
    usedKeys.add(key);

    const col: SheetColumn = { key, name, type };
    if (type === "select") {
      const rawOpts = Array.isArray(rec.options)
        ? rec.options
        : typeof rec.options === "string"
          ? rec.options.split(/[,，\n]/)
          : [];
      const seenOpt = new Set<string>();
      const opts: string[] = [];
      for (const o of rawOpts) {
        const s = String(o ?? "").trim();
        if (!s) continue;
        if (s.length > MAX_SELECT_OPTION_LEN) {
          throw new HttpError(400, `列「${name}」的下拉选项不能超过 ${MAX_SELECT_OPTION_LEN} 字`);
        }
        if (!seenOpt.has(s)) {
          seenOpt.add(s);
          opts.push(s);
        }
      }
      if (opts.length > MAX_SELECT_OPTIONS) {
        throw new HttpError(400, `列「${name}」的下拉选项不能超过 ${MAX_SELECT_OPTIONS} 个`);
      }
      col.options = opts;
    }
    out.push(col);
  }
  return out;
}

export function normalizeCellValue(col: SheetColumn, raw: unknown, options: { allowNewSelectOption?: boolean } = {}): unknown {
  if (col.type === "checkbox") {
    if (typeof raw === "boolean") return raw;
    if (raw === null || raw === undefined || raw === "") return false;
    const s = String(raw).trim().toLowerCase();
    return s === "true" || s === "1" || s === "是" || s === "yes" || s === "√" || s === "✓";
  }

  if (raw === null || raw === undefined || raw === "") {
    return col.type === "number" || col.type === "date" ? null : "";
  }

  if (col.type === "number") {
    const n = parseNumber(raw as Cell);
    if (n === null || !Number.isFinite(n)) {
      throw new HttpError(400, `列「${col.name}」必须是数字`);
    }
    return n;
  }

  if (col.type === "date") {
    const d = parseLooseDate(raw as Cell);
    if (!d) {
      throw new HttpError(400, `列「${col.name}」日期格式不正确（请使用 YYYY-MM-DD）`);
    }
    return d;
  }

  if (col.type === "select") {
    const s = String(raw).trim();
    if (!s) return "";
    if (s.length > MAX_SELECT_OPTION_LEN) {
      throw new HttpError(400, `列「${col.name}」内容不能超过 ${MAX_SELECT_OPTION_LEN} 字`);
    }
    if (!options.allowNewSelectOption && col.options && col.options.length > 0 && !col.options.includes(s)) {
      throw new HttpError(400, `列「${col.name}」的值「${s}」不在候选项中`);
    }
    return s;
  }

  // text
  const strVal = raw instanceof Date ? isoDate(raw) : String(raw);
  if (strVal.length > MAX_CELL_TEXT) {
    throw new HttpError(400, `列「${col.name}」内容不能超过 ${MAX_CELL_TEXT} 字`);
  }
  return strVal;
}

// partial=true 时仅返回本次提交的列键值，配合 SQL JSONB || 原子合并，避免覆盖他人对同行其他列的修改
export function normalizeRowData(
  columns: SheetColumn[],
  raw: unknown,
  options: { partial?: boolean; allowNewSelectOption?: boolean } = {}
): Record<string, unknown> {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    throw new HttpError(400, "行数据格式不正确");
  }
  const input = raw as Record<string, unknown>;
  const out: Record<string, unknown> = Object.create(null);
  for (const col of columns) {
    if (options.partial && !Object.hasOwn(input, col.key)) continue;
    out[col.key] = normalizeCellValue(col, Object.hasOwn(input, col.key) ? input[col.key] : undefined, options);
  }
  return { ...out };
}

const BOOL_STRINGS = new Set(["true", "false", "是", "否", "yes", "no", "√", "✓", "×"]);

function inferColumnType(values: Cell[]): ColumnType {
  const nonEmpty = values.filter((v) => v !== null && v !== undefined && String(v).trim() !== "");
  if (nonEmpty.length === 0) return "text";

  if (nonEmpty.every((v) => typeof v === "boolean" || BOOL_STRINGS.has(String(v).trim().toLowerCase()))) {
    return "checkbox";
  }
  if (
    nonEmpty.every((v) => {
      if (v instanceof Date) return !isNaN(v.getTime());
      if (typeof v === "number") return false;
      const s = String(v).trim();
      return /^\d{4}[-/.年]\d{1,2}[-/.月]\d{1,2}日?$/.test(s) && parseLooseDate(s) !== null;
    })
  ) {
    return "date";
  }
  if (
    nonEmpty.every((v) => {
      if (typeof v === "number") return Number.isFinite(v);
      const s = String(v).trim().replace(/,/g, "");
      if (/^0\d+/.test(s)) return false;
      return /^-?\d+(\.\d+)?$/.test(s);
    })
  ) {
    return "number";
  }
  return "text";
}

// 从二维表格（第一行为表头）推断列定义并清洗数据行
export function buildSheetFromMatrix(matrix: Cell[][]): { columns: SheetColumn[]; rows: Record<string, unknown>[] } {
  const nonEmptyRows = matrix.filter((r) => r.some((c) => text(c) !== ""));
  if (nonEmptyRows.length === 0) throw new HttpError(400, "导入文件中没有有效数据");

  const headerRow = nonEmptyRows[0];
  const dataRows = nonEmptyRows.slice(1);
  if (dataRows.length > MAX_IMPORT_ROWS) {
    throw new HttpError(400, `单次导入不能超过 ${MAX_IMPORT_ROWS} 行`);
  }

  const colCount = Math.min(headerRow.length, MAX_COLUMNS);
  if (colCount === 0) throw new HttpError(400, "表头为空");

  const usedNames = new Set<string>();
  const usedKeys = new Set<string>();
  const columns: SheetColumn[] = [];

  for (let c = 0; c < colCount; c++) {
    let baseName = text(headerRow[c]) || `列${c + 1}`;
    if (baseName.length > MAX_COLUMN_NAME) baseName = baseName.slice(0, MAX_COLUMN_NAME);
    let name = baseName;
    let suffix = 2;
    while (usedNames.has(name)) {
      const tag = `(${suffix++})`;
      name = `${baseName.slice(0, MAX_COLUMN_NAME - tag.length)}${tag}`;
    }
    usedNames.add(name);
    const key = genColumnKey(usedKeys);
    usedKeys.add(key);

    const sample = dataRows.slice(0, 200).map((r) => r[c] ?? null);
    const type = inferColumnType(sample);
    columns.push({ key, name, type });
  }

  const rows: Record<string, unknown>[] = [];
  for (const r of dataRows) {
    const rec: Record<string, unknown> = {};
    for (let c = 0; c < columns.length; c++) {
      const col = columns[c];
      try {
        rec[col.key] = normalizeCellValue(col, r[c] ?? null);
      } catch {
        const fallbackText = text(r[c]).slice(0, MAX_CELL_TEXT);
        rec[col.key] = col.type === "number" || col.type === "date" ? null : fallbackText;
      }
    }
    rows.push(rec);
  }
  return { columns, rows };
}

// 导入追加到已有表：按列名匹配，同时收集 select 列新增选项以便同步更新列定义
export function mapMatrixToExistingColumns(
  matrix: Cell[][],
  columns: SheetColumn[]
): { rows: Record<string, unknown>[]; matchedCount: number; skippedRows: number; updatedColumns: SheetColumn[] | null } {
  const nonEmptyRows = matrix.filter((r) => r.some((c) => text(c) !== ""));
  if (nonEmptyRows.length < 2) throw new HttpError(400, "导入文件至少需要表头和 1 行数据");

  const headerRow = nonEmptyRows[0].map((c) => text(c));
  const dataRows = nonEmptyRows.slice(1);
  if (dataRows.length > MAX_IMPORT_ROWS) {
    throw new HttpError(400, `单次导入不能超过 ${MAX_IMPORT_ROWS} 行`);
  }

  const colByName = new Map(columns.map((c) => [c.name, c]));
  const mapping: { idx: number; col: SheetColumn }[] = [];
  const seen = new Set<string>();
  headerRow.forEach((h, idx) => {
    const col = colByName.get(h);
    if (col && !seen.has(col.key)) {
      seen.add(col.key);
      mapping.push({ idx, col });
    }
  });
  if (mapping.length === 0) {
    throw new HttpError(400, "未匹配到任何同名列，请检查文件表头是否与当前表格列名一致");
  }

  const newOptionsByKey = new Map<string, Set<string>>();
  for (const col of columns) {
    if (col.type === "select") newOptionsByKey.set(col.key, new Set(col.options ?? []));
  }

  const rows: Record<string, unknown>[] = [];
  let skippedRows = 0;
  for (const r of dataRows) {
    const raw: Record<string, unknown> = {};
    for (const { idx, col } of mapping) raw[col.key] = r[idx] ?? null;
    try {
      const normalized = normalizeRowData(columns, raw, { allowNewSelectOption: true });
      for (const { col } of mapping) {
        if (col.type === "select") {
          const val = String(normalized[col.key] ?? "").trim();
          const set = newOptionsByKey.get(col.key);
          if (val && set && !set.has(val) && set.size < MAX_SELECT_OPTIONS) {
            set.add(val);
          }
        }
      }
      rows.push(normalized);
    } catch {
      skippedRows++;
    }
  }

  let columnsChanged = false;
  const nextColumns = columns.map((col) => {
    if (col.type !== "select") return col;
    const merged = Array.from(newOptionsByKey.get(col.key) ?? []);
    if (merged.length !== (col.options?.length ?? 0)) {
      columnsChanged = true;
      return { ...col, options: merged };
    }
    return col;
  });

  return { rows, matchedCount: mapping.length, skippedRows, updatedColumns: columnsChanged ? nextColumns : null };
}

// CSV 公式注入防护：对以 = + - @ \t \r 开头（排除合法负数）的文本前置单引号
export function escapeCsvFormula(v: string): string {
  if (!v) return v;
  if (/^[=+\-@\t\r]/.test(v) && !/^-\d+(\.\d+)?$/.test(v)) {
    return `'${v}`;
  }
  return v;
}

// --- DB 读写 ---

interface RawTableRow {
  id: number;
  name: string;
  description: string;
  owner_id: number;
  owner_name: string;
  visibility: SheetVisibility;
  columns_json: SheetColumn[];
  row_count?: string | number;
  created_at: string;
  updated_at: string;
}

interface RawRowRecord {
  id: string | number;
  table_id: number;
  row_order: number;
  data_json: Record<string, unknown>;
  version: number;
  updated_by: number | null;
  updated_by_name: string | null;
  created_at: string;
  updated_at: string;
}

function toMeta(r: RawTableRow, user: Pick<SessionUser, "id" | "role">): SheetMeta {
  return {
    id: Number(r.id),
    name: r.name,
    description: r.description,
    owner_id: Number(r.owner_id),
    owner_name: r.owner_name,
    visibility: r.visibility,
    columns: Array.isArray(r.columns_json) ? r.columns_json : [],
    row_count: r.row_count !== undefined ? Number(r.row_count) : undefined,
    can_edit: canEditRows(r, user),
    can_manage: canManageTable(r, user),
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
  };
}

function toSheetRow(r: RawRowRecord): SheetRow {
  return {
    id: Number(r.id),
    table_id: Number(r.table_id),
    row_order: Number(r.row_order),
    data: r.data_json && typeof r.data_json === "object" ? r.data_json : {},
    version: Number(r.version),
    updated_by: r.updated_by === null ? null : Number(r.updated_by),
    updated_by_name: r.updated_by_name,
    created_at: String(r.created_at),
    updated_at: String(r.updated_at),
  };
}

export async function listSheets(user: Pick<SessionUser, "id" | "role">, q: QueryFn = defaultQuery): Promise<SheetMeta[]> {
  const rows = await q<RawTableRow>(
    `SELECT t.id, t.name, t.description, t.owner_id, u.display_name AS owner_name,
            t.visibility, t.columns_json, t.created_at, t.updated_at,
            (SELECT count(*) FROM custom_table_rows r WHERE r.table_id = t.id) AS row_count
       FROM custom_tables t
       JOIN users u ON u.id = t.owner_id
      WHERE t.owner_id = $1 OR t.visibility <> 'private'
      ORDER BY t.updated_at DESC, t.id DESC`,
    [user.id]
  );
  return rows.map((r) => toMeta(r, user));
}

export async function getSheetMeta(
  id: number,
  user: Pick<SessionUser, "id" | "role">,
  q: QueryFn = defaultQuery
): Promise<SheetMeta> {
  const rows = await q<RawTableRow>(
    `SELECT t.id, t.name, t.description, t.owner_id, u.display_name AS owner_name,
            t.visibility, t.columns_json, t.created_at, t.updated_at
       FROM custom_tables t
       JOIN users u ON u.id = t.owner_id
      WHERE t.id = $1`,
    [id]
  );
  const r = rows[0];
  if (!r || !canViewTable(r, user)) throw new HttpError(404, "表格不存在或无权限查看");
  return toMeta(r, user);
}

export async function getSheetRows(tableId: number, q: QueryFn = defaultQuery): Promise<SheetRow[]> {
  const rows = await q<RawRowRecord>(
    `SELECT r.id, r.table_id, r.row_order, r.data_json, r.version,
            r.updated_by, u.display_name AS updated_by_name, r.created_at, r.updated_at
       FROM custom_table_rows r
       LEFT JOIN users u ON u.id = r.updated_by
      WHERE r.table_id = $1
      ORDER BY r.row_order ASC, r.id ASC`,
    [tableId]
  );
  return rows.map(toSheetRow);
}

export async function createSheet(
  user: Pick<SessionUser, "id" | "role">,
  input: { name: unknown; description?: unknown; visibility?: unknown; columns: unknown },
  q: QueryFn = defaultQuery
): Promise<SheetMeta> {
  const name = parseTableName(input.name);
  const description = typeof input.description === "string" ? input.description.trim().slice(0, 500) : "";
  const visibility = parseVisibility(input.visibility, "private");
  const columns = parseColumns(input.columns);

  const [created] = await q<{ id: number }>(
    `INSERT INTO custom_tables(name, description, owner_id, visibility, columns_json)
     VALUES ($1, $2, $3, $4, $5::jsonb)
     RETURNING id`,
    [name, description, user.id, visibility, JSON.stringify(columns)]
  );
  return getSheetMeta(created.id, user, q);
}

export async function updateSheet(
  id: number,
  user: Pick<SessionUser, "id" | "role">,
  input: { name?: unknown; description?: unknown; visibility?: unknown; columns?: unknown },
  q: QueryFn = defaultQuery
): Promise<SheetMeta> {
  const current = await getSheetMeta(id, user, q);
  if (!current.can_manage) throw new HttpError(403, "仅创建者或管理员可修改表格设置");

  const name = input.name !== undefined ? parseTableName(input.name) : current.name;
  const description =
    input.description !== undefined
      ? (typeof input.description === "string" ? input.description.trim().slice(0, 500) : "")
      : current.description;
  const visibility = input.visibility !== undefined ? parseVisibility(input.visibility) : current.visibility;
  const columns = input.columns !== undefined ? parseColumns(input.columns) : current.columns;

  await q(
    `UPDATE custom_tables
        SET name = $2, description = $3, visibility = $4, columns_json = $5::jsonb, updated_at = now()
      WHERE id = $1`,
    [id, name, description, visibility, JSON.stringify(columns)]
  );
  return getSheetMeta(id, user, q);
}

export async function deleteSheet(id: number, user: Pick<SessionUser, "id" | "role">, q: QueryFn = defaultQuery): Promise<void> {
  const current = await getSheetMeta(id, user, q);
  if (!current.can_manage) throw new HttpError(403, "仅创建者或管理员可删除表格");
  await q("DELETE FROM custom_tables WHERE id = $1", [id]);
}

export async function insertSheetRows(
  tableId: number,
  user: Pick<SessionUser, "id" | "role">,
  rawRows: unknown[],
  q: QueryFn = defaultQuery,
  options: { allowNewSelectOption?: boolean } = {}
): Promise<SheetRow[]> {
  const meta = await getSheetMeta(tableId, user, q);
  if (!meta.can_edit) throw new HttpError(403, "该表格为只读，无编辑权限");
  if (rawRows.length === 0) return [];

  // 先全量校验，避免部分落库
  const normalized = rawRows.map((raw) => normalizeRowData(meta.columns, raw, options));

  const [{ cnt, max_order }] = await q<{ cnt: string | number; max_order: number | string | null }>(
    "SELECT count(*) AS cnt, COALESCE(MAX(row_order), 0) AS max_order FROM custom_table_rows WHERE table_id = $1",
    [tableId]
  );
  if (Number(cnt) + normalized.length > MAX_TABLE_ROWS) {
    throw new HttpError(400, `单张表格最多保存 ${MAX_TABLE_ROWS} 行（当前 ${cnt} 行）`);
  }

  let nextOrder = Number(max_order ?? 0);
  const insertedIds: number[] = [];
  const CHUNK_SIZE = 200;

  for (let i = 0; i < normalized.length; i += CHUNK_SIZE) {
    const chunk = normalized.slice(i, i + CHUNK_SIZE);
    const params: unknown[] = [];
    const valuesSql: string[] = [];
    for (const data of chunk) {
      nextOrder += 10;
      const base = params.length;
      params.push(tableId, nextOrder, JSON.stringify(data), user.id);
      valuesSql.push(`($${base + 1}, $${base + 2}, $${base + 3}::jsonb, $${base + 4}, $${base + 4})`);
    }
    const inserted = await q<{ id: string | number }>(
      `INSERT INTO custom_table_rows(table_id, row_order, data_json, created_by, updated_by)
       VALUES ${valuesSql.join(", ")}
       RETURNING id`,
      params
    );
    for (const row of inserted) insertedIds.push(Number(row.id));
  }

  await q("UPDATE custom_tables SET updated_at = now() WHERE id = $1", [tableId]);

  const rows = await q<RawRowRecord>(
    `SELECT r.id, r.table_id, r.row_order, r.data_json, r.version,
            r.updated_by, u.display_name AS updated_by_name, r.created_at, r.updated_at
       FROM custom_table_rows r
       LEFT JOIN users u ON u.id = r.updated_by
      WHERE r.table_id = $1 AND r.id = ANY($2::bigint[])
      ORDER BY r.row_order ASC, r.id ASC`,
    [tableId, insertedIds]
  );
  return rows.map(toSheetRow);
}

export type UpdateRowResult =
  | { conflict: false; row: SheetRow }
  | { conflict: true; latest: SheetRow };

export async function updateSheetRow(
  tableId: number,
  rowId: number,
  user: Pick<SessionUser, "id" | "role">,
  input: { data: unknown; version?: unknown; force?: boolean },
  q: QueryFn = defaultQuery
): Promise<UpdateRowResult> {
  const meta = await getSheetMeta(tableId, user, q);
  if (!meta.can_edit) throw new HttpError(403, "该表格为只读，无编辑权限");

  const force = Boolean(input.force);
  let version: number | undefined;
  if (!force) {
    if (typeof input.version !== "number" || !Number.isInteger(input.version) || input.version <= 0) {
      throw new HttpError(400, "缺少有效的行版本号");
    }
    version = input.version;
  }

  const patch = normalizeRowData(meta.columns, input.data, { partial: true });

  // 原子合并补丁列，避免 force 覆盖时冲掉他人并发修改的其他列
  const updated = force
    ? await q<{ id: string | number }>(
        `UPDATE custom_table_rows
            SET data_json = COALESCE(data_json, '{}'::jsonb) || $3::jsonb,
                version = version + 1,
                updated_by = $4,
                updated_at = now()
          WHERE id = $1 AND table_id = $2
          RETURNING id`,
        [rowId, tableId, JSON.stringify(patch), user.id]
      )
    : await q<{ id: string | number }>(
        `UPDATE custom_table_rows
            SET data_json = COALESCE(data_json, '{}'::jsonb) || $3::jsonb,
                version = version + 1,
                updated_by = $4,
                updated_at = now()
          WHERE id = $1 AND table_id = $2 AND version = $5
          RETURNING id`,
        [rowId, tableId, JSON.stringify(patch), user.id, version]
      );

  const [fresh] = await q<RawRowRecord>(
    `SELECT r.id, r.table_id, r.row_order, r.data_json, r.version,
            r.updated_by, u.display_name AS updated_by_name, r.created_at, r.updated_at
       FROM custom_table_rows r
       LEFT JOIN users u ON u.id = r.updated_by
      WHERE r.id = $1 AND r.table_id = $2`,
    [rowId, tableId]
  );
  if (!fresh) throw new HttpError(404, "该行不存在或已被删除");

  const mapped = toSheetRow(fresh);
  if (updated.length === 0) {
    return { conflict: true, latest: mapped };
  }

  await q("UPDATE custom_tables SET updated_at = now() WHERE id = $1", [tableId]);
  return { conflict: false, row: mapped };
}

export async function deleteSheetRow(
  tableId: number,
  rowId: number,
  user: Pick<SessionUser, "id" | "role">,
  q: QueryFn = defaultQuery
): Promise<void> {
  const meta = await getSheetMeta(tableId, user, q);
  if (!meta.can_edit) throw new HttpError(403, "该表格为只读，无编辑权限");
  const deleted = await q<{ id: string | number }>(
    "DELETE FROM custom_table_rows WHERE id = $1 AND table_id = $2 RETURNING id",
    [rowId, tableId]
  );
  if (deleted.length === 0) throw new HttpError(404, "该行不存在");
  await q("UPDATE custom_tables SET updated_at = now() WHERE id = $1", [tableId]);
}
