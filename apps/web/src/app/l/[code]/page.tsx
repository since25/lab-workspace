import { redirect } from "next/navigation";
import { getScanUser } from "@/lib/auth";
import { loginPath } from "@/lib/next-path";
import ConfirmLogin from "./ConfirmLogin";

// 手机扫电脑登录码后打开的确认页（正常登录或设备凭证均可）
export default async function LoginConfirmPage(props: PageProps<"/l/[code]">) {
  const { code } = await props.params;
  if (!(await getScanUser())) redirect(loginPath(`/l/${encodeURIComponent(code)}`));
  return <ConfirmLogin code={code} />;
}
