import { createHash } from "node:crypto";
import { mkdir, readFile, rename, stat, unlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type { PoolClient } from "pg";
import type { SessionUser } from "./auth";
import { query } from "./db";
import { HttpError, str } from "./http";
import { canonicalBrand, cleanItemName, cleanSpec, stockIdentityKey } from "./stock-normalize";

// 试剂档案（docs/lab-qr-codes.md 第 5 节）：品种（货号可选）→ 组分、附件、实物（一盒 / 一瓶一张码）

export const KINDS = { commercial: "商品化", homemade: "自配", other: "其他" } as const;
export type Kind = keyof typeof KINDS;
export const ITEM_STATUS = { unopened: "未开封", in_use: "在用", used_up: "用完" } as const;
export type ItemStatus = keyof typeof ITEM_STATUS;

type Db = Pick<PoolClient, "query">;

const limited = (v: unknown, label: string, max: number) => {
  const s = str(v);
  if (s.length > max) throw new HttpError(400, `${label}不能超过 ${max} 个字`);
  return s;
};

export type ComponentInput = { id: number | null; code: string; name: string; storage: string };

export function parseProduct(body: Record<string, unknown>) {
  const rawName = limited(body.name, "名称", 120);
  const name = cleanItemName(rawName).slice(0, 120);
  if (!name) throw new HttpError(400, "名称不能为空");
  const kind = str(body.kind) || "commercial";
  if (!(kind in KINDS)) throw new HttpError(400, "类型只能是商品化、自配或其他");
  const components: ComponentInput[] = [];
  if (body.components !== undefined) {
    if (!Array.isArray(body.components)) throw new HttpError(400, "组分格式不正确");
    if (body.components.length > 50) throw new HttpError(400, "组分不能超过 50 个");
    for (const raw of body.components as Record<string, unknown>[]) {
      const c = { id: Number(raw?.id) > 0 ? Number(raw.id) : null, code: limited(raw?.code, "组分编号", 60), name: limited(raw?.name, "组分名称", 120), storage: limited(raw?.storage, "存放温度", 40) };
      if (c.code || c.name) components.push(c);
    }
  }
  const rawBrand = limited(body.brand, "品牌", 80);
  const rawSpec = limited(body.spec, "规格", 80);
  return {
    name, kind: kind as Kind,
    brand: canonicalBrand(rawBrand).slice(0, 80),
    catalog_no: limited(body.catalog_no, "货号", 60),
    spec: cleanSpec(rawSpec, rawName).slice(0, 80),
    storage: limited(body.storage, "存放条件", 80),
    remarks: limited(body.remarks, "备注", 500),
    components: body.components === undefined ? null : components,
  };
}
export type ProductInput = ReturnType<typeof parseProduct>;

const squashKey = (v: string) => v.normalize("NFKC").toLowerCase().replace(/\s+/g, "");

// 复用耗材清洗规则查重：品牌别名、脏写法、规格同义词、空格全半角均视为同一品种
export async function ensureNoDuplicateProduct(c: Db, p: ProductInput, excludeId?: number) {
  const brandKey = squashKey(canonicalBrand(p.brand));
  if (p.catalog_no) {
    const catKey = squashKey(p.catalog_no);
    const rows = await c.query<{ id: number; brand: string; catalog_no: string }>(
      `SELECT id, brand, catalog_no FROM reagent_products WHERE catalog_no <> ''${excludeId ? " AND id <> $1" : ""}`,
      excludeId ? [excludeId] : []
    );
    if (rows.rows.some((r) => squashKey(canonicalBrand(r.brand)) === brandKey && squashKey(r.catalog_no) === catKey)) {
      throw new HttpError(409, "已有同品牌同货号（或同名同品牌同规格）的品种，请直接选用");
    }
    return;
  }
  const targetKey = stockIdentityKey({ item_name: p.name, brand: p.brand, spec_model: p.spec });
  const rows = await c.query<{ id: number; name: string; brand: string; spec: string }>(
    `SELECT id, name, brand, spec FROM reagent_products WHERE catalog_no = ''${excludeId ? " AND id <> $1" : ""}`,
    excludeId ? [excludeId] : []
  );
  if (rows.rows.some((r) => stockIdentityKey({ item_name: r.name, brand: r.brand, spec_model: r.spec }) === targetKey)) {
    throw new HttpError(409, "已有同品牌同货号（或同名同品牌同规格）的品种，请直接选用");
  }
}

// 唯一索引冲突转成中文提示
export function duplicateError(e: unknown): never {
  if ((e as { code?: string }).code === "23505") throw new HttpError(409, "已有同品牌同货号（或同名同品牌同规格）的品种，请直接选用");
  throw e;
}

export async function insertProduct(c: Db, p: ProductInput, userId: number): Promise<number> {
  await ensureNoDuplicateProduct(c, p);
  try {
    const r = await c.query<{ id: number }>(
      `INSERT INTO reagent_products(name, kind, brand, catalog_no, spec, storage, remarks, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8) RETURNING id`,
      [p.name, p.kind, p.brand, p.catalog_no, p.spec, p.storage, p.remarks, userId]
    );
    const id = r.rows[0].id;
    if (p.components) await saveComponents(c, id, p.components);
    return id;
  } catch (e) {
    duplicateError(e);
  }
}

// 组分按编号逐条更新：保留的组分 id 不变（组分管上的码继续有效），删掉的才删除
export async function saveComponents(c: Db, productId: number, list: ComponentInput[]) {
  const keep = list.filter((x) => x.id).map((x) => x.id);
  await c.query("DELETE FROM reagent_components WHERE product_id = $1 AND NOT (id = ANY($2::int[]))", [productId, keep]);
  for (const [i, x] of list.entries()) {
    if (x.id) {
      const r = await c.query("UPDATE reagent_components SET code=$3, name=$4, storage=$5, sort=$6 WHERE id=$1 AND product_id=$2", [x.id, productId, x.code, x.name, x.storage, i]);
      if (r.rowCount) continue;
    }
    await c.query("INSERT INTO reagent_components(product_id, code, name, storage, sort) VALUES ($1,$2,$3,$4,$5)", [productId, x.code, x.name, x.storage, i]);
  }
}

// 实物入库 / 配制：时间不填取服务器当前时间；有效期、开封日期选填
export function parseItem(body: Record<string, unknown>) {
  const at = str(body.received_at);
  let receivedAt: Date | null = null;
  if (at) {
    receivedAt = new Date(at);
    if (Number.isNaN(receivedAt.getTime())) throw new HttpError(400, "入库 / 配制时间格式不正确");
  }
  const date = (v: unknown, label: string) => {
    const s = str(v);
    if (!s) return null;
    if (!/^\d{4}-\d{2}-\d{2}$/.test(s)) throw new HttpError(400, `${label}格式应为 2026-12-01`);
    return s;
  };
  const cid = Number(body.container_id);
  const mid = Number(body.material_id);
  return {
    received_at: receivedAt,
    expires_on: date(body.expires_on, "有效期"),
    opened_on: date(body.opened_on, "开封日期"),
    location: limited(body.location, "位置", 120),
    aliquot_note: limited(body.aliquot_note, "分装规格/备注", 120),
    container_id: Number.isInteger(cid) && cid > 0 ? cid : null,
    material_id: Number.isInteger(mid) && mid > 0 ? mid : null,
  };
}

export async function insertItems(c: Db, productId: number, item: ReturnType<typeof parseItem>, count: number, userId: number): Promise<number[]> {
  const ids: number[] = [];
  for (let i = 0; i < count; i++) {
    const r = await c.query<{ id: number }>(
      `INSERT INTO reagent_items(product_id, received_at, operator_id, expires_on, opened_on, container_id, location, aliquot_note, material_id, status)
       VALUES ($1, coalesce($2, now()), $3, $4, $5, $6, $7, $8, $9, CASE WHEN $5::date IS NULL THEN 'unopened' ELSE 'in_use' END) RETURNING id`,
      [productId, item.received_at, userId, item.expires_on, item.opened_on, item.container_id, item.location, item.aliquot_note, item.material_id]
    );
    ids.push(r.rows[0].id);
  }
  return ids;
}

// 放进盒子：只能放进自己的盒子或公共盒
export async function checkContainer(c: Db, user: SessionUser, containerId: number | null) {
  if (!containerId) return;
  const r = await c.query("SELECT 1 FROM freezer_containers WHERE id = $1 AND (owner_id = $2 OR is_shared)", [containerId, user.id]);
  if (!r.rowCount) throw new HttpError(404, "盒子不存在或不是你的");
}

// 删除品种 / 实物：创建人或管理员
export const canManage = (user: SessionUser, createdBy: number | null) => user.role === "admin" || createdBy === user.id;

// 品种详情（含组分、未删除附件、实物）
export async function loadProduct(id: number) {
  const [product] = await query<Record<string, unknown> & { id: number; created_by: number | null }>(
    `SELECT p.*, u.display_name AS creator FROM reagent_products p LEFT JOIN users u ON u.id = p.created_by WHERE p.id = $1`,
    [id]
  );
  if (!product) return null;
  const [components, attachments, rawItems, compPlaces] = await Promise.all([
    query("SELECT id, code, name, storage FROM reagent_components WHERE product_id = $1 ORDER BY sort, id", [id]),
    query(
      `SELECT a.id, a.filename, a.mime, a.size, a.created_at, a.uploaded_by, u.display_name AS uploader
         FROM reagent_attachments a LEFT JOIN users u ON u.id = a.uploaded_by
        WHERE a.product_id = $1 AND a.deleted_at IS NULL ORDER BY a.created_at`,
      [id]
    ),
    query<Record<string, unknown> & { id: number }>(
      ITEM_SQL + " WHERE i.product_id = $1 ORDER BY (i.status = 'used_up'), i.received_at DESC, i.id DESC",
      [id]
    ),
    query<{ item_id: number; component_id: number; code: string; name: string; location: string; box_name: string | null; freezer_name: string | null }>(
      `SELECT ric.item_id, ric.component_id, rc.code, rc.name, ric.location, ct.name AS box_name, f.name AS freezer_name
         FROM reagent_item_components ric
         JOIN reagent_items i ON i.id = ric.item_id
         JOIN reagent_components rc ON rc.id = ric.component_id
         LEFT JOIN freezer_containers ct ON ct.id = ric.container_id
         LEFT JOIN freezers f ON f.id = ct.freezer_id
        WHERE i.product_id = $1
        ORDER BY rc.sort, rc.id`,
      [id]
    ),
  ]);
  const cpMap = new Map<number, { component_id: number; label: string; place: string }[]>();
  for (const cp of compPlaces) {
    const p = itemPlace(cp);
    if (!p) continue;
    const list = cpMap.get(cp.item_id) ?? [];
    list.push({ component_id: cp.component_id, label: cp.code || cp.name, place: p });
    cpMap.set(cp.item_id, list);
  }
  const items = rawItems.map((it) => ({ ...it, component_places: cpMap.get(it.id) ?? [] }));
  return { product, components, attachments, items };
}

export const ITEM_SQL = `SELECT i.id, i.product_id, i.received_at, i.expires_on::text AS expires_on, i.opened_on::text AS opened_on,
       i.location, i.aliquot_note, i.status, i.container_id, i.material_id, i.operator_id, u.display_name AS operator,
       ct.name AS box_name, f.name AS freezer_name,
       (SELECT q.code FROM qr_codes q WHERE q.target_kind = 'reagent_item' AND q.target_id = i.id AND q.status = 'bound' AND q.component_id IS NULL
         ORDER BY q.created_at LIMIT 1) AS code
  FROM reagent_items i
  LEFT JOIN users u ON u.id = i.operator_id
  LEFT JOIN freezer_containers ct ON ct.id = i.container_id
  LEFT JOIN freezers f ON f.id = ct.freezer_id`;

// 实物位置文字：所在盒子优先，否则用自由文字
export const itemPlace = (i: Record<string, unknown>) =>
  i.box_name ? `${i.freezer_name ?? ""} · 盒子「${i.box_name}」` : String(i.location ?? "");

// ---------------- 附件 ----------------
export const MAX_ATTACHMENT_MB = 20;
const TYPES: Record<string, { mime: string; magic: "pdf" | "zip" | "ole" | "png" | "jpg" }> = {
  pdf: { mime: "application/pdf", magic: "pdf" },
  docx: { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", magic: "zip" },
  xlsx: { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", magic: "zip" },
  doc: { mime: "application/msword", magic: "ole" },
  xls: { mime: "application/vnd.ms-excel", magic: "ole" },
  png: { mime: "image/png", magic: "png" },
  jpg: { mime: "image/jpeg", magic: "jpg" },
  jpeg: { mime: "image/jpeg", magic: "jpg" },
};
const MAGIC: Record<string, number[]> = {
  pdf: [0x25, 0x50, 0x44, 0x46], zip: [0x50, 0x4b, 0x03, 0x04], ole: [0xd0, 0xcf, 0x11, 0xe0],
  png: [0x89, 0x50, 0x4e, 0x47], jpg: [0xff, 0xd8, 0xff],
};

// 校验扩展名与文件头一致，返回 MIME
export function checkAttachment(filename: string, data: Uint8Array): string {
  const ext = filename.toLowerCase().match(/\.([a-z0-9]+)$/)?.[1] ?? "";
  const t = TYPES[ext];
  if (!t) throw new HttpError(415, "只支持 PDF、Word、Excel、PNG、JPG 文件");
  if (!data.length) throw new HttpError(400, "文件是空的");
  if (data.length > MAX_ATTACHMENT_MB * 1024 * 1024) throw new HttpError(413, `文件不能超过 ${MAX_ATTACHMENT_MB} MB`);
  if (!MAGIC[t.magic].every((b, i) => data[i] === b)) throw new HttpError(415, "文件内容与扩展名不符");
  return t.mime;
}

// 原文件名只存在数据库里：去掉路径与控制字符
export const cleanFilename = (name: string) =>
  (name.split(/[\\/]/).pop() ?? "").replace(/[\u0000-\u001f"]/g, "").trim().slice(0, 200) || "附件";

// 附件目录：lab.env 的 LAB_FILES_DIR（windows-wg 为 E:\lab-workspace\files），按内容摘要分子目录
export function filesDir(): string {
  const dir = (process.env.LAB_FILES_DIR ?? "").trim();
  if (!dir) throw new HttpError(503, "管理员尚未配置附件目录（lab.env 中的 LAB_FILES_DIR）");
  return join(dir, "reagents");
}
const pathFor = (sha: string) => join(filesDir(), sha.slice(0, 2), sha);

export async function storeFile(data: Uint8Array): Promise<string> {
  const sha = createHash("sha256").update(data).digest("hex");
  const p = pathFor(sha);
  try {
    await stat(p); // 内容相同的文件只存一份
  } catch {
    await mkdir(join(filesDir(), sha.slice(0, 2)), { recursive: true });
    const tmp = `${p}.${process.pid}.tmp`;
    await writeFile(tmp, data);
    await rename(tmp, p);
  }
  return sha;
}

export async function readStoredFile(sha: string): Promise<Buffer> {
  try {
    return await readFile(pathFor(sha));
  } catch {
    throw new HttpError(404, "附件文件已不存在，请联系管理员");
  }
}

// 删除标记超过 30 天、且没有任何未删除记录引用的文件：清理磁盘与记录（上传新附件时顺带做）
export async function purgeDeletedFiles() {
  const rows = await query<{ sha256: string }>(
    `SELECT sha256 FROM reagent_attachments GROUP BY sha256
      HAVING bool_and(deleted_at IS NOT NULL AND deleted_at < now() - interval '30 days')`
  );
  for (const { sha256 } of rows) {
    await unlink(pathFor(sha256)).catch(() => undefined);
    await query("DELETE FROM reagent_attachments WHERE sha256 = $1", [sha256]);
  }
}

// 下载响应头：PDF 与图片在浏览器里直接打开，Office 文件下载
export function contentDisposition(filename: string, mime: string) {
  const inline = mime === "application/pdf" || mime.startsWith("image/");
  return `${inline ? "inline" : "attachment"}; filename*=UTF-8''${encodeURIComponent(filename)}`;
}

// ---------------- 已购试剂匹配 ----------------
// 录入试剂时从部门采购记录带入（docs/lab-qr-codes.md 4.4）：本人申请的、近 90 天收货的排在前面
export async function matchPurchases(user: SessionUser, q: string) {
  const like = `%${q}%`;
  return query(
    `SELECT m.id, m.item_name, m.brand, m.spec_model, m.material_code, m.requester,
            m.unit, m.quantity::float8 AS quantity, m.received_qty::float8 AS received_qty,
            (SELECT count(*)::int FROM reagent_items i WHERE i.material_id = m.id) AS registered_count,
            to_char(coalesce(m.last_received_on, m.requested_on), 'YYYY-MM-DD') AS date
       FROM material_items m
      WHERE m.item_name <> '' AND (m.item_name ILIKE $1 OR m.brand ILIKE $1 OR m.spec_model ILIKE $1 OR m.material_code ILIKE $1)
      ORDER BY (m.requester = $2) DESC,
               (coalesce(m.last_received_on, m.requested_on) >= current_date - 90) DESC NULLS LAST,
               coalesce(m.last_received_on, m.requested_on) DESC NULLS LAST, m.id DESC
      LIMIT 15`,
    [like, user.display_name]
  );
}

export async function getPurchaseById(id: number) {
  const [row] = await query(
    `SELECT m.id, m.item_name, m.brand, m.spec_model, m.material_code, m.requester,
            m.unit, m.quantity::float8 AS quantity, m.received_qty::float8 AS received_qty,
            (SELECT count(*)::int FROM reagent_items i WHERE i.material_id = m.id) AS registered_count,
            to_char(coalesce(m.last_received_on, m.requested_on), 'YYYY-MM-DD') AS date
       FROM material_items m
      WHERE m.id = $1`,
    [id]
  );
  return row ?? null;
}
