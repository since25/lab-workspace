import { describe, expect, it } from "vitest";
import table from "./__fixtures__/ocr-table-blocks.json";
import { parseQuickLines } from "./freezer-quick";
import { blocksToLines, type OcrBlock } from "./ocr-lines";

// 用 [x0, y0, x1, y1] 造一个文字块
const blk = (text: string, x0: number, y0: number, x1: number, y1: number): OcrBlock => ({
  text, box: [[x0, y0], [x1, y0], [x1, y1], [x0, y1]],
});

describe("blocksToLines：表格照片（真实识别结果，脱敏合成表，整体倾斜约 2°）", () => {
  it("认出表头：丢掉「序号」、表头行不写入、数量转成 ×N，与快速录入规则对上", () => {
    const lines = blocksToLines((table as { blocks: OcrBlock[] }).blocks);
    expect(lines).toEqual([
      "HEK293-sgA\tP2025-01\t细胞 ×3",
      "质粒 pX330-B\tP2025-02\t质粒",
      "IL-2, human\tP2025-03\t抗体 ×2",
    ]);
    expect(parseQuickLines(lines.join("\n")).map((r) => [r.name, r.project_no, r.sample_type, r.count, r.error])).toEqual([
      ["HEK293-sgA", "P2025-01", "细胞", 3, ""],
      ["质粒 pX330-B", "P2025-02", "质粒", 1, ""],
      ["IL-2, human", "P2025-03", "抗体", 2, ""],
    ]);
  });
});

describe("blocksToLines：规则细节", () => {
  it("表头列顺序与录入顺序不同时按列名重排；空格子留空", () => {
    const blocks = [
      blk("类型", 0, 0, 60, 30), blk("样品名称", 200, 0, 330, 30), blk("备注", 400, 0, 460, 30),
      blk("细胞", 0, 50, 60, 80), blk("S1", 200, 50, 240, 80), blk("开封过", 400, 50, 490, 80),
      blk("S2", 200, 100, 240, 130),
    ];
    expect(blocksToLines(blocks)).toEqual(["S1\t\t细胞\t开封过", "S2"]);
  });
  it("数量写成「3管」也认；认不出的数量放进备注；只有序号的行跳过", () => {
    const blocks = [
      blk("序号", 0, 0, 60, 30), blk("名称", 100, 0, 160, 30), blk("管数", 300, 0, 360, 30),
      blk("1", 0, 50, 20, 80), blk("A", 100, 50, 120, 80), blk("3管", 300, 50, 350, 80),
      blk("2", 0, 100, 20, 130), blk("B", 100, 100, 120, 130), blk("若干", 300, 100, 360, 130),
      blk("3", 0, 150, 20, 180),
    ];
    expect(blocksToLines(blocks)).toEqual(["A ×3", "B\t\t\t若干"]);
  });
  it("没有表头（如拍标签）：按行输出，间距大的用 Tab、间距小的用空格", () => {
    const blocks = [
      blk("示例", 0, 0, 60, 30), blk("耗材", 70, 0, 130, 30), blk("右列标签", 400, 2, 520, 32),
      blk("物料编码：M-1", 0, 40, 200, 64),
    ];
    expect(blocksToLines(blocks)).toEqual(["示例 耗材\t右列标签", "物料编码：M-1"]);
  });
  it("空结果、空文字块与坏坐标不出错", () => {
    expect(blocksToLines([])).toEqual([]);
    expect(blocksToLines([{ text: "  ", box: [[0, 0]] }, { text: "x", box: [] }])).toEqual([]);
  });
});
