import type { PoolClient } from "pg";
import { canViewAllFreezer, type SessionUser } from "./auth";
import { query } from "./db";
import { formatLocation, type ContainerPos } from "./freezer";
import { boxAccess } from "./freezer-box";
import { CONTAINER_SQL } from "./freezer-server";
import { HttpError, str } from "./http";
import { normalizeCode, type QrKind } from "./qr";
import { QR_MAX_SAMPLE, formatPassage, formatQrDetails, shortPosition, truncateQrText } from "./qr-label-format";

export { shortPosition };

// 扫码后各类对象的页面数据、权限与标签文字（docs/lab-qr-codes.md 第 3、4、8 节）

type Db = Pick<PoolClient, "query">;
const db: Db = { query: (text: string, params?: unknown[]) => query(text, params).then((rows) => ({ rows })) } as unknown as Db;

export type CodeRow = {
  code: string; status: "blank" | "bound" | "void"; target_kind: QrKind | null; target_id: number | null;
  preset_name: string; bound_by: number | null; component_id?: number | null;
};

export async function getCode(raw: string, c: Db = db, lock = false): Promise<CodeRow> {
  const code = normalizeCode(raw);
  if (!code) throw new HttpError(404, "这不是本系统的二维码");
  const r = await c.query<CodeRow>(
    `SELECT code, status, target_kind, target_id, preset_name, bound_by, component_id FROM qr_codes WHERE code = $1${lock ? " FOR UPDATE" : ""}`,
    [code]
  );
  if (!r.rows[0]) throw new HttpError(404, "这不是本系统的二维码");
  return r.rows[0];
}

export const canVoid = (user: SessionUser, row: CodeRow) => user.role === "admin" || row.bound_by === user.id;

// ---- 冰箱样品（一管）----
export type SampleRow = {
  id: number; name: string; project_no: string; sample_type: string; remarks: string; status: string;
  stored_on: string; owner_id: number; owner_name: string; container_id: number | null;
};

export async function loadSample(id: number, c: Db = db) {
  const r = await c.query<SampleRow>(
    `SELECT s.id, s.name, s.project_no, s.sample_type, s.remarks, s.status, to_char(s.stored_on, 'YYYY-MM-DD') AS stored_on,
            s.owner_id, u.display_name AS owner_name, s.container_id
       FROM freezer_samples s JOIN users u ON u.id = s.owner_id WHERE s.id = $1`,
    [id]
  );
  const s = r.rows[0];
  if (!s) return null;
  const ct = s.container_id
    ? ((await c.query(`${CONTAINER_SQL} WHERE ct.id = $1`, [s.container_id])).rows[0] as (ContainerPos & { id: number; owner_id: number; is_shared: boolean }) | undefined)
    : undefined;
  return { sample: s, container: ct ?? null };
}

// 能否看样品内容：主人；放在公共盒里的；管理员或「冰箱总览」。其余只显示主人
export function canSeeSample(user: SessionUser, s: SampleRow, ct: { is_shared: boolean } | null) {
  return s.owner_id === user.id || (s.status === "stored" && !!ct?.is_shared) || canViewAllFreezer(user);
}

// ---- 细胞冻存（一批）----
export const CELL_VIEW_SQL = `SELECT c.id, c.cell_name, c.passage, c.source, c.density, c.viability, c.freezing_medium, c.tube_count,
       c.depositor, to_char(c.frozen_on, 'YYYY-MM-DD') AS frozen_on, c.rack_no, c.layer_no, c.remarks, c.entry_status
  FROM cell_inventory c WHERE c.id = $1`;

export async function cellTakes(id: number) {
  return query<{ actor: string; count: number; created_at: string }>(
    `SELECT u.display_name AS actor, (a.metadata_json->>'count')::int AS count, a.created_at
       FROM audit_logs a LEFT JOIN users u ON u.id = a.actor_id
      WHERE a.resource_type = 'cell' AND a.resource_id = $1 AND a.action = 'cell.take'
      ORDER BY a.created_at DESC, a.id DESC LIMIT 50`,
    [String(id)]
  );
}

// 补录 / 扫码新建细胞批次的字段（docs/lab-qr-codes.md 4.2）
export function parseCellEntry(body: Record<string, unknown>, requirePlace: boolean) {
  const int = (v: unknown, label: string, min: number, max = Infinity) => {
    const s = str(v);
    if (!s) return null;
    const n = Number(s);
    if (!Number.isInteger(n) || n < min || n > max) throw new HttpError(400, `${label}必须是 ${min}${max < Infinity ? `–${max}` : " 以上"}的整数`);
    return n;
  };
  const viabilityRaw = str(body.viability).replace(/%$/, "");
  const viability = viabilityRaw === "" ? null : Number(viabilityRaw);
  if (viability !== null && !(Number.isFinite(viability) && viability >= 0 && viability <= 100)) throw new HttpError(400, "活率必须是 0–100 的数字");
  const out = {
    cell_name: str(body.cell_name),
    passage: str(body.passage),
    source: str(body.source),
    density: str(body.density),
    viability,
    freezing_medium: str(body.freezing_medium),
    tube_count: int(body.tube_count, "支数", 0),
    depositor: str(body.depositor),
    frozen_on: str(body.frozen_on) || null,
    rack_no: int(body.rack_no, "架号", 1),
    layer_no: int(body.layer_no, "层", 1, 10),
    remarks: str(body.remarks),
  };
  if (!out.cell_name) throw new HttpError(400, "细胞名称不能为空");
  if (out.frozen_on && !/^\d{4}-\d{2}-\d{2}$/.test(out.frozen_on)) throw new HttpError(400, "冻存日期格式应为 2026-12-01");
  if ((out.rack_no === null) !== (out.layer_no === null)) throw new HttpError(400, "架号和层要同时填写");
  if (requirePlace && out.rack_no === null) throw new HttpError(400, "请填写位置（架号和层）");
  return out;
}

// ---- 盒子 ----
export async function loadBox(id: number, c: Db = db) {
  return ((await c.query(`${CONTAINER_SQL} WHERE ct.id = $1`, [id])).rows[0] as
    (ContainerPos & { id: number; name: string; owner_id: number; is_shared: boolean; owner_name: string }) | undefined) ?? null;
}

// 绑定盒子：自己的，或公共盒
export function canBindBox(user: SessionUser, box: { owner_id: number; is_shared: boolean }) {
  const a = boxAccess(user, box);
  return a === "owner" || a === "shared";
}

// 标签文字：左侧二维码，右侧大字一行 + 小字一行（与桌面批量二维码打印共用分隔与截断规则）
export async function labelTextFor(row: CodeRow, c: Db = db): Promise<{ sample: string; note: string }> {
  if (row.status === "blank" || !row.target_kind) {
    return { sample: truncateQrText(row.preset_name || row.code, QR_MAX_SAMPLE), note: formatQrDetails([row.preset_name ? row.code : ""]) };
  }
  if (row.target_kind === "freezer_box") {
    const box = await loadBox(row.target_id!, c);
    if (!box) throw new HttpError(404, "这个盒子已不在系统里");
    return { sample: truncateQrText(box.name, QR_MAX_SAMPLE), note: formatQrDetails([shortPosition(box)]) };
  }
  if (row.target_kind === "freezer_sample") {
    const r = await loadSample(row.target_id!, c);
    if (!r) throw new HttpError(404, "样品已不在系统里");
    return { sample: truncateQrText(r.sample.name, QR_MAX_SAMPLE), note: formatQrDetails([r.sample.stored_on, r.container?.name]) };
  }
  if (row.target_kind === "reagent_item") {
    const r = (await c.query(
      `SELECT p.name, to_char(i.received_at, 'YYYY-MM-DD') AS received, i.expires_on::text AS expires_on,
              rc.code AS comp_code, rc.name AS comp_name
         FROM reagent_items i JOIN reagent_products p ON p.id = i.product_id
         LEFT JOIN reagent_components rc ON rc.id = $2 AND rc.product_id = p.id
        WHERE i.id = $1`,
      [row.target_id, row.component_id ?? null]
    )).rows[0] as Record<string, string | null> | undefined;
    if (!r) throw new HttpError(404, "试剂已不在系统里");
    // 组分管码：大字为组分编号（或名称），小字为品种名；实物码：大字为品种名，小字为日期与有效期
    if (r.comp_code || r.comp_name) {
      return {
        sample: truncateQrText(String(r.comp_code || r.comp_name), QR_MAX_SAMPLE),
        note: formatQrDetails([r.name, r.comp_code ? r.comp_name : ""]),
      };
    }
    return {
      sample: truncateQrText(String(r.name), QR_MAX_SAMPLE),
      note: formatQrDetails([r.received, r.expires_on ? `有效期 ${r.expires_on}` : ""]),
    };
  }
  const cell = (await c.query(CELL_VIEW_SQL, [row.target_id])).rows[0] as Record<string, unknown> | undefined;
  if (!cell) throw new HttpError(404, "细胞记录已不在系统里");
  return {
    sample: truncateQrText(String(cell.cell_name), QR_MAX_SAMPLE),
    note: formatQrDetails([formatPassage(cell.passage), String(cell.frozen_on ?? "")]),
  };
}

export const locationText = (ct: ContainerPos | null) => (ct ? formatLocation(ct) : "");

// 从网址里认出盒子：新码 /q/<短码>（已绑定盒子）或旧码 /f/b/<编号>
export async function boxFromText(text: string): Promise<number | null> {
  let path = "";
  try {
    path = new URL(text).pathname;
  } catch {
    return null;
  }
  const old = path.match(/^\/f\/b\/(\d+)$/);
  if (old) return Number(old[1]);
  const m = path.match(/^\/q\/([^/]+)$/i);
  const code = m ? normalizeCode(m[1]) : null;
  if (!code) return null;
  const [row] = await query<{ target_id: number }>(
    "SELECT target_id FROM qr_codes WHERE code = $1 AND status = 'bound' AND target_kind = 'freezer_box'",
    [code]
  );
  return row?.target_id ?? null;
}
