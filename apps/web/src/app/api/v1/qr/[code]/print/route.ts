import { requireScanUser } from "@/lib/auth";
import { HttpError, handle, ok, readJson } from "@/lib/http";
import { requireLabelPrinting } from "@/lib/label-print";
import { parseCopies } from "@/lib/label-sources";
import { printQrLabels } from "@/lib/qr-print";
import { canSeeSample, getCode, labelTextFor, loadSample } from "@/lib/qr-targets";

// 手机重打本码标签（docs/lab-qr-codes.md 7.3）：同一张码，文字取最新数据；设备凭证可用，仍受「标签打印」开关约束
export const POST = handle(async (req: Request, ctx: RouteContext<"/api/v1/qr/[code]/print">) => {
  const user = requireLabelPrinting(await requireScanUser());
  const body = await readJson(req);
  const row = await getCode((await ctx.params).code);
  if (row.status === "void") throw new HttpError(409, "这张码已作废");
  if (row.target_kind === "freezer_sample") {
    const r = await loadSample(row.target_id!);
    if (!r || !canSeeSample(user, r.sample, r.container)) throw new HttpError(403, "没有权限打印这管样品的标签");
  }
  const text = await labelTextFor(row);
  return ok(await printQrLabels(user, body.printer_id, [{ code: row.code, ...text, box: row.target_kind === "freezer_box" }], parseCopies(body.copies), "reprint", req));
});
