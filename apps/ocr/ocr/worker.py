# -*- coding: utf-8 -*-
"""识别子进程：从标准输入读一张图片，输出一行 JSON：{"blocks": [{"text", "box", "score"}]}。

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


def main() -> int:
    data = sys.stdin.buffer.read()
    if not data:
        print(json.dumps({"error": "没有收到图片"}, ensure_ascii=False))
        return 2
    try:
        blocks = recognize(data)
    except Exception as exc:  # 图片损坏、格式不支持等
        print(json.dumps({"error": f"识别失败：{exc}"}, ensure_ascii=False))
        return 1
    print(json.dumps({"blocks": blocks}, ensure_ascii=False))
    return 0


if __name__ == "__main__":
    sys.exit(main())
