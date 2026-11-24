import { audit } from "@/lib/audit";
import { requireUser } from "@/lib/auth";
import { withTransaction } from "@/lib/db";
import { HttpError, handle, ok } from "@/lib/http";
import { readWorkbook } from "@/lib/imports/sheet";
import { getSheetMeta, insertSheetRows, mapMatrixToExistingColumns, type QueryFn } from "@/lib/sheets";
import { readImportFile } from "@/lib/upload";

function parseId(raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, "无效的表格编号");
  return n;
}

// 从 .xlsx / .csv 追加数据到已有表格（按表头列名匹配）
export const POST = handle(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const user = await requireUser();
  const id = parseId((await ctx.params).id);
  const meta = await getSheetMeta(id, user);
  if (!meta.can_edit) throw new HttpError(403, "该表格为只读，无编辑权限");

  const { name, buf } = await readImportFile(req);
  let sheets;
  try {
    sheets = await readWorkbook(buf, name);
  } catch (e) {
    throw new HttpError(400, e instanceof Error ? e.message : "无法读取该文件");
  }
  const first = sheets.find((s) => s.rows.length > 0);
  if (!first) throw new HttpError(400, "导入文件中没有有效数据");

  const { rows, matchedCount, skippedRows, updatedColumns } = mapMatrixToExistingColumns(first.rows, meta.columns);
  const inserted = await withTransaction(async (client) => {
    const q: QueryFn = async <T,>(sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows as T[];
    if (updatedColumns) {
      await q("UPDATE custom_tables SET columns_json = $2::jsonb, updated_at = now() WHERE id = $1", [
        id,
        JSON.stringify(updatedColumns),
      ]);
    }
    return insertSheetRows(id, user, rows, q, { allowNewSelectOption: true });
  });

  await audit(
    user.id,
    "sheet.import_append",
    "sheet",
    id,
    { matched_cols: matchedCount, imported: inserted.length, skipped: skippedRows },
    req
  );
  return ok({
    imported: inserted.length,
    skipped: skippedRows,
    matched_cols: matchedCount,
    rows: inserted,
    columns: updatedColumns ?? meta.columns,
  });
});
