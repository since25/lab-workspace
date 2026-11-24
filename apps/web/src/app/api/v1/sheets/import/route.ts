import { audit } from "@/lib/audit";
import { requireUser } from "@/lib/auth";
import { withTransaction } from "@/lib/db";
import { HttpError, handle, ok } from "@/lib/http";
import { readWorkbook } from "@/lib/imports/sheet";
import { buildSheetFromMatrix, createSheet, insertSheetRows, parseVisibility, type QueryFn } from "@/lib/sheets";

const MAX_IMPORT_MB = 20;

// 从 .xlsx / .csv 一键导入新建在线表格
export const POST = handle(async (req: Request) => {
  const user = await requireUser();
  let form: FormData;
  try {
    form = await req.formData();
  } catch {
    throw new HttpError(400, "请选择要导入的文件");
  }
  const file = form.get("file");
  if (!(file instanceof File)) throw new HttpError(400, "请选择要导入的文件");
  if (!/\.(xlsx|csv)$/i.test(file.name)) throw new HttpError(400, "只支持 .xlsx 或 .csv 文件");
  if (file.size > MAX_IMPORT_MB * 1024 * 1024) throw new HttpError(413, `文件不能超过 ${MAX_IMPORT_MB} MB`);

  const visibility = parseVisibility(form.get("visibility"), "private");
  const customName = String(form.get("name") ?? "").trim();
  const buf = await file.arrayBuffer();

  let sheets;
  try {
    sheets = await readWorkbook(buf, file.name);
  } catch (e) {
    throw new HttpError(400, e instanceof Error ? e.message : "无法读取该文件");
  }
  const first = sheets.find((s) => s.rows.length > 0);
  if (!first) throw new HttpError(400, "导入文件中没有有效数据");

  const tableName = customName || file.name.replace(/\.(xlsx|csv)$/i, "").trim().slice(0, 80) || "未命名表格";
  const { columns, rows } = buildSheetFromMatrix(first.rows);

  const created = await withTransaction(async (client) => {
    const q: QueryFn = async <T,>(sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows as T[];
    const meta = await createSheet(user, { name: tableName, visibility, columns }, q);
    if (rows.length > 0) {
      await insertSheetRows(meta.id, user, rows, q);
    }
    return { ...meta, row_count: rows.length };
  });

  await audit(
    user.id,
    "sheet.import_create",
    "sheet",
    created.id,
    { name: created.name, col_count: created.columns.length, row_count: rows.length },
    req
  );
  return ok({ item: created, imported: rows.length }, 201);
});
