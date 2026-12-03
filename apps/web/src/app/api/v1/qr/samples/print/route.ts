import { requireScanUser } from "@/lib/auth";
import { withTransaction } from "@/lib/db";
import { HttpError, handle, ok, readJson } from "@/lib/http";
import { requireLabelPrinting } from "@/lib/label-print";
import { parseCopies } from "@/lib/label-sources";
import { ensureCodes } from "@/lib/qr";
import { QR_MAX_SAMPLE, formatQrDetails, truncateQrText } from "@/lib/qr-label-format";
import { printQrLabels } from "@/lib/qr-print";
import { canSeeSample, loadSample } from "@/lib/qr-targets";

const MAX_SAMPLES_PER_PRINT = 100;

// 手机端盒子页批量重打所选样品二维码标签（设备凭证可用，仍受「标签打印」开关约束）
export const POST = handle(async (req: Request) => {
  const user = requireLabelPrinting(await requireScanUser());
  const body = await readJson(req);
  const rawIds = Array.isArray(body.ids) ? body.ids : [];
  const ids = [...new Set(rawIds.map(Number).filter((n) => Number.isSafeInteger(n) && n > 0))];
  if (!ids.length) throw new HttpError(400, "请选择要打印的样品");
  if (ids.length > MAX_SAMPLES_PER_PRINT) throw new HttpError(400, `一次最多打印 ${MAX_SAMPLES_PER_PRINT} 个样品标签`);

  const copies = parseCopies(body.copies);
  const loaded = await Promise.all(ids.map((id) => loadSample(id)));
  for (const r of loaded) {
    if (!r || !canSeeSample(user, r.sample, r.container)) {
      throw new HttpError(403, "没有权限打印所选样品的标签");
    }
  }

  const codes = await withTransaction((c) => ensureCodes(c, "freezer_sample", ids, user.id));
  const labels = loaded.map((r) => {
    const s = r!.sample;
    return {
      code: codes.get(s.id)!,
      sample: truncateQrText(s.name, QR_MAX_SAMPLE),
      note: formatQrDetails([s.stored_on, r!.container?.name]),
      box: false,
    };
  });

  return ok(await printQrLabels(user, body.printer_id, labels, copies, "reprint_samples", req));
});
