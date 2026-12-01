import { audit } from "@/lib/audit";
import { requireScanUser } from "@/lib/auth";
import { withTransaction } from "@/lib/db";
import { HttpError, handle, ok, readJson } from "@/lib/http";
import { getCode } from "@/lib/qr-targets";

// 扫码取出细胞 N 支：扣支数，记取用人、时间、支数（docs/lab-qr-codes.md 4.2）
export const POST = handle(async (req: Request, ctx: RouteContext<"/api/v1/qr/[code]/take">) => {
  const user = await requireScanUser();
  const count = Number((await readJson(req)).count ?? 1);
  if (!Number.isInteger(count) || count < 1 || count > 100) throw new HttpError(400, "取出支数必须是 1–100 的整数");
  return ok(await withTransaction(async (c) => {
    const row = await getCode((await ctx.params).code, c);
    if (row.status !== "bound" || row.target_kind !== "cell_batch") throw new HttpError(409, "这张码不是细胞冻存码");
    const cell = (await c.query("SELECT tube_count, entry_status FROM cell_inventory WHERE id = $1 FOR UPDATE", [row.target_id])).rows[0];
    if (!cell) throw new HttpError(404, "细胞记录已不在系统里");
    if (cell.entry_status === "pending") throw new HttpError(409, "还没补录，请先补录支数和位置");
    if (cell.tube_count === null) throw new HttpError(409, "这批没有记录支数，请先补上支数");
    if (count > cell.tube_count) throw new HttpError(409, `只剩 ${cell.tube_count} 支`);
    const after = cell.tube_count - count;
    await c.query("UPDATE cell_inventory SET tube_count = $2, tube_count_raw = $3, updated_at = now() WHERE id = $1", [row.target_id, after, String(after)]);
    await audit(user.id, "cell.take", "cell", row.target_id!, { count, before: cell.tube_count, after, via: "qr" }, req, c);
    return { tube_count: after };
  }));
});
