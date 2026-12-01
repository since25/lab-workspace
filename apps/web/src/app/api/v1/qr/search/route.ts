import { requireScanUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { HttpError, handle, ok, str } from "@/lib/http";

// 空白码「关联已有记录」时的搜索：kind=freezer_sample 只搜自己的在库样品；kind=cell_batch 搜细胞批次
export const GET = handle(async (req: Request) => {
  const user = await requireScanUser();
  const sp = new URL(req.url).searchParams;
  const like = `%${str(sp.get("q"))}%`;
  if (sp.get("kind") === "freezer_sample") {
    const items = await query(
      `SELECT s.id, s.name AS title, concat_ws(' · ', nullif(s.project_no, ''), ct.name, to_char(s.stored_on, 'YYYY-MM-DD')) AS sub
         FROM freezer_samples s LEFT JOIN freezer_containers ct ON ct.id = s.container_id
        WHERE s.owner_id = $1 AND s.status = 'stored' AND (s.name ILIKE $2 OR s.project_no ILIKE $2 OR ct.name ILIKE $2)
        ORDER BY s.stored_on DESC, s.id DESC LIMIT 20`,
      [user.id, like]
    );
    return ok({ items });
  }
  if (sp.get("kind") === "cell_batch") {
    const items = await query(
      `SELECT c.id, c.cell_name AS title,
              concat_ws(' · ', nullif(c.passage, ''), to_char(c.frozen_on, 'YYYY-MM-DD'), nullif(c.depositor, ''),
                        CASE WHEN c.entry_status = 'pending' THEN '待补录' END) AS sub
         FROM cell_inventory c
        WHERE (c.tube_count > 0 OR c.tube_count IS NULL) AND (c.cell_name ILIKE $1 OR c.depositor ILIKE $1 OR c.passage ILIKE $1)
        ORDER BY c.created_at DESC, c.id DESC LIMIT 20`,
      [like]
    );
    return ok({ items });
  }
  throw new HttpError(400, "不支持的类型");
});
