import { afterAll, beforeAll, describe, expect, it } from "vitest";
import { readdir, readFile } from "node:fs/promises";
import { PGlite } from "@electric-sql/pglite";
import {
  buildSheetFromMatrix,
  createSheet,
  deleteSheet,
  deleteSheetRow,
  escapeCsvFormula,
  getSheetMeta,
  getSheetRows,
  insertSheetRows,
  listSheets,
  mapMatrixToExistingColumns,
  normalizeCellValue,
  normalizeRowData,
  parseColumns,
  updateSheet,
  updateSheetRow,
  type QueryFn,
} from "./sheets";

const db = new PGlite();
const q: QueryFn = async <T,>(sql: string, params?: unknown[]) => (await db.query<T>(sql, params)).rows;

const alice = { id: 1, role: "member" as const };
const bob = { id: 2, role: "member" as const };
const admin = { id: 3, role: "admin" as const };

beforeAll(async () => {
  const dir = new URL("../../../../db/migrations/", import.meta.url);
  for (const file of (await readdir(dir)).filter((f) => f.endsWith(".sql")).sort()) {
    await db.exec(await readFile(new URL(file, dir), "utf8"));
  }
  await db.exec(`
    INSERT INTO users(id, username, display_name, password_hash, role) VALUES
      (1, 'alice', '爱丽丝', 'hash', 'member'),
      (2, 'bob', '鲍勃', 'hash', 'member'),
      (3, 'admin', '管理员', 'hash', 'admin')
  `);
}, 60000);

afterAll(() => db.close());

describe("列定义与安全校验", () => {
  it("校验列名唯一、类型合法、下拉选项去重，并拒绝原型链 key", () => {
    const cols = parseColumns([
      { key: "toString", name: "名称", type: "text" },
      { key: "__proto__", name: "状态", type: "select", options: "待处理，进行中, 待处理" },
      { key: "constructor", name: "数量", type: "number" },
      { key: "c_0123abcd", name: "日期", type: "date" },
      { name: "完成", type: "checkbox" },
    ]);
    expect(cols).toHaveLength(5);
    expect(cols[0].key).toMatch(/^c_[a-f0-9]{8}$/);
    expect(cols[1].key).toMatch(/^c_[a-f0-9]{8}$/);
    expect(cols[2].key).toMatch(/^c_[a-f0-9]{8}$/);
    expect(cols[3].key).toBe("c_0123abcd");
    expect(cols[1].options).toEqual(["待处理", "进行中"]);
    expect(() => parseColumns([])).toThrow("至少需要定义 1 列");
    expect(() => parseColumns([{ name: "重复", type: "text" }, { name: "重复", type: "number" }])).toThrow("重复");
    expect(() => parseColumns([{ name: "错类型", type: "formula" }])).toThrow("类型不支持");
  });

  it("按列类型清洗单元格值、拦截非法值与超长文本，且 partial 更新不读原型链", () => {
    expect(normalizeCellValue({ key: "c_00000001", name: "数量", type: "number" }, "12.5")).toBe(12.5);
    expect(() => normalizeCellValue({ key: "c_00000001", name: "数量", type: "number" }, "abc")).toThrow("必须是数字");
    expect(normalizeCellValue({ key: "c_00000002", name: "日期", type: "date" }, "2026/11/23")).toBe("2026-11-23");
    expect(() => normalizeCellValue({ key: "c_00000002", name: "日期", type: "date" }, "not-a-date")).toThrow("日期格式");
    expect(normalizeCellValue({ key: "c_00000003", name: "完成", type: "checkbox" }, "是")).toBe(true);
    expect(normalizeCellValue({ key: "c_00000003", name: "完成", type: "checkbox" }, "")).toBe(false);
    expect(() => normalizeCellValue({ key: "c_00000004", name: "状态", type: "select", options: ["A", "B"] }, "C")).toThrow("不在候选项中");
    expect(() => normalizeCellValue({ key: "c_00000005", name: "备注", type: "text" }, "x".repeat(5001))).toThrow("5000");

    // 即使旧数据意外存在原型名列，partial 更新也不应从原型链读取
    const partial = normalizeRowData([{ key: "toString", name: "旧列", type: "text" }], {}, { partial: true });
    expect(partial).toEqual({});
  });

  it("CSV 公式注入转义保留负数并拦截危险前缀", () => {
    expect(escapeCsvFormula("=CMD()")).toBe("'=CMD()");
    expect(escapeCsvFormula("+1+1")).toBe("'+1+1");
    expect(escapeCsvFormula("@SUM(A1)")).toBe("'@SUM(A1)");
    expect(escapeCsvFormula("-1+1")).toBe("'-1+1");
    expect(escapeCsvFormula("-12.5")).toBe("-12.5");
    expect(escapeCsvFormula("普通文本")).toBe("普通文本");
  });

  it("从二维矩阵自动推断列类型并处理重复/空白表头", () => {
    const { columns, rows } = buildSheetFromMatrix([
      ["编号", "数量", "日期", "已核对", "编号", ""],
      ["001", "12", "2026-10-01", "是", "备注A", "x"],
      ["002", "34.5", "2026/10/02", "否", "备注B", "y"],
    ]);
    expect(columns.map((c) => [c.name, c.type])).toEqual([
      ["编号", "text"],
      ["数量", "number"],
      ["日期", "date"],
      ["已核对", "checkbox"],
      ["编号(2)", "text"],
      ["列6", "text"],
    ]);
    expect(rows).toHaveLength(2);
    expect(rows[0][columns[0].key]).toBe("001");
    expect(rows[0][columns[1].key]).toBe(12);
    expect(rows[0][columns[2].key]).toBe("2026-10-01");
    expect(rows[0][columns[3].key]).toBe(true);
  });
});

describe("在线表格权限、CRUD 与并发乐观锁", () => {
  it("支持私有表隔离、共享只读、共享可编辑、原子局部更新与管理员治理", async () => {
    const priv = await createSheet(alice, {
      name: "爱丽丝私有表",
      visibility: "private",
      columns: [
        { name: "条目", type: "text" },
        { name: "状态", type: "select", options: ["待处理"] },
      ],
    }, q);
    const colA = priv.columns[0].key;
    const colB = priv.columns[1].key;

    // 私有表仅创建人可见
    await expect(getSheetMeta(priv.id, bob, q)).rejects.toThrow("无权限查看");
    await expect(getSheetMeta(priv.id, admin, q)).rejects.toThrow("无权限查看");
    expect((await listSheets(bob, q)).some((s) => s.id === priv.id)).toBe(false);

    // 切换为全员只读
    const sharedRead = await updateSheet(priv.id, alice, { visibility: "shared_read" }, q);
    expect(sharedRead.visibility).toBe("shared_read");
    const bobView = await getSheetMeta(priv.id, bob, q);
    expect(bobView.can_edit).toBe(false);
    expect(bobView.can_manage).toBe(false);
    await expect(insertSheetRows(priv.id, bob, [{}], q)).rejects.toThrow("只读");

    // 管理员可管理共享表
    const adminView = await getSheetMeta(priv.id, admin, q);
    expect(adminView.can_edit).toBe(true);
    expect(adminView.can_manage).toBe(true);

    // 切换为全员可编辑
    await updateSheet(priv.id, alice, { visibility: "shared_edit" }, q);
    const bobEdit = await getSheetMeta(priv.id, bob, q);
    expect(bobEdit.can_edit).toBe(true);
    expect(bobEdit.can_manage).toBe(false);

    const [row] = await insertSheetRows(priv.id, bob, [{ [colA]: "初始值", [colB]: "待处理" }], q);
    expect(row.version).toBe(1);

    // 非法或缺失 version 报错 400
    await expect(updateSheetRow(priv.id, row.id, alice, { data: { [colA]: "x" } }, q)).rejects.toThrow("版本号");
    await expect(updateSheetRow(priv.id, row.id, alice, { data: { [colA]: "x" }, version: 1.5 }, q)).rejects.toThrow("版本号");

    // 并发乐观锁：alice 改 colA（变为 v2），bob 用旧 version 改 colB 触发 conflict
    const r1 = await updateSheetRow(priv.id, row.id, alice, { data: { [colA]: "爱丽丝修改" }, version: 1 }, q);
    expect(r1.conflict).toBe(false);
    if (!r1.conflict) expect(r1.row.version).toBe(2);

    const r2 = await updateSheetRow(priv.id, row.id, bob, { data: { [colB]: "" }, version: 1 }, q);
    expect(r2.conflict).toBe(true);
    if (r2.conflict) {
      expect(r2.latest.version).toBe(2);
      expect(r2.latest.data[colA]).toBe("爱丽丝修改");
    }

    // force 覆盖 colB 原子合并，不应冲掉 alice 刚改的 colA
    const r3 = await updateSheetRow(priv.id, row.id, bob, { data: { [colB]: "" }, force: true }, q);
    expect(r3.conflict).toBe(false);
    if (!r3.conflict) {
      expect(r3.row.version).toBe(3);
      expect(r3.row.data[colA]).toBe("爱丽丝修改");
      expect(r3.row.data[colB]).toBe("");
    }

    // 导入追加按列名匹配，并把 select 新选项合并到 updatedColumns
    const mapped = mapMatrixToExistingColumns(
      [["条目", "状态", "忽略列"], ["追加1", "已完成", "x"], ["追加2", "待处理", "y"]],
      priv.columns
    );
    expect(mapped.matchedCount).toBe(2);
    expect(mapped.updatedColumns?.[1].options).toEqual(["待处理", "已完成"]);
    await insertSheetRows(priv.id, bob, mapped.rows, q, { allowNewSelectOption: true });
    expect(await getSheetRows(priv.id, q)).toHaveLength(3);

    // 删除行与删除表
    await deleteSheetRow(priv.id, row.id, alice, q);
    expect(await getSheetRows(priv.id, q)).toHaveLength(2);
    await expect(deleteSheet(priv.id, bob, q)).rejects.toThrow("仅创建者或管理员");
    await deleteSheet(priv.id, admin, q);
    await expect(getSheetMeta(priv.id, alice, q)).rejects.toThrow("不存在");
  });
});
