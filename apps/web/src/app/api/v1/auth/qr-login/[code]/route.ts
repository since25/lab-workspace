import { audit } from "@/lib/audit";
import { requireScanUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { HttpError, handle, ok, readJson, str } from "@/lib/http";
import { getLoginQr, needPassword, recheckPassword } from "@/lib/qr-login";

// 手机扫电脑登录码后看到的信息（正常登录或设备凭证均可）
export const GET = handle(async (_req: Request, ctx: RouteContext<"/api/v1/auth/qr-login/[code]">) => {
  const user = await requireScanUser();
  const row = await getLoginQr((await ctx.params).code);
  return ok({
    status: row.expired && row.status === "waiting" ? "expired" : row.status,
    pc_desc: row.pc_desc,
    need_password: needPassword(user),
    display_name: user.display_name,
  });
});

// 手机确认 / 拒绝：{action: "approve" | "reject", password?}
export const POST = handle(async (req: Request, ctx: RouteContext<"/api/v1/auth/qr-login/[code]">) => {
  const user = await requireScanUser();
  const code = (await ctx.params).code;
  const body = await readJson(req);
  const action = str(body.action);
  if (action !== "approve" && action !== "reject") throw new HttpError(400, "不支持的操作");
  const row = await getLoginQr(code);
  if (row.status !== "waiting" || row.expired) throw new HttpError(409, "登录码已失效，请在电脑上刷新");
  if (action === "approve") await recheckPassword(user, String(body.password ?? ""));
  const rows = await query(
    `UPDATE login_qr_requests SET status = $2, user_id = $3 WHERE code = $1 AND status = 'waiting' AND expires_at > now() RETURNING code`,
    [code, action === "approve" ? "approved" : "rejected", action === "approve" ? user.id : null]
  );
  if (!rows[0]) throw new HttpError(409, "登录码已失效，请在电脑上刷新");
  await audit(user.id, action === "approve" ? "auth.qr_login_approve" : "auth.qr_login_reject", "user", user.id,
    { pc: row.pc_desc, via: user.via }, req);
  return ok({ ok: true });
});
