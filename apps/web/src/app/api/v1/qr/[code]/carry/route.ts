import { requireScanUser } from "@/lib/auth";
import { withTransaction } from "@/lib/db";
import { HttpError, handle, ok } from "@/lib/http";
import { setPendingPlace, PLACE_MINUTES } from "@/lib/qr-place";
import { getCode, loadSample } from "@/lib/qr-targets";

// 「放到盒子里」：把这管样品 / 这瓶试剂记为待放入，接着扫盒子码即可放入（docs/lab-qr-codes.md 4.4）
// 冰箱样品只能放自己的；试剂是公用的，任何登录成员都能放
export const POST = handle(async (_req: Request, ctx: RouteContext<"/api/v1/qr/[code]/carry">) => {
  const user = await requireScanUser();
  await withTransaction(async (c) => {
    const row = await getCode((await ctx.params).code, c);
    if (row.status !== "bound" || (row.target_kind !== "freezer_sample" && row.target_kind !== "reagent_item")) throw new HttpError(409, "这张码不能放入盒子");
    if (row.target_kind === "freezer_sample") {
      const r = await loadSample(row.target_id!, c);
      if (!r || r.sample.owner_id !== user.id) throw new HttpError(403, "只能放自己的样品");
    } else if (!(await c.query("SELECT 1 FROM reagent_items WHERE id = $1 AND status <> 'used_up'", [row.target_id])).rowCount) {
      throw new HttpError(409, "这瓶试剂已用完");
    }
    await setPendingPlace(c, user.id, row.code);
  });
  return ok({ minutes: PLACE_MINUTES });
});
