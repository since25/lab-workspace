import { audit } from "@/lib/audit";
import { createSession } from "@/lib/auth";
import { query } from "@/lib/db";
import { HttpError, handle, ok, readJson, str } from "@/lib/http";
import { getLoginQr, hashSecret } from "@/lib/qr-login";

// 电脑凭 secret 查询结果；手机已确认则在这台电脑上建立正常会话（一次性）
export const POST = handle(async (req: Request, ctx: RouteContext<"/api/v1/auth/qr-login/[code]/claim">) => {
  const code = (await ctx.params).code;
  const secret = str((await readJson(req)).secret);
  const row = await getLoginQr(code);
  if (!secret || hashSecret(secret) !== row.secret_hash) throw new HttpError(403, "登录码不匹配，请刷新");
  if (row.status === "waiting") return ok({ status: row.expired ? "expired" : "waiting" });
  if (row.status !== "approved") return ok({ status: row.status });
  const used = await query<{ user_id: number }>(
    "UPDATE login_qr_requests SET status = 'used' WHERE code = $1 AND status = 'approved' RETURNING user_id",
    [code]
  );
  if (!used[0]) return ok({ status: "used" });
  const [u] = await query<{ id: number }>("SELECT id FROM users WHERE id = $1 AND is_active", [used[0].user_id]);
  if (!u) throw new HttpError(403, "账号已停用");
  await createSession(u.id);
  await audit(u.id, "auth.login", "user", u.id, { via: "qr_login", pc: row.pc_desc }, req);
  return ok({ status: "ok" });
});
