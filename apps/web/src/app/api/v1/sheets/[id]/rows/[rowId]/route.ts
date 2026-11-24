import { audit } from "@/lib/audit";
import { requireUser } from "@/lib/auth";
import { HttpError, fail, handle, ok, readJson } from "@/lib/http";
import { deleteSheetRow, updateSheetRow } from "@/lib/sheets";

function parsePosInt(raw: string, label: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, `无效的${label}`);
  return n;
}

export const PATCH = handle(async (req: Request, ctx: { params: Promise<{ id: string; rowId: string }> }) => {
  const user = await requireUser();
  const { id, rowId } = await ctx.params;
  const tableId = parsePosInt(id, "表格编号");
  const rId = parsePosInt(rowId, "行号");
  const body = await readJson<{ data?: unknown; version?: unknown; force?: boolean }>(req);
  const res = await updateSheetRow(tableId, rId, user, {
    data: body.data,
    version: body.version,
    force: body.force,
  });
  if (res.conflict) {
    return fail(409, "该行已被其他成员更新，请刷新后重试或选择强制覆盖", {
      conflict: true,
      latest: res.latest,
    });
  }
  return ok({ row: res.row });
});

export const DELETE = handle(async (req: Request, ctx: { params: Promise<{ id: string; rowId: string }> }) => {
  const user = await requireUser();
  const { id, rowId } = await ctx.params;
  const tableId = parsePosInt(id, "表格编号");
  const rId = parsePosInt(rowId, "行号");
  await deleteSheetRow(tableId, rId, user);
  await audit(user.id, "sheet.row.delete", "sheet", tableId, { row_id: rId }, req);
  return ok({ deleted: true });
});
