import { requireScanUser } from "@/lib/auth";
import { withTransaction } from "@/lib/db";
import { HttpError, handle, ok, readJson } from "@/lib/http";
import { clearPendingPlace, placeInto } from "@/lib/qr-place";

// 盒子页点【放入】：{container_id}
export const POST = handle(async (req: Request) => {
  const user = await requireScanUser();
  const containerId = Number((await readJson(req)).container_id);
  if (!Number.isInteger(containerId) || containerId < 1) throw new HttpError(400, "请选择盒子");
  return ok(await withTransaction((c) => placeInto(c, user, containerId, req)));
});

// 忽略待放入
export const DELETE = handle(async () => {
  const user = await requireScanUser();
  await clearPendingPlace(user.id);
  return ok({ ok: true });
});
