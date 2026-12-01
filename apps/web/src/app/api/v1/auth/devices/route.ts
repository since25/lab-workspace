import { currentDeviceId, requireUser } from "@/lib/auth";
import { query } from "@/lib/db";
import { handle, ok } from "@/lib/http";

// 我的设备：列出自己还有效的手机设备凭证（账号页用，需要正常登录）
export const GET = handle(async () => {
  const user = await requireUser();
  const current = await currentDeviceId();
  const devices = await query<{ id: number }>(
    `SELECT id, device_desc, created_at, last_used_at FROM device_tokens
      WHERE user_id = $1 AND revoked_at IS NULL AND expires_at > now() ORDER BY last_used_at DESC`,
    [user.id]
  );
  return ok({ devices: devices.map((d) => ({ ...d, current: d.id === current })) });
});
