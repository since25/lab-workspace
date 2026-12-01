import { audit } from "@/lib/audit";
import { requireUser } from "@/lib/auth";
import { withTransaction } from "@/lib/db";
import { HttpError, handle, ok, readJson } from "@/lib/http";
import { requireLabelPrinting } from "@/lib/label-print";
import { insertCode, publicBase } from "@/lib/qr";
import { printQrLabels } from "@/lib/qr-print";
import { labelTextFor, parseCellEntry } from "@/lib/qr-targets";

const MAX_TUBES = 50;

// 新建冻存标签（docs/lab-qr-codes.md 4.2）：建一条待补录的细胞批次 + 一张码，同一张码打印 N 份
// {cell_name, passage?, frozen_on?, copies, printer_id}
export const POST = handle(async (req: Request) => {
  const user = requireLabelPrinting(await requireUser());
  const body = await readJson(req);
  const copies = Number(body.copies);
  if (!Number.isInteger(copies) || copies < 1 || copies > MAX_TUBES) throw new HttpError(400, `份数必须是 1–${MAX_TUBES} 的整数`);
  const e = parseCellEntry({ cell_name: body.cell_name, passage: body.passage, frozen_on: body.frozen_on }, false);
  publicBase();
  const { code, cellId, text } = await withTransaction(async (c) => {
    const r = await c.query<{ id: number }>(
      `INSERT INTO cell_inventory(cell_name, passage, frozen_on, frozen_on_raw, depositor, tube_count, tube_count_raw, entry_status, created_by)
       VALUES ($1,$2,$3,$4,$5,$6,$7,'pending',$8) RETURNING id`,
      [e.cell_name, e.passage, e.frozen_on, e.frozen_on ?? "", user.display_name, copies, String(copies), user.id]
    );
    const cellId = r.rows[0].id;
    const code = await insertCode(c, { status: "bound", kind: "cell_batch", target_id: cellId, user_id: user.id });
    await audit(user.id, "cell.create", "cell", cellId, { cell_name: e.cell_name, tube_count: copies, pending: true, via: "qr" }, req, c);
    const text = await labelTextFor({ code, status: "bound", target_kind: "cell_batch", target_id: cellId, preset_name: "", bound_by: user.id }, c);
    return { code, cellId, text };
  });
  const labels = Array.from({ length: copies }, () => ({ code, ...text }));
  return ok({ code, cell_id: cellId, ...(await printQrLabels(user, body.printer_id, labels, 1, "cell", req)) });
});
