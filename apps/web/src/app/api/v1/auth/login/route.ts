import { audit } from "@/lib/audit";
import { createSession, issueDeviceToken, verifyLogin } from "@/lib/auth";
import { HttpError, handle, ok, readJson, str } from "@/lib/http";

export const POST = handle(async (req: Request) => {
  const body = await readJson(req);
  const username = str(body.username);
  const password = String(body.password ?? "");
  if (!username || !password) throw new HttpError(400, "请输入用户名和密码");
  try {
    const user = await verifyLogin(username, password);
    await createSession(user.id);
    // 手机勾选「记住这台手机」：另发设备凭证，以后扫码免登录（docs/lab-qr-codes.md 7.1）
    const remember = body.remember_device === true;
    if (remember) await issueDeviceToken(user.id, req.headers.get("user-agent") ?? "");
    await audit(user.id, "auth.login", "user", user.id, remember ? { remember_device: true } : {}, req);
    return ok({ user });
  } catch (e) {
    if (e instanceof HttpError) await audit(null, "auth.login_failed", "user", "", { username, status: e.status }, req);
    throw e;
  }
});
