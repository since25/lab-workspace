import { cookies } from "next/headers";
import { DEVICE_COOKIE, currentDeviceId, destroySession } from "@/lib/auth";
import { query } from "@/lib/db";
import { handle, ok } from "@/lib/http";

// 退出登录：结束会话；这台设备记住过手机的，一并注销它的设备凭证
export const POST = handle(async () => {
  await destroySession();
  const deviceId = await currentDeviceId();
  if (deviceId) await query("UPDATE device_tokens SET revoked_at = now() WHERE id = $1 AND revoked_at IS NULL", [deviceId]);
  (await cookies()).delete(DEVICE_COOKIE);
  return ok({ ok: true });
});
