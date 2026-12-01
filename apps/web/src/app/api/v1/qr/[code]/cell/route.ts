import { audit } from "@/lib/audit";
import { requireScanUser } from "@/lib/auth";
import { withTransaction } from "@/lib/db";
import { HttpError, handle, ok, readJson } from "@/lib/http";
import { getCode, parseCellEntry } from "@/lib/qr-targets";

const FIELDS = ["cell_name", "passage", "source", "density", "viability", "freezing_medium", "tube_count", "depositor", "frozen_on",
  "rack_no", "layer_no", "remarks"] as const;

// 扫码补录 / 修改细胞批次（docs/lab-qr-codes.md 4.2）：必须填位置，保存后为「在库」；冻存人空着时记为本人
export const POST = handle(async (req: Request, ctx: RouteContext<"/api/v1/qr/[code]/cell">) => {
  const user = await requireScanUser();
  const e = parseCellEntry(await readJson(req), true);
  if (!e.depositor) e.depositor = user.display_name;
  return ok(await withTransaction(async (c) => {
    const row = await getCode((await ctx.params).code, c);
    if (row.status !== "bound" || row.target_kind !== "cell_batch") throw new HttpError(409, "这张码不是细胞冻存码");
    const old = (await c.query("SELECT *, to_char(frozen_on, 'YYYY-MM-DD') AS frozen_on FROM cell_inventory WHERE id = $1 FOR UPDATE", [row.target_id])).rows[0];
    if (!old) throw new HttpError(404, "细胞记录已不在系统里");
    const changes: Record<string, [unknown, unknown]> = {};
    for (const k of FIELDS) {
      const before = old[k] ?? null;
      const after = e[k] ?? null;
      if (String(before ?? "") !== String(after ?? "") && !(k === "viability" && before !== null && after !== null && Number(before) === Number(after))) {
        changes[k] = [before, after];
      }
    }
    const completing = old.entry_status === "pending";
    if (!Object.keys(changes).length && !completing) return { changed: false };
    await c.query(
      `UPDATE cell_inventory SET cell_name=$2, passage=$3, source=$4, density=$5, viability=$6, freezing_medium=$7, tube_count=$8,
         tube_count_raw=$9, depositor=$10, frozen_on=$11, frozen_on_raw=$12, rack_no=$13, layer_no=$14, remarks=$15,
         entry_status='complete', updated_at=now() WHERE id=$1`,
      [row.target_id, e.cell_name, e.passage, e.source, e.density, e.viability, e.freezing_medium, e.tube_count,
        e.tube_count == null ? "" : String(e.tube_count), e.depositor, e.frozen_on, e.frozen_on ?? "", e.rack_no, e.layer_no, e.remarks]
    );
    await audit(user.id, "cell.update", "cell", row.target_id!, { changes, ...(completing ? { completed: true } : {}), via: "qr" }, req, c);
    return { changed: true };
  }));
});
