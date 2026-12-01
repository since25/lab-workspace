import { redirect } from "next/navigation";
import { getScanUser } from "@/lib/auth";
import { loginPath } from "@/lib/next-path";
import QrClient from "./QrClient";

// 统一二维码入口 /q/<短码>（docs/lab-qr-codes.md）：手机优先，不带顶栏；正常登录或设备凭证均可
export default async function QrPage(props: PageProps<"/q/[code]">) {
  const { code } = await props.params;
  if (!(await getScanUser())) redirect(loginPath(`/q/${encodeURIComponent(code)}`));
  return <QrClient code={code} />;
}
