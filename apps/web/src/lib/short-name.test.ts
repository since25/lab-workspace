import { describe, expect, it } from "vitest";
import { labelRows, parseLabelOverrides } from "./label-sources";
import { parseMaterialDisplayName, shortLabelText } from "./short-name";

describe("采购名称解析与短标签生成", () => {
  it("解析带物料编码前缀的管道符 OA 名称", () => {
    const parsed = parseMaterialDisplayName(
      "02161786|15mL离心管 无架包装 已灭菌 最大相对离心力15000xg 防酒精书写区 无RNase/DNase 无Human DNA 无ATP 无热原 爆款|15ml|Titan/泰坦|1箱 (25支/包，20包/箱)|559.0|现货"
    );
    expect(parsed.prefixCode).toBe("02161786");
    expect(parsed.short).toContain("15mL离心管");
    expect(parsed.extra).toContain("Titan/泰坦");
  });

  it("解析无管道符与脏写法名称", () => {
    const parsed = parseMaterialDisplayName("名称:超纯水 规格:500mL");
    expect(parsed.short).toBe("超纯水");
    expect(parsed.prefixCode).toBe("");
  });

  it("shortLabelText 对超长管道符名称提取紧凑主词组", () => {
    expect(
      shortLabelText("02160887|6孔细胞培养板 透明板 透明盖 平底 TC增强表面 灭菌|6孔|Titan/泰坦|1箱")
    ).toBe("6孔细胞培养板");
    expect(
      shortLabelText("02161786|15mL离心管 无架包装 已灭菌 最大相对离心力15000xg|15ml|Titan/泰坦")
    ).toBe("15mL离心管");
    expect(
      shortLabelText("02280231|0.2 ml PCR八联管配荧光定量PCR八联管光学平盖 用于PCR QPCR|0.2ml")
    ).toMatch(/^0\.2 ml PCR八联管/);
    expect(shortLabelText("琼脂糖")).toBe("琼脂糖");
  });
});

describe("标签文本覆盖", () => {
  it("parseLabelOverrides 过滤非法结构并限制长度", () => {
    expect(parseLabelOverrides(null)).toBeUndefined();
    expect(parseLabelOverrides([])).toBeUndefined();
    expect(parseLabelOverrides({ "1": { sample: "15mL离心管", note: "Titan" }, "2": "bad" })).toEqual({
      "1": { sample: "15mL离心管", note: "Titan" },
    });
  });

  it("labelRows 支持逐条覆盖主行与副行", () => {
    const rows = labelRows(
      [{ id: 1, item_name: "02161786|15mL离心管 超长描述...", brand: "Titan", spec_model: "15mL" }],
      "materials",
      ["item_name", "brand", "spec_model"],
      undefined,
      undefined,
      { "1": { sample: "15mL离心管", note: "Titan · 15mL" } }
    );
    expect(rows).toEqual([{ sample: "15mL离心管", note: "Titan · 15mL" }]);
  });
});
