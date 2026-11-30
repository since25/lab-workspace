import { describe, expect, it } from "vitest";
import { expandQuickRows, parseQuickLines, quickSummary } from "./freezer-quick";

const brief = (text: string) => parseQuickLines(text).map(({ name, project_no, sample_type, remarks, count, error }) => ({
  name, project_no, sample_type, remarks, count, error,
}));

describe("parseQuickLines", () => {
  it("设计稿示例：中文逗号分字段、行末 ×3，两个以上空格也能分", () => {
    expect(brief("HEK293-sgA，P2025-01，细胞，×3\n质粒 pX330-B  P2025-02")).toEqual([
      { name: "HEK293-sgA", project_no: "P2025-01", sample_type: "细胞", remarks: "", count: 3, error: "" },
      { name: "质粒 pX330-B", project_no: "P2025-02", sample_type: "", remarks: "", count: 1, error: "" },
    ]);
  });
  it("有 Tab 时只按 Tab 分（Excel 粘贴），英文逗号不拆", () => {
    expect(brief("IL-2, human\tP001\t抗体\t开封过")).toEqual([
      { name: "IL-2, human", project_no: "P001", sample_type: "抗体", remarks: "开封过", count: 1, error: "" },
    ]);
  });
  it("管数写法：×3、x3、*3、＊3 都认；名字里的 pX330 不当管数", () => {
    expect(parseQuickLines("A ×3\nB x4\nC*2\nD ＊5\n质粒 pX330\nE，X 2").map((r) => [r.name, r.count])).toEqual([
      ["A", 3], ["B", 4], ["C", 2], ["D", 5], ["质粒 pX330", 1], ["E", 2],
    ]);
  });
  it("首行表头跳过，空行忽略，记录原文行号", () => {
    const rows = parseQuickLines("样品信息\t项目号\n\n试剂 A\tP1\n");
    expect(rows.map((r) => [r.line, r.name])).toEqual([[3, "试剂 A"]]);
  });
  it("错误行：样品信息为空、管数越界、字段过多", () => {
    const rows = parseQuickLines("，P001\nA ×0\nB ×101\nC，1，2，3，4");
    expect(rows.map((r) => r.error)).toEqual([
      "样品信息为空", "管数需在 1–100 之间", "管数需在 1–100 之间", "字段过多（最多 4 项：样品信息、项目号、样品类型、备注）",
    ]);
  });
  it("行尾多余的分隔符不算字段", () => {
    expect(brief("A，P1，，")[0]).toMatchObject({ name: "A", project_no: "P1", error: "" });
  });
});

describe("quickSummary / expandQuickRows", () => {
  it("合计管数并逐管展开", () => {
    const rows = parseQuickLines("A ×3\nB");
    expect(quickSummary(rows)).toEqual({ total: 4, error: "" });
    expect(expandQuickRows(rows).map((s) => s.name)).toEqual(["A", "A", "A", "B"]);
  });
  it("空内容、有错误行、超过 500 管时不能存入", () => {
    expect(quickSummary([]).error).toBe("还没有内容");
    expect(quickSummary(parseQuickLines("，P1")).error).toBe("有错误行");
    expect(quickSummary(parseQuickLines(Array.from({ length: 6 }, (_, i) => `S${i} ×100`).join("\n"))).error).toBe("一次最多存入 500 管");
  });
});
