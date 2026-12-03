import { qrUrl } from "./qr";

// 桌面批量打印与手机单张重打共用的二维码标签格式与大小策略。
// 盒子码按标签高度铺满（qr_small = false）；其余贴管/瓶标签用小码（qr_small = true）。

export const QR_MAX_SAMPLE = 40;
export const QR_MAX_NOTE = 80;

export function qrSmallForKind(kind: string): boolean {
  return kind !== "freezer_box";
}

export function truncateQrText(text: string, maxChars: number): string {
  const clean = String(text ?? "").replace(/\s+/g, " ").trim();
  if (clean.length <= maxChars) return clean;
  return `${clean.slice(0, Math.max(1, maxChars - 1))}…`;
}

export function formatPassage(passage: unknown): string {
  const s = String(passage ?? "").trim();
  return s ? `P${s.replace(/^P/i, "")}` : "";
}

// 盒子短写位置（标签用）：「-80 1号 · 2层 · 3架 · 3-2」
export function shortPosition(ct: {
  freezer_name: string;
  shelf_no: number;
  rack_no?: number | null;
  slot_no?: number | null;
  tier_no?: number | null;
  depth_no?: number | null;
}): string {
  return [
    ct.freezer_name,
    `${ct.shelf_no}层`,
    ct.rack_no ? `${ct.rack_no}架` : "",
    ct.tier_no && ct.depth_no ? `${ct.tier_no}-${ct.depth_no}` : ct.slot_no ? `${ct.slot_no}格` : "",
  ].filter(Boolean).join(" · ");
}

export function formatQrDetails(parts: (string | null | undefined)[]): string {
  return truncateQrText(
    parts.map((v) => String(v ?? "").trim()).filter(Boolean).join(" · "),
    QR_MAX_NOTE
  );
}

export function buildQrLabelRow(params: {
  sample: string;
  details?: (string | null | undefined)[];
  code: string;
  kind: string;
}): { sample: string; note: string; qr: string; qr_small: boolean } {
  return {
    sample: truncateQrText(params.sample, QR_MAX_SAMPLE),
    note: formatQrDetails(params.details ?? []),
    qr: qrUrl(params.code),
    qr_small: qrSmallForKind(params.kind),
  };
}
