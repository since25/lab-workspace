import { requireScanUser } from "@/lib/auth";
import { HttpError, handle, ok } from "@/lib/http";
import { boxFromText } from "@/lib/qr-targets";

const MAX_BYTES = 10 * 1024 * 1024;
const isImage = (b: Uint8Array) =>
  (b[0] === 0xff && b[1] === 0xd8 && b[2] === 0xff) || (b[0] === 0x89 && b[1] === 0x50 && b[2] === 0x4e && b[3] === 0x47);

// 【拍盒子码】：照片转给本机识别服务解二维码，返回认出的盒子编号（docs/lab-qr-codes.md 4.4）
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
  const base = (process.env.OCR_URL || "http://127.0.0.1:8002").replace(/\/$/, "");
  let res: Response;
  try {
    res = await fetch(`${base}/qr`, { method: "POST", headers: { "content-type": "application/octet-stream" }, body: data, signal: AbortSignal.timeout(60_000) });
  } catch {
    throw new HttpError(503, "识别服务不可用，请联系管理员");
  }
  const body = (await res.json().catch(() => ({}))) as { texts?: string[]; error?: string };
  if (!res.ok) throw new HttpError(res.status === 422 ? 422 : 503, body.error || "解码失败");
  for (const t of body.texts ?? []) {
    const id = await boxFromText(t);
    if (id) return ok({ container_id: id });
  }
  throw new HttpError(422, "照片里没有认出盒子二维码，请靠近一点重拍");
});
