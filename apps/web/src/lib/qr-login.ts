import { createHash, randomBytes } from "node:crypto";
import bcrypt from "bcryptjs";
import type { ScanUser } from "./auth";
import { query } from "./db";
import { HttpError } from "./http";

// 电脑扫码登录（docs/lab-qr-codes.md 7.2）
// - code：印在电脑登录页的二维码里，手机扫码后据此确认；
// - secret：只留在电脑页面内存里，电脑凭它领取会话。手机只知道 code，不能替电脑领会话。
export const LOGIN_QR_SECONDS = 120;
// 设备凭证距离上次输密码超过这个天数，确认电脑登录前要再输一次密码
export const PASSWORD_RECHECK_DAYS = 30;
const MAX_WAITING = 200;

export const hashSecret = (s: string) => createHash("sha256").update(s).digest("hex");

export function needPassword(user: ScanUser, now = Date.now()): boolean {
  if (user.via !== "device") return false;
  return !user.password_at || now - new Date(user.password_at).getTime() > PASSWORD_RECHECK_DAYS * 86400_000;
}

export async function createLoginQr(pcDesc: string) {
  await query("DELETE FROM login_qr_requests WHERE expires_at < now() - interval '1 hour'");
  const [{ n }] = await query<{ n: number }>("SELECT count(*)::int AS n FROM login_qr_requests WHERE status = 'waiting' AND expires_at > now()");
  if (n >= MAX_WAITING) throw new HttpError(429, "扫码登录请求太多，请稍后再试");
  const code = randomBytes(18).toString("base64url");
  const secret = randomBytes(32).toString("base64url");
  const [row] = await query<{ expires_at: Date }>(
    `INSERT INTO login_qr_requests(code, secret_hash, pc_desc, expires_at)
     VALUES ($1, $2, $3, now() + interval '${LOGIN_QR_SECONDS} seconds') RETURNING expires_at`,
    [code, hashSecret(secret), pcDesc]
  );
  return { code, secret, expires_at: row.expires_at };
}

export type LoginQrRow = { code: string; status: string; pc_desc: string; user_id: number | null; secret_hash: string; expired: boolean };

export async function getLoginQr(code: string): Promise<LoginQrRow> {
  const [row] = await query<LoginQrRow>(
    "SELECT code, status, pc_desc, user_id, secret_hash, expires_at < now() AS expired FROM login_qr_requests WHERE code = $1",
    [code]
  );
  if (!row) throw new HttpError(404, "登录码不存在，请在电脑上刷新");
  return row;
}

// 手机端确认前核对密码（只在需要时）；通过后把这张设备凭证的「上次输密码时间」更新为现在
export async function recheckPassword(user: ScanUser, password: string) {
  if (!needPassword(user)) return;
  if (!password) throw new HttpError(428, "这台手机较久没输过密码，请输入密码后确认");
  const [row] = await query<{ password_hash: string }>("SELECT password_hash FROM users WHERE id = $1", [user.id]);
  if (!row || !(await bcrypt.compare(password, row.password_hash))) throw new HttpError(400, "密码不正确");
  await query("UPDATE device_tokens SET password_at = now() WHERE id = $1", [user.device_id]);
}
