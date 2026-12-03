const OCR_MAX_EDGE = 1600;

// 手机上先把照片缩小再上传：省流量、加快识别。
// 拍二维码另传更大的 maxEdge（QR_MAX_EDGE）：缩到 1600 时小码的格子会糊掉认不出
export const QR_MAX_EDGE = 3200;
export async function shrinkImage(file: File, maxEdge = OCR_MAX_EDGE): Promise<Blob> {
  const bmp = await createImageBitmap(file);
  const scale = Math.min(1, maxEdge / Math.max(bmp.width, bmp.height));
  const canvas = document.createElement("canvas");
  canvas.width = Math.round(bmp.width * scale);
  canvas.height = Math.round(bmp.height * scale);
  canvas.getContext("2d")!.drawImage(bmp, 0, 0, canvas.width, canvas.height);
  bmp.close();
  return new Promise((resolve, reject) =>
    canvas.toBlob((b) => (b ? resolve(b) : reject(new Error("照片处理失败"))), "image/jpeg", 0.85)
  );
}
