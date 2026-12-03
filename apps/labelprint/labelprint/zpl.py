# -*- coding: utf-8 -*-
"""位图 -> ZPL 指令字节流（Zebra，如 ZD888-203dpi）。

与 tspl.py / epl.py 一样只发整张位图：^GFA 十六进制图形，1=黑点。
PIL mode '1' 中 0=黑、1=白，所以编码时按位取反；行尾填充位取反后为 0（不加热）。
纸张类型、缝隙检测等交给打印机自身设置（首次使用先校准，见 calibrate_job）。
"""
from PIL import Image

from labelprint.profiles import ZEBRA_30x15_ZPL, LabelProfile


def _graphic(img: Image.Image, profile: LabelProfile, invert: bool) -> tuple[int, int, str]:
    if img.mode != "1":
        img = img.convert("1")
    if img.size != (profile.media_w, profile.media_h):
        raise ValueError("位图尺寸必须为 %dx%d，实际 %s" % (profile.media_w, profile.media_h, img.size))
    bytes_per_row = (profile.media_w + 7) // 8
    data = img.tobytes()
    if len(data) != bytes_per_row * profile.media_h:
        raise ValueError("位图字节数异常：%d" % len(data))
    # PIL 白=1 → ZPL 白=0：取反；PIL 填充位为 0，取反后变 1（黑），要清掉
    data = bytearray(b ^ 0xFF for b in data)
    remainder = profile.media_w % 8
    if remainder:
        keep = (0xFF << (8 - remainder)) & 0xFF
        for row in range(profile.media_h):
            data[(row + 1) * bytes_per_row - 1] &= keep
    if invert:
        data = bytearray(b ^ 0xFF for b in data)
    return len(data), bytes_per_row, data.hex().upper()


# 打印浓度（~SD，0–30）与速度（^PR，英寸/秒）随每个作业下发，不依赖打印机里存的设置
# （同一台机 BarTender 也在用，它会发自己的值）。2026-12-03 在 ZD888 上实物对比：浓度 20/25 偏淡，
# 30（最高档）+ 速度 2 时小字仍断笔；30 + 速度 1（配合 203 dpi 字段用粗体）最清楚，定为默认。
DEFAULT_DARKNESS = 30
DEFAULT_SPEED = 1


def build_job(images, copies: int = 1, profile: LabelProfile | None = None, invert: bool = False,
              darkness: int | None = None, speed: int | None = None) -> bytes:
    """把若干张双列载体位图拼成一个 ZPL 作业，每张一个 ^XA…^XZ 格式，^PQ 为份数。"""
    if copies < 1:
        raise ValueError("份数必须 >= 1")
    darkness = DEFAULT_DARKNESS if darkness is None else darkness
    speed = DEFAULT_SPEED if speed is None else speed
    if not 0 <= darkness <= 30 or not 1 <= speed <= 6:
        raise ValueError("浓度须在 0–30、速度须在 1–6 之间")
    prof = profile or ZEBRA_30x15_ZPL
    out = ["~SD%02d\r\n" % darkness]
    for img in images:
        total, per_row, hexdata = _graphic(img, prof, invert)
        out.append(
            "^XA^CI28^PR%d^PW%d^LL%d^LH0,0^FO0,0^GFA,%d,%d,%d,%s^FS^PQ%d^XZ\r\n"
            % (speed, prof.media_w, prof.media_h, total, total, per_row, hexdata, copies)
        )
    return "".join(out).encode("ascii")


def calibrate_job() -> bytes:
    """让打印机重新测量标签与缝隙（会走几张空白标签）。换纸卷或打印位置偏移时用一次。"""
    return b"~JC\r\n"
