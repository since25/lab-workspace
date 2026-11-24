import { requireUser } from "@/lib/auth";
import { withTransaction } from "@/lib/db";
import { HttpError, handle, ok, readJson } from "@/lib/http";
import { insertSheetRows, type QueryFn } from "@/lib/sheets";

function parseId(raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, "无效的表格编号");
  return n;
}

export const POST = handle(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const user = await requireUser();
  const id = parseId((await ctx.params).id);
  const body = await readJson<{ data?: unknown; rows?: unknown[] }>(req);
  const batch = Array.isArray(body.rows) ? body.rows : [body.data ?? {}];
  if (batch.length === 0) throw new HttpError(400, "缺少行数据");
  if (batch.length > 500) throw new HttpError(400, "单次最多新增 500 行");
  const inserted = await withTransaction(async (client) => {
    const q: QueryFn = async <T,>(sql: string, params: unknown[] = []) => (await client.query(sql, params)).rows as T[];
    return insertSheetRows(id, user, batch, q);
  });
  return ok({ row: inserted[0], rows: inserted }, 201);
});
