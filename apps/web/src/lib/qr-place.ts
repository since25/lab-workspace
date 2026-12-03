import type { PoolClient } from "pg";
import { audit } from "./audit";
import type { SessionUser } from "./auth";
import { query } from "./db";
import { formatLocation, type ContainerPos } from "./freezer";
import { resolveTargetContainer } from "./freezer-server";
import { HttpError } from "./http";

// 扫盒子码一键放入（docs/lab-qr-codes.md 4.4）：按账号记住刚激活的物品，10 分钟内扫任意盒子码可放入。
// 用于冰箱样品（一管）与试剂实物（一盒 / 一瓶）；按账号记，所以从相机或微信哪个入口扫都行。
export const PLACE_MINUTES = 10;
type Db = Pick<PoolClient, "query">;

export async function setPendingPlace(c: Db, userId: number, code: string) {
  await c.query(
    `INSERT INTO qr_pending_place(user_id, code, expires_at) VALUES ($1, $2, now() + interval '${PLACE_MINUTES} minutes')
     ON CONFLICT (user_id) DO UPDATE SET code = EXCLUDED.code, expires_at = EXCLUDED.expires_at`,
    [userId, code]
  );
}

export async function clearPendingPlace(userId: number) {
  await query("DELETE FROM qr_pending_place WHERE user_id = $1", [userId]);
}

type Pending = {
  code: string;
  kind: "freezer_sample" | "reagent_item";
  target_id: number;
  component_id: number | null;
  name: string;
  container_id: number | null;
  status: string;
};

// 当前待放入的物品（过期、码已作废、物品不再归本人时视为没有）。
// 冰箱样品只能放自己的；试剂实物（及组分管）是公用的，激活它的人都能放
export async function getPendingPlace(c: Db | null, userId: number, lock = false): Promise<Pending | null> {
  const sql = `SELECT p.code, q.target_kind AS kind, q.target_id, q.component_id,
            CASE
              WHEN q.target_kind = 'reagent_item' AND q.component_id IS NOT NULL AND rc.id IS NOT NULL
                THEN rp.name || ' · ' || coalesce(nullif(rc.code, ''), rc.name)
              ELSE coalesce(s.name, rp.name)
            END AS name,
            CASE
              WHEN q.target_kind = 'reagent_item' AND q.component_id IS NOT NULL
                THEN ric.container_id
              ELSE coalesce(s.container_id, ri.container_id)
            END AS container_id,
            coalesce(s.status, ri.status) AS status
       FROM qr_pending_place p
       JOIN qr_codes q ON q.code = p.code AND q.status = 'bound'
       LEFT JOIN freezer_samples s ON q.target_kind = 'freezer_sample' AND s.id = q.target_id AND s.owner_id = p.user_id
       LEFT JOIN reagent_items ri ON q.target_kind = 'reagent_item' AND ri.id = q.target_id
       LEFT JOIN reagent_products rp ON rp.id = ri.product_id
       LEFT JOIN reagent_components rc ON q.target_kind = 'reagent_item' AND rc.id = q.component_id
       LEFT JOIN reagent_item_components ric ON q.target_kind = 'reagent_item' AND ric.item_id = ri.id AND ric.component_id = q.component_id
      WHERE p.user_id = $1 AND p.expires_at > now() AND (s.id IS NOT NULL OR ri.id IS NOT NULL)`;
  const rows = c ? (await c.query<Pending>(sql, [userId])).rows : await query<Pending>(sql, [userId]);
  const row = rows[0] ?? null;
  if (row && lock && c) {
    await c.query(row.kind === "freezer_sample" ? "SELECT 1 FROM freezer_samples WHERE id = $1 FOR UPDATE" : "SELECT 1 FROM reagent_items WHERE id = $1 FOR UPDATE", [row.target_id]);
  }
  return row;
}

// 已经在这个盒子里的不提示（试剂用完了也不提示）
export const needsPlacing = (p: Pending, containerId: number) =>
  p.status !== "used_up" && !(p.container_id === containerId && (p.kind === "reagent_item" || p.status === "stored"));

// 放入：把待放入的物品放到这个盒子（自己的或公共盒），写操作记录，清掉待放入
export async function placeInto(c: PoolClient, user: SessionUser, containerId: number, req: Request) {
  const p = await getPendingPlace(c, user.id, true);
  if (!p) throw new HttpError(409, "没有待放入的物品，或已超过 10 分钟");
  const { container, warning } = await resolveTargetContainer(c, user, { container_id: containerId }, req);
  const to = formatLocation(container as unknown as ContainerPos);
  if (p.kind === "reagent_item" && p.component_id) {
    await c.query(
      `INSERT INTO reagent_item_components(item_id, component_id, container_id, updated_at)
       VALUES ($1, $2, $3, now())
       ON CONFLICT (item_id, component_id) DO UPDATE SET container_id = EXCLUDED.container_id, updated_at = now()`,
      [p.target_id, p.component_id, container.id]
    );
    await audit(user.id, "reagent_item.move", "reagent_item", p.target_id, { name: p.name, component_id: p.component_id, to, via: "qr", input: "place" }, req, c);
  } else if (p.kind === "reagent_item") {
    await c.query("UPDATE reagent_items SET container_id = $2, updated_at = now() WHERE id = $1", [p.target_id, container.id]);
    await audit(user.id, "reagent_item.move", "reagent_item", p.target_id, { name: p.name, to, via: "qr", input: "place" }, req, c);
  } else {
    let from = p.status === "removed" ? "（已取出）" : "";
    if (p.container_id && p.status === "stored") {
      const ct = (await c.query("SELECT ct.*, f.name AS freezer_name, f.temperature FROM freezer_containers ct JOIN freezers f ON f.id = ct.freezer_id WHERE ct.id = $1", [p.container_id])).rows[0];
      if (ct) from = formatLocation(ct as ContainerPos);
    }
    await c.query(
      "UPDATE freezer_samples SET container_id = $2, status = 'stored', removed_at = NULL, updated_at = now() WHERE id = $1",
      [p.target_id, container.id]
    );
    await audit(user.id, "freezer_sample.move", "freezer_sample", p.target_id, { name: p.name, from, to, via: "qr", input: "place" }, req, c);
  }
  await c.query("DELETE FROM qr_pending_place WHERE user_id = $1", [user.id]);
  return { kind: p.kind, target_id: p.target_id, name: p.name, container_name: container.name, warning };
}
