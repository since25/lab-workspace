import { audit } from "@/lib/audit";
import { requireUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { HttpError, handle, ok } from "@/lib/http";
import { checkAttachment, cleanFilename, purgeDeletedFiles, storeFile } from "@/lib/reagents";

// 上传附件（说明书、质检报告、配方等）：PDF / Word / Excel / 图片，单个 ≤20 MB
export const POST = handle(async (req: Request, ctx: RouteContext<"/api/v1/reagents/[id]/attachments">) => {
  const user = await requireUser();
  const id = Number((await ctx.params).id);
  let file: FormDataEntryValue | null;
  try {
    file = (await req.formData()).get("file");
  } catch {
    throw new HttpError(400, "请选择要上传的文件");
  }
  if (!(file instanceof File)) throw new HttpError(400, "请选择要上传的文件");
  const [p] = await query("SELECT 1 FROM reagent_products WHERE id = $1", [id]);
  if (!p) throw new HttpError(404, "品种不存在");
  const filename = cleanFilename(file.name);
  const data = new Uint8Array(await file.arrayBuffer());
  const mime = checkAttachment(filename, data);
  await purgeDeletedFiles().catch((e) => console.error("清理已删除附件失败", e));
  const sha = await storeFile(data);
  const [row] = await query<{ id: number }>(
    "INSERT INTO reagent_attachments(product_id, filename, mime, size, sha256, uploaded_by) VALUES ($1,$2,$3,$4,$5,$6) RETURNING id",
    [id, filename, mime, data.length, sha, user.id]
  );
  await audit(user.id, "reagent.attachment_add", "reagent", id, { attachment_id: row.id, filename, size: data.length }, req);
  return ok({ id: row.id }, 201);
});
