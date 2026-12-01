import { audit } from "@/lib/audit";
import { requireScanUser, requireUser } from "@/lib/auth";
import { query, withTransaction } from "@/lib/db";
import { handle, ok, readJson, str } from "@/lib/http";
import { insertProduct, parseProduct } from "@/lib/reagents";

// 试剂品种列表 / 搜索：名称、品牌、货号、规格，以及组分编号或名称（搜 TR053B 也能找到 TR053）
export const GET = handle(async (req: Request) => {
  await requireScanUser();
  const q = str(new URL(req.url).searchParams.get("q"));
  const like = `%${q}%`;
  const products = await query(
    `SELECT p.id, p.name, p.kind, p.brand, p.catalog_no, p.spec, p.storage,
            (SELECT count(*)::int FROM reagent_items i WHERE i.product_id = p.id AND i.status <> 'used_up') AS in_stock,
            (SELECT count(*)::int FROM reagent_attachments a WHERE a.product_id = p.id AND a.deleted_at IS NULL) AS attachments,
            (SELECT string_agg(c.code, ' / ' ORDER BY c.sort) FROM reagent_components c WHERE c.product_id = p.id AND c.code <> '') AS component_codes
       FROM reagent_products p
      WHERE $1 = '' OR p.name ILIKE $2 OR p.brand ILIKE $2 OR p.catalog_no ILIKE $2 OR p.spec ILIKE $2
         OR EXISTS (SELECT 1 FROM reagent_components c WHERE c.product_id = p.id AND (c.code ILIKE $2 OR c.name ILIKE $2))
      ORDER BY p.name, p.id LIMIT 200`,
    [q, like]
  );
  return ok({ products });
});

// 新建品种（含组分）
export const POST = handle(async (req: Request) => {
  const user = await requireUser();
  const p = parseProduct(await readJson(req));
  const id = await withTransaction(async (c) => {
    const id = await insertProduct(c, p, user.id);
    await audit(user.id, "reagent.create", "reagent", id, { name: p.name, catalog_no: p.catalog_no }, req, c);
    return id;
  });
  return ok({ id }, 201);
});
