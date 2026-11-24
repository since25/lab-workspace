import ExcelJS from "exceljs";
import { audit } from "@/lib/audit";
import { requireUser } from "@/lib/auth";
import { csvResponse, toCsv } from "@/lib/csv";
import { HttpError, handle } from "@/lib/http";
import { escapeCsvFormula, getSheetMeta, getSheetRows, type SheetColumn } from "@/lib/sheets";

function parseId(raw: string): number {
  const n = Number(raw);
  if (!Number.isInteger(n) || n <= 0) throw new HttpError(400, "无效的表格编号");
  return n;
}

function formatCellForExport(col: SheetColumn, val: unknown, csvSafe = false): string | number | null {
  if (val === null || val === undefined) return "";
  if (col.type === "checkbox") return val ? "是" : "否";
  if (col.type === "number") return typeof val === "number" ? val : String(val);
  const s = String(val);
  return csvSafe ? escapeCsvFormula(s) : s;
}

export const GET = handle(async (req: Request, ctx: { params: Promise<{ id: string }> }) => {
  const user = await requireUser();
  const id = parseId((await ctx.params).id);
  const format = (new URL(req.url).searchParams.get("format") || "xlsx").toLowerCase();
  if (format !== "xlsx" && format !== "csv") {
    throw new HttpError(400, "导出格式仅支持 xlsx 或 csv");
  }

  const meta = await getSheetMeta(id, user);
  const rows = await getSheetRows(id);
  const dateTag = new Date().toLocaleDateString("sv-SE");
  const safeName = meta.name.replace(/[\\/:*?"<>|]/g, "_").slice(0, 60) || `sheet_${id}`;

  await audit(user.id, "sheet.export", "sheet", id, { format, count: rows.length }, req);

  if (format === "csv") {
    const headers = meta.columns.map((c) => escapeCsvFormula(c.name));
    const body = toCsv(
      headers,
      rows.map((r) => meta.columns.map((c) => formatCellForExport(c, r.data[c.key], true)))
    );
    return csvResponse(`${safeName}_${dateTag}.csv`, body);
  }

  const wb = new ExcelJS.Workbook();
  const ws = wb.addWorksheet(safeName.slice(0, 31) || "表格");
  ws.columns = meta.columns.map((c) => ({
    key: c.key,
    header: c.name,
    width: Math.min(36, Math.max(12, c.name.length * 2 + 4)),
  }));
  ws.getRow(1).font = { bold: true };
  ws.views = [{ state: "frozen", ySplit: 1 }];
  for (const r of rows) {
    const rec: Record<string, unknown> = {};
    for (const c of meta.columns) {
      rec[c.key] = formatCellForExport(c, r.data[c.key], false);
    }
    ws.addRow(rec);
  }
  const buf = await wb.xlsx.writeBuffer();
  return new Response(buf as ArrayBuffer, {
    headers: {
      "Content-Type": "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet",
      "Content-Disposition": `attachment; filename*=UTF-8''${encodeURIComponent(`${safeName}_${dateTag}.xlsx`)}`,
    },
  });
});
