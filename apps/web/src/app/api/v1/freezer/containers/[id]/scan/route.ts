import { requireScanUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { formatLocation, type ContainerPos } from "@/lib/freezer";
import { boxAccess, canSeeSamples, canStoreInto } from "@/lib/freezer-box";
import { CONTAINER_SQL } from "@/lib/freezer-server";
import { HttpError, handle, ok } from "@/lib/http";
import { getOcrStatus } from "@/lib/ocr-health";
import { getPendingPlace, needsPlacing } from "@/lib/qr-place";

// 扫盒子二维码打开的页面数据：按访问级别返回可见内容与可做操作
export const GET = handle(async (_req: Request, ctx: RouteContext<"/api/v1/freezer/containers/[id]/scan">) => {
  const user = await requireScanUser();
  const id = Number((await ctx.params).id);
  if (!Number.isInteger(id) || id < 1) throw new HttpError(404, "这个盒子已不在系统里");
  const [ct] = await query<ContainerPos & { id: number; owner_id: number; is_shared: boolean; owner_name: string }>(
    `${CONTAINER_SQL} WHERE ct.id = $1`,
    [id]
  );
  if (!ct) throw new HttpError(404, "这个盒子已不在系统里");
  const access = boxAccess(user, ct);
  const samples = canSeeSamples(access)
    ? (
        await query<{ owner_id: number }>(
          `SELECT s.id, s.name, s.project_no, s.sample_type, s.remarks, to_char(s.stored_on, 'YYYY-MM-DD') AS stored_on,
                  s.owner_id, u.display_name AS owner_name
             FROM freezer_samples s JOIN users u ON u.id = s.owner_id
            WHERE s.container_id = $1 AND s.status = 'stored'
            ORDER BY s.name, s.id`,
          [id]
        )
      ).map(({ owner_id, ...s }) => ({ ...s, mine: owner_id === user.id }))
    : null;
  const reagents = canSeeSamples(access)
    ? await query<{
        id: number; product_id: number; component_id: number | null; name: string; brand: string; catalog_no: string; spec: string;
        status: string; expires_on: string | null; opened_on: string | null; operator_name: string | null;
      }>(
        `SELECT id, product_id, component_id, name, brand, catalog_no, spec, status, expires_on, opened_on, operator_name
           FROM (
             SELECT i.id, i.product_id, NULL::int AS component_id, p.name, p.brand, p.catalog_no, p.spec, i.status,
                    i.expires_on::text AS expires_on, i.opened_on::text AS opened_on, u.display_name AS operator_name
               FROM reagent_items i
               JOIN reagent_products p ON p.id = i.product_id
               LEFT JOIN users u ON u.id = i.operator_id
              WHERE i.container_id = $1 AND i.status IN ('unopened', 'in_use')
             UNION ALL
             SELECT i.id, i.product_id, ric.component_id,
                    p.name || ' · ' || coalesce(nullif(rc.code, ''), rc.name) AS name,
                    p.brand, p.catalog_no, p.spec, i.status,
                    i.expires_on::text AS expires_on, i.opened_on::text AS opened_on, u.display_name AS operator_name
               FROM reagent_item_components ric
               JOIN reagent_items i ON i.id = ric.item_id
               JOIN reagent_products p ON p.id = i.product_id
               JOIN reagent_components rc ON rc.id = ric.component_id
               LEFT JOIN users u ON u.id = i.operator_id
              WHERE ric.container_id = $1 AND i.status IN ('unopened', 'in_use')
           ) x
          ORDER BY x.name, x.id, x.component_id NULLS FIRST`,
        [id]
      )
    : null;
  // 刚激活的物品：扫到能存入的盒子时提示「放进这个盒子？」（docs/lab-qr-codes.md 4.4）
  const pending = canStoreInto(access) ? await getPendingPlace(null, user.id) : null;
  const pendingPlace = pending && needsPlacing(pending, id) ? { name: pending.name } : null;
  const ocrStatus = await getOcrStatus();
  return ok({
    pending_place: pendingPlace,
    container: {
      id: ct.id, name: ct.name, kind: ct.kind, is_shared: ct.is_shared, owner_name: ct.owner_name,
      location: formatLocation(ct),
    },
    access,
    can_store: canStoreInto(access),
    can_print: access === "owner" && user.label_print_enabled,
    // 本机识别服务是否启用（未启用时不显示「拍照识别」），ocr_status 携带探活结果用于前端降级提示
    ocr: ocrStatus.enabled,
    ocr_status: ocrStatus,
    samples,
    reagents,
  });
});
