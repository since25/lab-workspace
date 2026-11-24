import { audit } from "@/lib/audit";
import { requireUser } from "@/lib/auth";
import { HttpError, handle, ok, readJson } from "@/lib/http";
import { deleteSheet, getSheetMeta, getSheetRows, updateSheet } from "@/lib/sheets";

function parseId(raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, "无效的表格编号");
  return n;
}

export const GET = handle(async (_req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const user = await requireUser();
  const id = parseId((await ctx.params).id);
  const sheet = await getSheetMeta(id, user);
  const rows = await getSheetRows(id);
  return ok({ sheet, rows });
});

export const PATCH = handle(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const user = await requireUser();
  const id = parseId((await ctx.params).id);
  const body = await readJson<{ name?: unknown; description?: unknown; visibility?: unknown; columns?: unknown }>(req);
  const sheet = await updateSheet(id, user, body);
  await audit(user.id, "sheet.update", "sheet", id, { name: sheet.name, visibility: sheet.visibility, col_count: sheet.columns.length }, req);
  return ok({ sheet });
});

export const DELETE = handle(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const user = await requireUser();
  const id = parseId((await ctx.params).id);
  await deleteSheet(id, user);
  await audit(user.id, "sheet.delete", "sheet", id, {}, req);
  return ok({ deleted: true });
});
