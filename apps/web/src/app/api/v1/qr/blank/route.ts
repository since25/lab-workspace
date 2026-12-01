import { requireUser } from "@/lib/auth";
import { withTransaction } from "@/lib/db";
import { HttpError, handle, ok, readJson, str } from "@/lib/http";
import { requireLabelPrinting } from "@/lib/label-print";
import { insertCode, publicBase } from "@/lib/qr";
import { printQrLabels } from "@/lib/qr-print";

const MAX_BLANK = 100;

// 印空白码（docs/lab-qr-codes.md 3.3）：{count, preset_name?, printer_id}；一次生成 N 张不同的码并打印
export const POST = handle(async (req: Request) => {
  const user = requireLabelPrinting(await requireUser());
  const body = await readJson(req);
  const count = Number(body.count);
  if (!Number.isInteger(count) || count < 1 || count > MAX_BLANK) throw new HttpError(400, `张数必须是 1–${MAX_BLANK} 的整数`);
  const preset = str(body.preset_name).slice(0, 40);
  publicBase(); // 先确认地址已配置，避免生成了码却打不出来
  const codes = await withTransaction(async (c) => {
    const out: string[] = [];
    for (let i = 0; i < count; i++) out.push(await insertCode(c, { status: "blank", preset_name: preset, user_id: user.id }));
    return out;
  });
  const labels = codes.map((code) => ({ code, sample: preset || code, note: preset ? code : "" }));
  return ok({ codes, ...(await printQrLabels(user, body.printer_id, labels, 1, "blank", req)) });
});
