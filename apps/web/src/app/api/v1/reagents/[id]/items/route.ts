import { audit } from "@/lib/audit";
import { requireUser } from "@/lib/auth";
import { withTransaction } from "@/lib/db";
import { HttpError, handle, ok, readJson } from "@/lib/http";
import { requireLabelPrinting } from "@/lib/label-print";
import { ensureCode, publicBase } from "@/lib/qr";
import { printQrLabels } from "@/lib/qr-print";
import { labelTextFor } from "@/lib/qr-targets";
import { checkContainer, insertItems, parseItem } from "@/lib/reagents";

const MAX_ITEMS = 50;

// 入库 / 配制 N 盒（瓶）：每盒一条实物、一张码；带 printer_id 时同时打印（docs/lab-qr-codes.md 4.3、5.1）
// {count, received_at?, expires_on?, opened_on?, location?, container_id?, material_id?, printer_id?}
export const POST = handle(async (req: Request, ctx: RouteContext<"/api/v1/reagents/[id]/items">) => {
  const user = await requireUser();
  const productId = Number((await ctx.params).id);
  const body = await readJson(req);
  const count = Number(body.count ?? 1);
  if (!Number.isInteger(count) || count < 1 || count > MAX_ITEMS) throw new HttpError(400, `数量必须是 1–${MAX_ITEMS} 的整数`);
  const item = parseItem(body);
  const print = body.printer_id !== undefined && body.printer_id !== null && body.printer_id !== "";
  if (print) {
    requireLabelPrinting(user);
    publicBase();
  }
  const { ids, labels } = await withTransaction(async (c) => {
    const p = (await c.query("SELECT name FROM reagent_products WHERE id = $1", [productId])).rows[0];
    if (!p) throw new HttpError(404, "品种不存在");
    await checkContainer(c, user, item.container_id);
    const ids = await insertItems(c, productId, item, count, user.id);
    const labels = [];
    for (const id of ids) {
      const code = await ensureCode(c, "reagent_item", id, user.id);
      const row = { code, status: "bound" as const, target_kind: "reagent_item" as const, target_id: id, preset_name: "", bound_by: user.id };
      labels.push({ code, ...(await labelTextFor(row, c)) });
    }
    await audit(user.id, "reagent_item.create", "reagent", productId, { name: p.name, count, item_ids: ids }, req, c);
    return { ids, labels };
  });
  const printed = print ? await printQrLabels(user, body.printer_id, labels, 1, "reagent", req) : null;
  return ok({ ids, codes: labels.map((l) => l.code), ...(printed ?? {}) }, 201);
});
