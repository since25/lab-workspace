import { audit } from "@/lib/audit";
import { requireScanUser, requireUser } from "@/lib/auth";
import { withTransaction } from "@/lib/db";
import { HttpError, handle, ok, readJson, str } from "@/lib/http";
import { voidQrCodesForTarget } from "@/lib/qr";
import { ITEM_STATUS, canManage, parseItem } from "@/lib/reagents";

// 修改实物（扫码页与网页都用）：{status?: unopened|in_use|used_up, expires_on?, opened_on?, location?}
// 标记「在用」且没填开封日期时记为今天
export const PATCH = handle(async (req: Request, ctx: RouteContext<"/api/v1/reagents/items/[id]">) => {
  const user = await requireScanUser();
  const id = Number((await ctx.params).id);
  const body = await readJson(req);
  const status = str(body.status);
  if (status && !(status in ITEM_STATUS)) throw new HttpError(400, "状态只能是未开封、在用或用完");
  const has = (k: string) => Object.prototype.hasOwnProperty.call(body, k);
  const f = parseItem(body);
  return ok(await withTransaction(async (c) => {
    const old = (await c.query("SELECT i.*, p.name FROM reagent_items i JOIN reagent_products p ON p.id = i.product_id WHERE i.id = $1 FOR UPDATE OF i", [id])).rows[0];
    if (!old) throw new HttpError(404, "试剂已不在系统里");
    const next = {
      status: status || old.status,
      expires_on: has("expires_on") ? f.expires_on : old.expires_on,
      opened_on: has("opened_on") ? f.opened_on : old.opened_on,
      location: has("location") ? f.location : old.location,
      aliquot_note: has("aliquot_note") ? f.aliquot_note : old.aliquot_note,
    };
    if (next.status === "in_use" && !next.opened_on) next.opened_on = new Date().toLocaleDateString("sv-SE");
    await c.query(
      "UPDATE reagent_items SET status=$2, expires_on=$3, opened_on=$4, location=$5, aliquot_note=$6, updated_at=now() WHERE id=$1",
      [id, next.status, next.expires_on, next.opened_on, next.location, next.aliquot_note]
    );
    await audit(user.id, "reagent_item.update", "reagent_item", id,
      { name: old.name, status: [old.status, next.status], ...(body.via === "qr" ? { via: "qr" } : {}) }, req, c);
    return { status: next.status, opened_on: next.opened_on };
  }));
});

// 删除录错的实物：入库人或管理员（正常用完请标记「用完」，记录保留）
export const DELETE = handle(async (req: Request, ctx: RouteContext<"/api/v1/reagents/items/[id]">) => {
  const user = await requireUser();
  const id = Number((await ctx.params).id);
  await withTransaction(async (c) => {
    const old = (await c.query("SELECT i.operator_id, i.product_id, p.name FROM reagent_items i JOIN reagent_products p ON p.id = i.product_id WHERE i.id = $1 FOR UPDATE OF i", [id])).rows[0];
    if (!old) throw new HttpError(404, "试剂已不在系统里");
    if (!canManage(user, old.operator_id)) throw new HttpError(403, "只有入库人或管理员可以删除");
    await c.query("DELETE FROM reagent_items WHERE id = $1", [id]);
    await voidQrCodesForTarget(c, "reagent_item", id, user.id);
    await audit(user.id, "reagent_item.delete", "reagent_item", id, { name: old.name, product_id: old.product_id }, req, c);
  });
  return ok({ ok: true });
});
