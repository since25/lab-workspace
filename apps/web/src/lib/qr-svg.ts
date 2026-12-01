import qrcode from "qrcode-generator";

// 把一段文字画成二维码 SVG 路径（浏览器端用，如电脑扫码登录页）。返回边长（格数，含留白）与路径
export function qrPath(text: string, margin = 2): { size: number; d: string } {
  const qr = qrcode(0, "M");
  qr.addData(text);
  qr.make();
  const n = qr.getModuleCount();
  let d = "";
  for (let r = 0; r < n; r++) {
    for (let c = 0; c < n; c++) if (qr.isDark(r, c)) d += `M${c + margin} ${r + margin}h1v1h-1z`;
  }
  return { size: n + margin * 2, d };
}
