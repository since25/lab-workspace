import { audit } from "@/lib/audit";
import { requireUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { HttpError, handle, ok } from "@/lib/http";

// 注销自己的一张设备凭证（如手机丢了）
export const DELETE = handle(async (req: Request, ctx: RouteContext<"/api/v1/auth/devices/[id]">) => {
  const user = await requireUser();
  const id = Number((await ctx.params).id);
  const rows = await query(
    "UPDATE device_tokens SET revoked_at = now() WHERE id = $1 AND user_id = $2 AND revoked_at IS NULL RETURNING id",
    [id, user.id]
  );
  if (!rows[0]) throw new HttpError(404, "设备不存在或已注销");
  await audit(user.id, "auth.device_revoke", "device_token", id, {}, req);
  return ok({ ok: true });
});
