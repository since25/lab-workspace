import { audit } from "@/lib/audit";
import { requireScanUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { HttpError, handle, ok } from "@/lib/http";
import { canVoid, getCode } from "@/lib/qr-targets";

// 作废一张码（标签撕掉、贴错）：绑定人或管理员
export const POST = handle(async (req: Request, ctx: RouteContext<"/api/v1/qr/[code]/void">) => {
  const user = await requireScanUser();
  const row = await getCode((await ctx.params).code);
  if (row.status !== "bound") throw new HttpError(409, "只有已绑定的码可以作废");
  if (!canVoid(user, row)) throw new HttpError(403, "只有绑定人或管理员可以作废");
  await query("UPDATE qr_codes SET status = 'void', voided_by = $2, voided_at = now() WHERE code = $1", [row.code, user.id]);
  await audit(user.id, "qr.void", "qr_code", row.code, { kind: row.target_kind, target_id: row.target_id }, req);
  return ok({ ok: true });
});
