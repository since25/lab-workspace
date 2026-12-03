import { randomInt } from "node:crypto";
import type { PoolClient } from "pg";
import { HttpError } from "./http";

// 统一二维码（docs/lab-qr-codes.md）：码内容为 <LAB_PUBLIC_URL>/q/<短码>
// 短码 7 位，去掉易混的 0 O 1 I L；随机生成，不用流水号
export const CODE_ALPHABET = "23456789ABCDEFGHJKMNPQRSTUVWXYZ";
export const CODE_LEN = 7;
const CODE_RE = /^[2-9A-HJKMNP-Z]{7}$/;

export type QrKind = "freezer_box" | "freezer_sample" | "cell_batch" | "reagent_item";
export const QR_KINDS: QrKind[] = ["freezer_box", "freezer_sample", "cell_batch", "reagent_item"];

export function newCode(): string {
  let s = "";
  for (let i = 0; i < CODE_LEN; i++) s += CODE_ALPHABET[randomInt(CODE_ALPHABET.length)];
  return s;
}

// 扫码时手输或大小写不一也能认：统一转大写后校验格式
export function normalizeCode(v: string): string | null {
  const s = v.trim().toUpperCase();
  return CODE_RE.test(s) ? s : null;
}

// 二维码里的网址前缀：管理员在 lab.env 配置的单位内网地址。未配置时不打印，避免打出错误地址
export function publicBase(): string {
  const base = (process.env.LAB_PUBLIC_URL ?? "").trim().replace(/\/+$/, "");
  if (!/^https?:\/\/[^\s/]+$/.test(base)) throw new HttpError(400, "管理员尚未配置二维码地址（lab.env 中的 LAB_PUBLIC_URL），暂不能打印二维码标签");
  return base;
}

export const qrUrl = (code: string) => `${publicBase()}/q/${code}`;

type Db = Pick<PoolClient, "query">;

// 新建一张码；极少数撞码时重试
export async function insertCode(
  c: Db, fields: { status: "blank" | "bound"; kind?: QrKind; target_id?: number; component_id?: number | null; preset_name?: string; user_id: number }
): Promise<string> {
  for (let i = 0; i < 5; i++) {
    const code = newCode();
    const r = await c.query(
      `INSERT INTO qr_codes(code, status, target_kind, target_id, component_id, preset_name, created_by, bound_by, bound_at)
       VALUES ($1,$2,$3,$4,$5,$6,$7,$8,$9) ON CONFLICT (code) DO NOTHING RETURNING code`,
      [code, fields.status, fields.kind ?? null, fields.target_id ?? null, fields.component_id ?? null, fields.preset_name ?? "", fields.user_id,
        fields.status === "bound" ? fields.user_id : null, fields.status === "bound" ? new Date() : null]
    );
    if (r.rowCount) return code;
  }
  throw new HttpError(500, "生成二维码失败，请重试");
}

// 对象的二维码：已有就用最早那张（重打用同一张码），没有就新建一张。
// componentId：试剂组分管码（某实物 + 某组分），与实物本身的码分开
export async function ensureCode(c: Db, kind: QrKind, targetId: number, userId: number, componentId: number | null = null): Promise<string> {
  const r = await c.query<{ code: string }>(
    `SELECT code FROM qr_codes WHERE target_kind = $1 AND target_id = $2 AND status = 'bound'
        AND component_id IS NOT DISTINCT FROM $3::int ORDER BY created_at, code LIMIT 1`,
    [kind, targetId, componentId]
  );
  return r.rows[0]?.code ?? insertCode(c, { status: "bound", kind, target_id: targetId, component_id: componentId, user_id: userId });
}

// 批量取对象的二维码（标签打印用）：id → 码
export async function ensureCodes(c: Db, kind: QrKind, ids: number[], userId: number): Promise<Map<number, string>> {
  const out = new Map<number, string>();
  for (const id of [...new Set(ids)]) out.set(id, await ensureCode(c, kind, id, userId));
  return out;
}

// 业务记录删除时，事务内把指向它的二维码置为 void（保留 target_kind / target_id 满足表 CHECK 约束）
export async function voidQrCodesForTarget(c: Db, kind: QrKind, targetId: number, userId: number): Promise<number> {
  const r = await c.query(
    `UPDATE qr_codes
        SET status = 'void', voided_by = $3, voided_at = now()
      WHERE target_kind = $1 AND target_id = $2 AND status <> 'void'`,
    [kind, targetId, userId]
  );
  return r.rowCount ?? 0;
}
