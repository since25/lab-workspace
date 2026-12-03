# -*- coding: utf-8 -*-
"""识别子进程：从标准输入读一张图片，输出一行 JSON：{"blocks": [{"text", "box", "score"}]}。
带参数 --qr 时改为解二维码，输出 {"texts": [二维码内容, ...]}。

box 为文字块四个角的像素坐标 [[x, y] * 4]（左上、右上、右下、左下）。日志写到标准错误，
标准输出只有最后这一行 JSON，供 ocr.server 解析。
"""
import json
import logging
import sys


def recognize(data: bytes) -> list[dict]:
    from rapidocr import RapidOCR  # 延迟导入：只有子进程加载模型

    logging.getLogger("RapidOCR").setLevel(logging.WARNING)
    result = RapidOCR()(data)
    if result.boxes is None or result.txts is None:
        return []
    return [
        {"text": str(t), "box": [[round(float(x)), round(float(y))] for x, y in box], "score": round(float(s), 3)}
        for box, t, s in zip(result.boxes, result.txts, result.scores)
        if str(t).strip()
    ]


def decode_qr(data: bytes) -> list[str]:
    """从照片里解出二维码内容（拍盒子码放入用，docs/lab-qr-codes.md 4.4）。

    先用 zxing（对小码、斜拍、轻微模糊明显更稳），认不出再用 OpenCV 兜底。
    """
    import cv2  # 延迟导入
    import numpy as np

    img = cv2.imdecode(np.frombuffer(data, dtype=np.uint8), cv2.IMREAD_COLOR)
    if img is None:
        raise ValueError("图片无法读取")
    try:
        import zxingcpp

        found = [r.text for r in zxingcpp.read_barcodes(img, formats=zxingcpp.BarcodeFormat.QRCode) if r.text]
    except ImportError:  # 旧安装包没有 zxing 时仍可用 OpenCV
        found = []
    if found:
        return found
    det = cv2.QRCodeDetector()
    ok, texts, _, _ = det.detectAndDecodeMulti(img)
    found = [t for t in (texts if ok else []) if t]
    if not found:
        text, _, _ = det.detectAndDecode(img)
        found = [text] if text else []
    return found


def main() -> int:
    data = sys.stdin.buffer.read()
    if not data:
        print(json.dumps({"error": "没有收到图片"}, ensure_ascii=False))
        return 2
    if "--qr" in sys.argv[1:]:
        try:
            print(json.dumps({"texts": decode_qr(data)}, ensure_ascii=False))
            return 0
        except Exception as exc:
            print(json.dumps({"error": f"解码失败：{exc}"}, ensure_ascii=False))
            return 1
    try:
        blocks = recognize(data)
    except Exception as exc:  # 图片损坏、格式不支持等
        print(json.dumps({"error": f"识别失败：{exc}"}, ensure_ascii=False))
        return 1
    print(json.dumps({"blocks": blocks}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
