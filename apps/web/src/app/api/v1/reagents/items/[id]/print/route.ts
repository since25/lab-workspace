import { requireUser } from "@/lib/auth";
import { withTransaction } from "@/lib/db";
import { HttpError, handle, ok, readJson } from "@/lib/http";
import { requireLabelPrinting } from "@/lib/label-print";
import { parseCopies } from "@/lib/label-sources";
import { ensureCode, publicBase } from "@/lib/qr";
import { printQrLabels, type QrLabel } from "@/lib/qr-print";
import { labelTextFor } from "@/lib/qr-targets";

// 打印实物码与组分管码（docs/lab-qr-codes.md 5.1）：{printer_id, copies?, item?: boolean, component_ids?: number[]}
// 组分管码 = 这盒 + 这个组分，扫码打开这盒并定位到该组分；码已有就用原来那张
export const POST = handle(async (req: Request, ctx: RouteContext<"/api/v1/reagents/items/[id]/print">) => {
  const user = requireLabelPrinting(await requireUser());
  const id = Number((await ctx.params).id);
  const body = await readJson(req);
  const compIds = Array.isArray(body.component_ids) ? [...new Set(body.component_ids.map(Number).filter((n: number) => Number.isInteger(n) && n > 0))] : [];
  const withItem = body.item !== false;
  if (!withItem && !compIds.length) throw new HttpError(400, "请选择要打印的标签");
  publicBase();
  const labels = await withTransaction(async (c) => {
    const item = (await c.query("SELECT product_id FROM reagent_items WHERE id = $1", [id])).rows[0];
    if (!item) throw new HttpError(404, "试剂已不在系统里");
    const ok = await c.query("SELECT id FROM reagent_components WHERE product_id = $1 AND id = ANY($2::int[])", [item.product_id, compIds]);
    if (ok.rowCount !== compIds.length) throw new HttpError(400, "组分不属于这个品种，请刷新后重试");
    const out: QrLabel[] = [];
    for (const comp of [...(withItem ? [null] : []), ...(compIds as number[])]) {
      const code = await ensureCode(c, "reagent_item", id, user.id, comp);
      const row = { code, status: "bound" as const, target_kind: "reagent_item" as const, target_id: id, preset_name: "", bound_by: user.id, component_id: comp };
      out.push({ code, ...(await labelTextFor(row, c)) });
    }
    return out;
  });
  return ok(await printQrLabels(user, body.printer_id, labels, parseCopies(body.copies), "reagent", req));
});
