import { cleanItemName } from "./stock-normalize";

export interface ParsedMaterialName {
  short: string;
  full: string;
  prefixCode: string;
  extra: string;
}

const PREFIX_CODE_RE = /^[A-Za-z0-9_-]{4,}$/;

/**
 * 解析采购 OA 导出的管道符名称（如 `02161786|15mL离心管 无架包装...|15ml|Titan/泰坦|...`）
 * 或 `名称:xxx` 脏写法，拆出主名称短文本与附属信息，避免表格/标签被超长串撑爆。
 */
export function parseMaterialDisplayName(raw: string): ParsedMaterialName {
  const full = String(raw ?? "").replace(/\s+/g, " ").trim();
  if (!full) return { short: "", full: "", prefixCode: "", extra: "" };

  if (full.includes("|")) {
    const parts = full.split("|").map((p) => p.trim()).filter(Boolean);
    if (parts.length > 1 && PREFIX_CODE_RE.test(parts[0])) {
      const [prefixCode, main, ...rest] = parts;
      return {
        short: cleanItemName(main),
        full,
        prefixCode,
        extra: rest.join(" · "),
      };
    }
    const [first, ...rest] = parts;
    return {
      short: cleanItemName(first),
      full,
      prefixCode: "",
      extra: rest.join(" · "),
    };
  }

  return {
    short: cleanItemName(full),
    full,
    prefixCode: "",
    extra: "",
  };
}

/**
 * 生成适合 30×15mm 小标签打印的主行短名称。
 * 优先解析管道符主段；超长时优先取首词组或按词洁净截断，不塞进几十字的采购描述。
 */
export function shortLabelText(raw: string, maxLen = 18): string {
  const clean = parseMaterialDisplayName(raw).short.replace(/\s+/g, " ").trim();
  if (!clean) return "";
  if (clean.length <= maxLen) return clean;

  const firstSpace = clean.indexOf(" ");
  if (firstSpace >= 4 && firstSpace <= maxLen) {
    return clean.slice(0, firstSpace);
  }

  // 在 maxLen 内尽量按空格停在完整词边界，避免把英文型号切半
  const head = clean.slice(0, maxLen);
  const lastSpace = head.lastIndexOf(" ");
  if (lastSpace >= Math.floor(maxLen * 0.55)) {
    return head.slice(0, lastSpace).trim();
  }
  return head.trim();
}
