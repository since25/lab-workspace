import { audit } from "@/lib/audit";
import { requireScanUser, requireUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { HttpError, handle, ok } from "@/lib/http";
import { contentDisposition, readStoredFile } from "@/lib/reagents";

type Att = { id: number; product_id: number; filename: string; mime: string; sha256: string; uploaded_by: number | null };

// 下载 / 在手机上打开附件（任何登录成员，含设备凭证）
export const GET = handle(async (_req: Request, ctx: RouteContext<"/api/v1/reagents/attachments/[id]">) => {
  await requireScanUser();
  const [a] = await query<Att>("SELECT * FROM reagent_attachments WHERE id = $1 AND deleted_at IS NULL", [Number((await ctx.params).id)]);
  if (!a) throw new HttpError(404, "附件不存在或已删除");
  const data = await readStoredFile(a.sha256);
  return new Response(new Uint8Array(data), {
    headers: {
      "content-type": a.mime,
      "content-length": String(data.length),
      "content-disposition": contentDisposition(a.filename, a.mime),
      "x-content-type-options": "nosniff",
      "cache-control": "private, max-age=300",
    },
  });
});

// 删除附件：上传人或管理员；只做标记，文件 30 天后清理
export const DELETE = handle(async (req: Request, ctx: RouteContext<"/api/v1/reagents/attachments/[id]">) => {
  const user = await requireUser();
  const [a] = await query<Att>("SELECT * FROM reagent_attachments WHERE id = $1 AND deleted_at IS NULL", [Number((await ctx.params).id)]);
  if (!a) throw new HttpError(404, "附件不存在或已删除");
  if (user.role !== "admin" && a.uploaded_by !== user.id) throw new HttpError(403, "只有上传人或管理员可以删除");
  await query("UPDATE reagent_attachments SET deleted_at = now() WHERE id = $1", [a.id]);
  await audit(user.id, "reagent.attachment_delete", "reagent", a.product_id, { attachment_id: a.id, filename: a.filename }, req);
  return ok({ ok: true });
});
