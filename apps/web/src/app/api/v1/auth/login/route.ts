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
    // 扫码登录时勾选「记住这台手机」：只发设备凭证（只能扫码与登记，可单独注销），不建完整会话，
    // 否则注销设备或改密码后这台手机仍有 7 天完整登录（docs/lab-qr-codes.md 7.1）
    const remember = body.remember_device === true;
    if (remember) await issueDeviceToken(user.id, req.headers.get("user-agent") ?? "");
    else await createSession(user.id);
    await audit(user.id, "auth.login", "user", user.id, remember ? { remember_device: true } : {}, req);
    return ok({ user });
  } catch (e) {
    if (e instanceof HttpError) await audit(null, "auth.login_failed", "user", "", { username, status: e.status }, req);
    throw e;
  }
});
