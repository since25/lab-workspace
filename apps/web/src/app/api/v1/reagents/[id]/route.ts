import { audit } from "@/lib/audit";
import { requireScanUser, requireUser } from "@/lib/auth";
import { withTransaction } from "@/lib/db";
import { HttpError, handle, ok, readJson } from "@/lib/http";
import { canManage, duplicateError, ensureNoDuplicateProduct, loadProduct, parseProduct, saveComponents } from "@/lib/reagents";

// 品种详情：组分、附件、全部实物（任何登录成员）
export const GET = handle(async (_req: Request, ctx: RouteContext<"/api/v1/reagents/[id]">) => {
  const user = await requireScanUser();
  const d = await loadProduct(Number((await ctx.params).id));
  if (!d) throw new HttpError(404, "品种不存在");
  return ok({ ...d, can_manage: canManage(user, d.product.created_by) });
});

// 修改品种（任何登录成员；改动写操作记录）
export const PATCH = handle(async (req: Request, ctx: RouteContext<"/api/v1/reagents/[id]">) => {
  const user = await requireUser();
  const id = Number((await ctx.params).id);
  const p = parseProduct(await readJson(req));
  await withTransaction(async (c) => {
    await ensureNoDuplicateProduct(c, p, id);
    try {
      const r = await c.query(
        `UPDATE reagent_products SET name=$2, kind=$3, brand=$4, catalog_no=$5, spec=$6, storage=$7, remarks=$8, updated_at=now() WHERE id=$1`,
        [id, p.name, p.kind, p.brand, p.catalog_no, p.spec, p.storage, p.remarks]
      );
      if (!r.rowCount) throw new HttpError(404, "品种不存在");
    } catch (e) {
      if (e instanceof HttpError) throw e;
      duplicateError(e);
    }
    if (p.components) await saveComponents(c, id, p.components);
    await audit(user.id, "reagent.update", "reagent", id, { name: p.name, catalog_no: p.catalog_no, components: p.components?.length }, req, c);
  });
  return ok({ ok: true });
});

// 删除品种：创建人或管理员；还有实物记录时不能删
export const DELETE = handle(async (req: Request, ctx: RouteContext<"/api/v1/reagents/[id]">) => {
  const user = await requireUser();
  const id = Number((await ctx.params).id);
  await withTransaction(async (c) => {
    const p = (await c.query("SELECT name, created_by FROM reagent_products WHERE id = $1 FOR UPDATE", [id])).rows[0];
    if (!p) throw new HttpError(404, "品种不存在");
    if (!canManage(user, p.created_by)) throw new HttpError(403, "只有创建人或管理员可以删除");
    if ((await c.query("SELECT 1 FROM reagent_items WHERE product_id = $1 LIMIT 1", [id])).rowCount) throw new HttpError(409, "这个品种下还有实物记录，不能删除");
    await c.query("DELETE FROM reagent_products WHERE id = $1", [id]);
    await audit(user.id, "reagent.delete", "reagent", id, { name: p.name }, req, c);
  });
  return ok({ ok: true });
});
