import { redirect } from "next/navigation";
import { getCurrentUser } from "@/lib/auth";
import { loginPath } from "@/lib/next-path";
import BoxClient from "./BoxClient";

// 盒子二维码指向的页面（手机优先）。不放在 (app) 分组里：不带顶栏，未登录时登录后跳回本页
export default async function BoxPage(props: PageProps<"/f/b/[id]">) {
  const { id } = await props.params;
  const user = await getCurrentUser();
  if (!user) redirect(loginPath(`/f/b/${encodeURIComponent(id)}`));
  return <BoxClient id={id} />;
}
