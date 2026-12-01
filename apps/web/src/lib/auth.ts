import { createHash, randomBytes } from "node:crypto";
import { cookies } from "next/headers";
import bcrypt from "bcryptjs";
import { query } from "./db";
import { HttpError } from "./http";

export type Role = "admin" | "member";
export interface SessionUser {
  id: number;
  username: string;
  display_name: string;
  role: Role;
  // 「冰箱总览」附加权限：可只读查看全部人员的冰箱内容
  freezer_view_all: boolean;
  // 标签打印可见性按账号开通，与「冰箱总览」同一模型，不再经过租户门禁
  label_print_enabled: boolean;
}

// 管理员或开启了「冰箱总览」的成员可只读查看全部人员的冰箱内容
export const canViewAllFreezer = (u: SessionUser) => u.role === "admin" || u.freezer_view_all;

export const SESSION_COOKIE = "lab_session";
const SESSION_DAYS = 7;
const MAX_FAILED = 5;
const LOCK_MINUTES = 15;

let dummyHash: Promise<string> | undefined;

const tokenHash = (token: string) => createHash("sha256").update(token).digest("hex");

export function hashPassword(pw: string) {
  return bcrypt.hash(pw, 12);
}

export function validatePassword(pw: string): string | null {
  return pw.length >= 8 ? null : "密码至少 8 位";
}

// 校验用户名密码；连续失败 5 次锁定 15 分钟
export async function verifyLogin(username: string, password: string): Promise<SessionUser> {
  const rows = await query<SessionUser & { password_hash: string; is_active: boolean; failed_attempts: number; locked_until: Date | null }>(
    `SELECT u.id, u.username, u.display_name, u.role, u.freezer_view_all, u.password_hash, u.is_active,
            u.failed_attempts, u.locked_until, u.label_print_enabled
       FROM users u WHERE u.username = $1`,
    [username]
  );
  const u = rows[0];
  if (!u || !u.is_active) {
    // 用户不存在时也做一次哈希，避免通过耗时判断账号是否存在
    dummyHash ??= bcrypt.hash("dummy-password", 12);
    await bcrypt.compare(password, await dummyHash);
    throw new HttpError(401, "用户名或密码错误");
  }
  if (u.locked_until && u.locked_until > new Date()) {
    throw new HttpError(423, "密码错误次数过多，账号已临时锁定，请 15 分钟后再试或联系管理员");
  }
  if (!(await bcrypt.compare(password, u.password_hash))) {
    const failed = u.failed_attempts + 1;
    const lock = failed >= MAX_FAILED;
    await query(
      `UPDATE users SET failed_attempts = $2,
         locked_until = CASE WHEN $3 THEN now() + interval '${LOCK_MINUTES} minutes' ELSE locked_until END
       WHERE id = $1`,
      [u.id, lock ? 0 : failed, lock]
    );
    throw new HttpError(401, "用户名或密码错误");
  }
  await query("UPDATE users SET failed_attempts = 0, locked_until = NULL WHERE id = $1", [u.id]);
  return { id: u.id, username: u.username, display_name: u.display_name, role: u.role, freezer_view_all: u.freezer_view_all,
    label_print_enabled: u.label_print_enabled };
}

export async function createSession(userId: number) {
  const token = randomBytes(32).toString("base64url");
  const expires = new Date(Date.now() + SESSION_DAYS * 86400_000);
  await query("INSERT INTO sessions(id, user_id, expires_at) VALUES ($1,$2,$3)", [tokenHash(token), userId, expires]);
  await query("DELETE FROM sessions WHERE expires_at < now()");
  const jar = await cookies();
  jar.set(SESSION_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    // 内网 http 部署时为 false；上 HTTPS 后在环境变量里打开
    secure: process.env.COOKIE_SECURE === "true",
    path: "/",
    expires,
  });
}

export async function destroySession() {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (token) await query("DELETE FROM sessions WHERE id = $1", [tokenHash(token)]);
  jar.delete(SESSION_COOKIE);
}

export async function getCurrentUser(): Promise<SessionUser | null> {
  const jar = await cookies();
  const token = jar.get(SESSION_COOKIE)?.value;
  if (!token) return null;
  const rows = await query<SessionUser>(
    `SELECT u.id, u.username, u.display_name, u.role, u.freezer_view_all, u.label_print_enabled
       FROM sessions s JOIN users u ON u.id = s.user_id
       WHERE s.id = $1 AND s.expires_at > now() AND u.is_active`,
    [tokenHash(token)]
  );
  return rows[0] ?? null;
}

export async function requireUser(role?: Role): Promise<SessionUser> {
  const u = await getCurrentUser();
  if (!u) throw new HttpError(401, "请先登录");
  if (role === "admin" && u.role !== "admin") throw new HttpError(403, "需要管理员权限");
  return u;
}

// ---- 手机设备凭证（docs/lab-qr-codes.md 7.1）----
// 手机登录时勾选「记住这台手机」后发放；只能用于扫码相关页面与接口（requireScanUser），
// 最后一次使用起 180 天内有效；一个账号可有多张（Safari、微信等各一张）。
export const DEVICE_COOKIE = "lab_device";
const DEVICE_IDLE_DAYS = 180;
// 浏览器 cookie 最长保留约 400 天；实际有效期以服务器端 expires_at 为准
const DEVICE_COOKIE_DAYS = 400;

export interface ScanUser extends SessionUser {
  // 本次请求凭什么认的人：session = 正常登录；device = 设备凭证
  via: "session" | "device";
  device_id: number | null;
  // 设备凭证上次输密码的时间（扫码登录电脑时超过 30 天需再输一次）
  password_at: Date | null;
}

// 从 User-Agent 粗略写出「iPhone · 微信」之类的设备描述，只用于「我的设备」列表辨认
export function describeDevice(ua: string): string {
  const os = /iPhone/.test(ua) ? "iPhone" : /iPad/.test(ua) ? "iPad" : /Android/.test(ua) ? "安卓"
    : /Windows/.test(ua) ? "Windows" : /Mac OS X/.test(ua) ? "Mac" : "其他设备";
  const app = /MicroMessenger/.test(ua) ? "微信" : /EdgA?\//.test(ua) ? "Edge" : /CriOS|Chrome\//.test(ua) ? "Chrome"
    : /Firefox|FxiOS/.test(ua) ? "Firefox" : /Safari\//.test(ua) ? "Safari" : "浏览器";
  return `${os} · ${app}`;
}

export async function issueDeviceToken(userId: number, ua: string) {
  const token = randomBytes(32).toString("base64url");
  await query(
    `INSERT INTO device_tokens(token_hash, user_id, device_desc, expires_at)
     VALUES ($1, $2, $3, now() + interval '${DEVICE_IDLE_DAYS} days')`,
    [tokenHash(token), userId, describeDevice(ua)]
  );
  const jar = await cookies();
  jar.set(DEVICE_COOKIE, token, {
    httpOnly: true,
    sameSite: "lax",
    secure: process.env.COOKIE_SECURE === "true",
    path: "/",
    expires: new Date(Date.now() + DEVICE_COOKIE_DAYS * 86400_000),
  });
}

// 当前浏览器的设备凭证编号（退出登录时一并注销）
export async function currentDeviceId(): Promise<number | null> {
  const token = (await cookies()).get(DEVICE_COOKIE)?.value;
  if (!token) return null;
  const [row] = await query<{ id: number }>("SELECT id FROM device_tokens WHERE token_hash = $1", [tokenHash(token)]);
  return row?.id ?? null;
}

// 注销某人的全部设备凭证（改密码、重置密码、停用账号时）
export async function revokeDevices(userId: number) {
  await query("UPDATE device_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL", [userId]);
}

// 扫码相关页面与接口用：先认正常登录，没有再认设备凭证。每次使用把有效期顺延 180 天。
export async function getScanUser(): Promise<ScanUser | null> {
  const u = await getCurrentUser();
  if (u) return { ...u, via: "session", device_id: null, password_at: null };
  const token = (await cookies()).get(DEVICE_COOKIE)?.value;
  if (!token) return null;
  const [row] = await query<SessionUser & { device_id: number; password_at: Date }>(
    `UPDATE device_tokens d SET last_used_at = now(), expires_at = now() + interval '${DEVICE_IDLE_DAYS} days'
       FROM users u
      WHERE d.token_hash = $1 AND u.id = d.user_id AND d.revoked_at IS NULL AND d.expires_at > now() AND u.is_active
      RETURNING u.id, u.username, u.display_name, u.role, u.freezer_view_all, u.label_print_enabled,
                d.id AS device_id, d.password_at`,
    [tokenHash(token)]
  );
  return row ? { ...row, via: "device" } : null;
}

export async function requireScanUser(): Promise<ScanUser> {
  const u = await getScanUser();
  if (!u) throw new HttpError(401, "请先登录");
  return u;
}
