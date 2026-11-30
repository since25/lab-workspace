// 拍照识别的「行列还原」（docs/freezer-box-qr.md 5.3）：识别服务只返回一个个文字块及四角坐标，
// 这里整理成快速录入文本框里的行（一行一种样品，Tab 分字段），由人核对后再存入。

export interface OcrBlock {
  text: string;
  box: number[][]; // 四个角 [[x, y] × 4]
}

interface Cell {
  text: string;
  x0: number;
  x1: number;
  y0: number;
  y1: number;
  h: number;
  cx: number;
  cy: number;
}

type Field = "name" | "project_no" | "sample_type" | "remarks" | "count";
const FIELDS: Field[] = ["name", "project_no", "sample_type", "remarks"];

// 表头列名（去掉空格、冒号并转小写后精确匹配）
const HEADER_ALIASES: Record<Field, string[]> = {
  name: ["样品信息", "样品名称", "样品名", "样品", "样本", "样本名称", "名称", "sample", "name"],
  project_no: ["项目号", "项目编号", "项目", "project"],
  sample_type: ["样品类型", "类型", "type"],
  remarks: ["备注", "说明", "remark", "remarks", "note"],
  count: ["数量", "管数", "份数", "count", "qty"],
};
const normalize = (s: string) => s.replace(/[\s:：]/g, "").toLowerCase();
const headerField = (text: string): Field | null => {
  const t = normalize(text);
  return (Object.keys(HEADER_ALIASES) as Field[]).find((f) => HEADER_ALIASES[f].includes(t)) ?? null;
};

function toCell(b: OcrBlock): Cell | null {
  const text = b.text.trim();
  if (!text || !Array.isArray(b.box) || !b.box.length) return null;
  const xs = b.box.map((p) => p[0]);
  const ys = b.box.map((p) => p[1]);
  const [x0, x1, y0, y1] = [Math.min(...xs), Math.max(...xs), Math.min(...ys), Math.max(...ys)];
  return { text, x0, x1, y0, y1, h: Math.max(1, y1 - y0), cx: (x0 + x1) / 2, cy: (y0 + y1) / 2 };
}

const vOverlap = (a: Cell, b: Cell) => (Math.min(a.y1, b.y1) - Math.max(a.y0, b.y0)) / Math.min(a.h, b.h);

// 分行：从左到右逐块「接龙」——和某行最右一块在竖直方向重叠过半就接到那一行，否则另起一行。
// 按相邻块比较而不是整行比较，照片略歪（整行越往右越低）也能分对。
export function groupRows(blocks: OcrBlock[]): Cell[][] {
  const cells = blocks.map(toCell).filter((c): c is Cell => !!c).sort((a, b) => a.x0 - b.x0);
  const rows: Cell[][] = [];
  for (const c of cells) {
    let best: Cell[] | null = null;
    let bestScore = 0.5;
    for (const row of rows) {
      const last = row[row.length - 1];
      if (last.x1 > c.x0 + c.h * 0.5) continue; // 与本行最后一块左右重叠：不是同一行的下一格
      const score = vOverlap(last, c);
      if (score >= bestScore) {
        best = row;
        bestScore = score;
      }
    }
    if (best) best.push(c);
    else rows.push([c]);
  }
  const mean = (r: Cell[]) => r.reduce((s, c) => s + c.cy, 0) / r.length;
  return rows.sort((a, b) => mean(a) - mean(b));
}

// 无表头时：同一行相邻两块间距大于约 1.5 个字宽算换列（Tab），否则用空格连起来
function joinRow(row: Cell[]): string {
  const charW = [...row].map((c) => c.h).sort((a, b) => a - b)[Math.floor(row.length / 2)];
  return row.reduce((s, c, i) => (i === 0 ? c.text : s + (c.x0 - row[i - 1].x1 > charW * 1.5 ? "\t" : " ") + c.text), "");
}

// 「数量」列转成行末的 ×N；写成「3管」「3 支」也认，认不出的放进备注
function countSuffix(text: string): { suffix: string; leftover: string } {
  const m = text.replace(/\s/g, "").match(/^(\d{1,3})(管|支|个|份)?$/);
  if (!m) return { suffix: "", leftover: text };
  const n = Number(m[1]);
  return { suffix: n > 1 ? ` ×${n}` : "", leftover: "" };
}

export function blocksToLines(blocks: OcrBlock[]): string[] {
  const rows = groupRows(blocks);
  if (!rows.length) return [];
  const header = rows[0].map((c) => ({ field: headerField(c.text), cx: c.cx }));
  if (!header.some((h) => h.field === "name")) return rows.map(joinRow);

  // 有表头：每块按水平中心归到最近的表头列；认不出的列（序号、日期等）丢掉，表头行本身不写入
  const lines: string[] = [];
  for (const row of rows.slice(1)) {
    const values: Partial<Record<Field, string>> = {};
    for (const c of row) {
      const col = header.reduce((a, b) => (Math.abs(b.cx - c.cx) < Math.abs(a.cx - c.cx) ? b : a));
      if (!col.field) continue;
      values[col.field] = values[col.field] ? `${values[col.field]} ${c.text}` : c.text;
    }
    const { suffix, leftover } = countSuffix(values.count ?? "");
    if (leftover) values.remarks = [values.remarks, leftover].filter(Boolean).join(" ");
    const cols = FIELDS.map((f) => values[f] ?? "");
    while (cols.length && !cols[cols.length - 1]) cols.pop();
    if (!cols.length) continue;
    lines.push(cols.join("\t") + suffix);
  }
  return lines;
}
