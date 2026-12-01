import { describeDevice } from "@/lib/auth";
import { handle, ok } from "@/lib/http";
import { createLoginQr } from "@/lib/qr-login";

// 电脑登录页申请一张登录码（未登录可调用）。返回的 secret 只给这台电脑领取会话用
export const POST = handle(async (req: Request) => {
  const ip = req.headers.get("x-forwarded-for")?.split(",")[0].trim() ?? "";
  const tail = ip.split(/[.:]/).filter(Boolean).pop();
  const desc = describeDevice(req.headers.get("user-agent") ?? "") + (tail ? ` · IP 末段 ${tail}` : "");
  const r = await createLoginQr(desc);
  const base = (process.env.LAB_PUBLIC_URL ?? "").trim().replace(/\/+$/, "") || new URL(req.url).origin;
  return ok({ ...r, url: `${base}/l/${r.code}` }, 201);
});
