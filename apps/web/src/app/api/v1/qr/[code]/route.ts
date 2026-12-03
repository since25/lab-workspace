import { requireScanUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { HttpError, handle, ok } from "@/lib/http";
import { getOcrStatus } from "@/lib/ocr-health";
import { CELL_VIEW_SQL, canSeeSample, canVoid, cellTakes, getCode, loadBox, loadSample, locationText } from "@/lib/qr-targets";
import { ITEM_SQL, itemPlace } from "@/lib/reagents";

// 扫码后的页面数据：按码状态与对象类型返回（docs/lab-qr-codes.md 3.1、3.2）
export const GET = handle(async (_req: Request, ctx: RouteContext<"/api/v1/qr/[code]">) => {
  const user = await requireScanUser();
  const row = await getCode((await ctx.params).code);
  const base = { code: row.code, status: row.status, kind: row.target_kind, preset_name: row.preset_name, can_print: user.label_print_enabled };
  if (row.status === "blank") return ok(base);
  if (row.status === "void") return ok({ ...base, can_print: false });
  const extra = { can_void: canVoid(user, row) };

  if (row.target_kind === "freezer_box") {
    const box = await loadBox(row.target_id!);
    if (!box) throw new HttpError(404, "这个盒子已不在系统里");
    return ok({ ...base, ...extra, box_id: box.id });
  }

  if (row.target_kind === "freezer_sample") {
    const r = await loadSample(row.target_id!);
    if (!r) throw new HttpError(404, "样品已不在系统里");
    const { sample: s, container: ct } = r;
    if (!canSeeSample(user, s, ct)) {
      // 别人的样品：只告诉是谁的，便于物归原主
      return ok({ ...base, ...extra, can_print: false, limited: true, sample: { owner_name: s.owner_name } });
    }
    const mine = s.owner_id === user.id;
    return ok({
      ...base, ...extra, can_print: base.can_print,
      ocr_status: await getOcrStatus(),
      sample: {
        id: s.id, name: s.name, project_no: s.project_no, sample_type: s.sample_type, remarks: s.remarks, stored_on: s.stored_on,
        status: s.status, owner_name: s.owner_name, location: s.status === "stored" ? locationText(ct) : "", box_name: ct?.name ?? "",
      },
      mine,
    });
  }

  if (row.target_kind === "reagent_item") {
    // 试剂：任何登录成员可看可登记（docs/lab-qr-codes.md 第 8 节）；组分管码另带 component_id，页面定位到该组分并优先显示该组分位置
    const [item] = await query<Record<string, unknown> & { id: number; product_id: number }>(ITEM_SQL + " WHERE i.id = $1", [row.target_id]);
    if (!item) throw new HttpError(404, "试剂已不在系统里");
    const [[product], components, attachments, compPlaces, ocr_status] = await Promise.all([
      query("SELECT id, name, kind, brand, catalog_no, spec, storage, remarks FROM reagent_products WHERE id = $1", [item.product_id]),
      query<{ id: number; code: string; name: string; storage: string }>(
        "SELECT id, code, name, storage FROM reagent_components WHERE product_id = $1 ORDER BY sort, id",
        [item.product_id]
      ),
      query("SELECT id, filename, mime, size FROM reagent_attachments WHERE product_id = $1 AND deleted_at IS NULL ORDER BY created_at", [item.product_id]),
      query<{ component_id: number; location: string; box_name: string | null; freezer_name: string | null }>(
        `SELECT ric.component_id, ric.location, ct.name AS box_name, f.name AS freezer_name
           FROM reagent_item_components ric
           LEFT JOIN freezer_containers ct ON ct.id = ric.container_id
           LEFT JOIN freezers f ON f.id = ct.freezer_id
          WHERE ric.item_id = $1`,
        [item.id]
      ),
      getOcrStatus(),
    ]);
    const compPlaceMap = new Map(compPlaces.map((cp) => [cp.component_id, itemPlace(cp)]));
    const enrichedComponents = components.map((c) => ({ ...c, place: compPlaceMap.get(c.id) ?? "" }));
    const activePlace = (row.component_id ? compPlaceMap.get(row.component_id) : "") || itemPlace(item);
    return ok({
      ...base, ...extra, ocr_status,
      item: { ...item, place: activePlace },
      product,
      components: enrichedComponents,
      attachments,
      component_id: row.component_id ?? null,
    });
  }

  const [cell] = await query(CELL_VIEW_SQL, [row.target_id]);
  if (!cell) throw new HttpError(404, "细胞记录已不在系统里");
  return ok({ ...base, ...extra, cell, takes: await cellTakes(row.target_id!) });
});
