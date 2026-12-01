import { requireScanUser } from "@/lib/auth";
import { HttpError, handle, ok } from "@/lib/http";
import { blocksToLines, type OcrBlock } from "@/lib/ocr-lines";

const MAX_BYTES = 10 * 1024 * 1024;
const MAX_PENDING = 5; // 同时在排队/识别的照片上限，超出直接请对方稍后再试
let pending = 0;

const isImage = (b: Uint8Array) =>
  (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) ||
  (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47);

// 拍照识别：照片转给本机识别服务（127.0.0.1:8002），整理成快速录入文本行返回。
// 照片只在内存中转发，不落盘、不入库；识别结果只回到页面文本框，由人核对后才存入。
export const POST = handle(async (req: Request) => {
  await requireScanUser();
  if (process.env.OCR_ENABLED !== "true") throw new HttpError(503, "拍照识别未启用");
  let file: FormDataEntryValue | null;
  try {
    file = (await req.formData()).get("image");
  } catch {
    throw new HttpError(400, "请求格式不正确");
  }
  if (!(file instanceof Blob) || !file.size) throw new HttpError(400, "没有收到照片");
  if (file.size > MAX_BYTES) throw new HttpError(413, "照片超过 10 MB");
  const data = new Uint8Array(await file.arrayBuffer());
  if (!isImage(data)) throw new HttpError(415, "只支持 jpg 或 png 照片");
  if (pending >= MAX_PENDING) throw new HttpError(429, "识别排队的照片太多，请稍后再试");

  pending++;
  try {
    const base = (process.env.OCR_URL || "http://127.0.0.1:8002").replace(/\/$/, "");
    let res: Response;
    try {
      res = await fetch(`${base}/ocr`, {
        method: "POST",
        headers: { "content-type": "application/octet-stream" },
        body: data,
        signal: AbortSignal.timeout(240_000),
      });
    } catch {
      throw new HttpError(503, "识别服务不可用，请联系管理员");
    }
    const body = (await res.json().catch(() => ({}))) as { blocks?: OcrBlock[]; error?: string };
    if (!res.ok) throw new HttpError(res.status === 422 ? 422 : 503, body.error || "识别失败");
    return ok({ lines: blocksToLines(Array.isArray(body.blocks) ? body.blocks : []) });
  } finally {
    pending--;
  }
});
