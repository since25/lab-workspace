// 盒子二维码页「快速录入」的文本解析（前后端共用，纯函数）。规则见 docs/freezer-box-qr.md 5.1：
// - 一行 = 一种样品；字段依次为 样品信息、项目号、样品类型、备注，后三项可省
// - 字段分隔：行内有 Tab 时只按 Tab 分；否则按中文逗号「，」或两个以上空格分。
//   不按英文逗号分，因为样品名里常带英文逗号（如「IL-2, human」）；输入法语音说「逗号」得到的是中文逗号
// - 行末 ×3 / x3 / *3 表示同样的 3 管；x 前必须有空格或分隔符，避免把「pX330」误认成 330 管
import { SAMPLE_LABELS, type SampleDraft } from "./freezer";

export const QUICK_MAX_COUNT = 100;
export const QUICK_MAX_TOTAL = 500;

export interface QuickRow extends SampleDraft {
  line: number; // 原文第几行（从 1 开始）
  count: number;
  error: string;
}

const COUNT_RE = /(?:\s*[×*＊]|(?:^|[\s,，])[xX])\s*(\d+)\s*$/;

export function parseQuickLines(text: string): QuickRow[] {
  const rows: QuickRow[] = [];
  let seenContent = false;
  text.split(/\r?\n/).forEach((raw, i) => {
    let line = raw.trim();
    if (!line) return;
    const first = !seenContent;
    seenContent = true;
    let count = 1;
    let error = "";
    const m = line.match(COUNT_RE);
    if (m && m.index !== undefined) {
      count = Number(m[1]);
      line = line.slice(0, m.index).replace(/[\s,，]+$/, "");
      if (!Number.isInteger(count) || count < 1 || count > QUICK_MAX_COUNT) error = `管数需在 1–${QUICK_MAX_COUNT} 之间`;
    }
    const cols = (line.includes("\t") ? line.split("\t") : line.split(/\s*，\s*|\s{2,}/)).map((s) => s.trim());
    if (first && cols[0] === SAMPLE_LABELS.name) return; // 表头行
    while (cols.length > 1 && !cols[cols.length - 1]) cols.pop();
    if (!error && cols.length > 4) error = "字段过多（最多 4 项：样品信息、项目号、样品类型、备注）";
    if (!error && !cols[0]) error = "样品信息为空";
    rows.push({
      line: i + 1, count, error,
      name: cols[0] ?? "", project_no: cols[1] ?? "", sample_type: cols[2] ?? "", remarks: cols[3] ?? "",
    });
  });
  return rows;
}

// 合计管数与整体错误（有错误行或超出单次上限时不能存入）
export function quickSummary(rows: QuickRow[]): { total: number; error: string } {
  const total = rows.reduce((n, r) => n + (r.error ? 0 : r.count), 0);
  if (!rows.length) return { total: 0, error: "还没有内容" };
  if (rows.some((r) => r.error)) return { total, error: "有错误行" };
  if (total > QUICK_MAX_TOTAL) return { total, error: `一次最多存入 ${QUICK_MAX_TOTAL} 管` };
  return { total, error: "" };
}

// 展开成逐管的存入数据
export const expandQuickRows = (rows: QuickRow[]): SampleDraft[] =>
  rows.flatMap(({ name, project_no, sample_type, remarks, count }) =>
    Array.from({ length: count }, () => ({ name, project_no, sample_type, remarks }))
  );
