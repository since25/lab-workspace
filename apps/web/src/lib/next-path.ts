// 登录后跳回的地址：只接受站内相对路径，防止被借来跳到外站（如 //example.com、/\example.com）
export function safeNext(next: string | null | undefined): string {
  const s = (next ?? "").trim();
  if (!s.startsWith("/") || s.startsWith("//") || s.startsWith("/\\") || /[\r\n]/.test(s)) return "/";
  return s;
}

// 当前页面对应的登录地址（带跳回参数）
export const loginPath = (current: string) => (current && current !== "/" ? `/login?next=${encodeURIComponent(current)}` : "/login");
