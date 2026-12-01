import type { PoolClient } from "pg";
import { audit } from "./audit";
import type { SessionUser } from "./auth";
import { query } from "./db";
import { formatLocation, type ContainerPos } from "./freezer";
import { resolveTargetContainer } from "./freezer-server";
import { HttpError } from "./http";

// 扫盒子码一键放入（docs/lab-qr-codes.md 4.4）：按账号记住刚激活的物品，10 分钟内扫任意盒子码可放入。
// 第一期只用于冰箱样品（一管）；按账号记，所以从相机或微信哪个入口扫都行。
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

type Pending = { code: string; sample_id: number; name: string; container_id: number | null; status: string };

// 当前待放入的样品（过期、码已作废、样品不再属于本人时视为没有）
export async function getPendingPlace(c: Db | null, userId: number, lock = false): Promise<Pending | null> {
  const sql = `SELECT p.code, s.id AS sample_id, s.name, s.container_id, s.status
       FROM qr_pending_place p
       JOIN qr_codes q ON q.code = p.code AND q.status = 'bound' AND q.target_kind = 'freezer_sample'
       JOIN freezer_samples s ON s.id = q.target_id AND s.owner_id = p.user_id
      WHERE p.user_id = $1 AND p.expires_at > now()${lock ? " FOR UPDATE OF s" : ""}`;
  const rows = c ? (await c.query<Pending>(sql, [userId])).rows : await query<Pending>(sql, [userId]);
  return rows[0] ?? null;
}

// 放入：把待放入的样品转移到这个盒子（自己的或公共盒），写转移记录，清掉待放入
export async function placeInto(c: PoolClient, user: SessionUser, containerId: number, req: Request) {
  const p = await getPendingPlace(c, user.id, true);
  if (!p) throw new HttpError(409, "没有待放入的物品，或已超过 10 分钟");
  const { container, warning } = await resolveTargetContainer(c, user, { container_id: containerId }, req);
  let from = p.status === "removed" ? "（已取出）" : "";
  if (p.container_id && p.status === "stored") {
    const ct = (await c.query("SELECT ct.*, f.name AS freezer_name, f.temperature FROM freezer_containers ct JOIN freezers f ON f.id = ct.freezer_id WHERE ct.id = $1", [p.container_id])).rows[0];
    if (ct) from = formatLocation(ct as ContainerPos);
  }
  await c.query(
    "UPDATE freezer_samples SET container_id = $2, status = 'stored', removed_at = NULL, updated_at = now() WHERE id = $1",
    [p.sample_id, container.id]
  );
  await c.query("DELETE FROM qr_pending_place WHERE user_id = $1", [user.id]);
  await audit(user.id, "freezer_sample.move", "freezer_sample", p.sample_id,
    { name: p.name, from, to: formatLocation(container as unknown as ContainerPos), via: "qr", input: "place" }, req, c);
  return { sample_id: p.sample_id, name: p.name, container_name: container.name, warning };
}
