import { randomUUID } from "node:crypto";
import { audit } from "./audit";
import type { SessionUser } from "./auth";
import { query } from "./db";
import { HttpError } from "./http";
import { callLabelPrint, listPrinters } from "./label-print";
import { buildQrLabelRow } from "./qr-label-format";

// 二维码标签出纸：统一用「二维码 + 文字」模板（左侧二维码，右侧大字一行 + 小字一行）。
// 盒子码按标签高度铺满；其余（样品、细胞、试剂、空白码）贴在管子上，用约 7.4 mm 的小码
export type QrLabel = { code: string; sample: string; note: string; box?: boolean };

export async function printQrLabels(user: SessionUser, printerId: unknown, labels: QrLabel[], copies: number, what: string, req: Request) {
  const pid = Number(printerId);
  if (!Number.isSafeInteger(pid) || pid <= 0) throw new HttpError(400, "请选择打印机");
  const [printer] = (await listPrinters(query, true)).filter((p) => p.id === pid && p.enabled);
  if (!printer) throw new HttpError(400, "打印机不存在或已停用，请刷新后重试");
  const rows = labels.map((l) => buildQrLabelRow({
    sample: l.sample,
    details: l.note ? [l.note] : [],
    code: l.code,
    kind: l.box ? "freezer_box" : "freezer_sample",
  }));
  const requestId = randomUUID();
  await query(
    `INSERT INTO label_print_jobs(request_id, user_id, printer_key, template, template_id, fields, row_count, status)
     VALUES ($1,$2,$3,$4,NULL,'[]',$5,'pending')`,
    [requestId, user.id, printer.printer_key, `qr:${what}`, rows.length]
  );
  try {
    const result = await callLabelPrint("/api/print", { rows, layout: "two-up", template: "qr-name", printer_id: printer.printer_key, copies, operator: user.display_name });
    const logged = { ...result };
    delete logged.images; // 模拟打印的标签图片只给页面看，不写进打印记录
    await query("UPDATE label_print_jobs SET status='sent', result=$2, updated_at=now() WHERE request_id=$1", [requestId, JSON.stringify(logged)]);
    await audit(user.id, "label_print.sent", "label_print_job", requestId,
      { printer: printer.name, row_count: rows.length, copies, source: `qr:${what}`, template: "qr-name", codes: [...new Set(labels.map((l) => l.code))] }, req);
    // 模拟打印机（printer_key = simulate）不出纸，把标签图片带回页面显示，供扫屏幕验收
    return { printer: printer.name, count: rows.length, copies, ...(result.simulated ? { simulated: true, images: result.images } : {}) };
  } catch (e) {
    await query("UPDATE label_print_jobs SET status='failed', result=$2, updated_at=now() WHERE request_id=$1", [requestId, JSON.stringify({ error: e instanceof Error ? e.message : String(e) })]);
    throw e;
  }
}
