# -*- coding: utf-8 -*-
import re

from PIL import Image, ImageDraw
import pytest

from labelprint import profiles, render, zpl
from labelprint.model import LabelRow

Z = profiles.ZEBRA_30x15_ZPL


def _blank():
    return Image.new("1", (Z.media_w, Z.media_h), 1)


def _hex(job: bytes) -> str:
    return re.search(rb"\^GFA,\d+,\d+,\d+,([0-9A-F]+)\^FS", job).group(1).decode()


def test_zpl_job_structure_and_copies():
    job = zpl.build_job([_blank()], copies=3, profile=Z)
    text = job.decode("ascii")
    assert text.startswith("~SD30\r\n^XA^CI28^PR1^PW496^LL120^LH0,0^FO0,0^GFA,7440,7440,62,")
    assert text.endswith("^FS^PQ3^XZ\r\n")
    assert len(_hex(job)) == 7440 * 2


def test_white_is_zero_and_black_is_one():
    assert set(_hex(zpl.build_job([_blank()], profile=Z))) == {"0"}
    img = _blank()
    ImageDraw.Draw(img).point((0, 0), fill=0)
    assert _hex(zpl.build_job([img], profile=Z)).startswith("80")


def test_one_format_per_media_image():
    job = zpl.build_job([_blank(), _blank()], profile=Z)
    assert job.count(b"^XA") == 2 and job.count(b"^XZ") == 2


def test_rejects_wrong_size_and_bad_copies():
    with pytest.raises(ValueError):
        zpl.build_job([Image.new("1", (703, 178), 1)], profile=Z)
    with pytest.raises(ValueError):
        zpl.build_job([_blank()], copies=0, profile=Z)


def test_darkness_and_speed_can_be_set_and_are_checked():
    job = zpl.build_job([_blank()], profile=Z, darkness=22, speed=3)
    assert job.startswith(b"~SD22\r\n^XA^CI28^PR3^")
    assert job.count(b"~SD") == 1
    with pytest.raises(ValueError):
        zpl.build_job([_blank()], profile=Z, darkness=31)


def test_calibrate_job():
    assert zpl.calibrate_job() == b"~JC\r\n"


def test_render_two_up_at_203_dpi_fits_media():
    rows = [LabelRow(sample="细胞冻存 A549"), LabelRow(sample="HEK293T P12", note="2026-12-03")]
    img = render.render_two_up(rows, "2026-12-03", "name-detail", profile=Z)
    assert img.size == (Z.media_w, Z.media_h)
    left = img.crop((0, 0, Z.slot_w, Z.slot_h))
    right = img.crop((Z.slot_w + Z.slot_gap, 0, Z.media_w, Z.slot_h))
    gap = img.crop((Z.slot_w, 0, Z.slot_w + Z.slot_gap, Z.slot_h))
    assert left.getextrema()[0] == 0 and right.getextrema()[0] == 0
    assert gap.getextrema()[0] != 0  # 列间隙全白
    zpl.build_job([img], profile=Z)


def test_qr_at_203_dpi_uses_physical_size_close_to_300_dpi():
    url = "http://10.129.2.154:3000/q/AB12CD34"
    for r in (LabelRow(sample="盒子 1", qr=url), LabelRow(sample="管 1", qr=url, qr_small=True)):
        img = render.render_two_up([r], "", "qr-name", profile=Z)
        assert img.size == (Z.media_w, Z.media_h)
    # 小码：203 dpi 每格 2 点（约 0.25 mm），与 300 dpi 的 3 点物理尺寸一致
    assert render._qr_image(url, 100, 2, 2).width == 29 * 2


def test_scale_for_dpi_does_not_touch_builtin_templates():
    scaled, name_gap, qr_gap, qr_small, qr_min = render._scale_for_dpi(render.TEMPLATES["name-detail"], 203)
    assert scaled["name_pt"] == 23 and scaled["detail_pt"] == 14
    assert scaled["name_min"] <= scaled["name_pt"]
    assert (qr_small, qr_min) == (2, 2)
    assert render.TEMPLATES["name-detail"]["name_pt"] == 34


def test_detail_text_is_bold_only_below_300_dpi(monkeypatch):
    """203 dpi 字段用粗体（常规体 1 点笔画在 Zebra 上断笔）；300 dpi 仍用常规体，Brady 输出不变。"""
    calls = []
    real_bold = render._bold
    monkeypatch.setattr(render, "_bold", lambda size: calls.append(("bold", size)) or real_bold(size))
    row = LabelRow(sample="HEK293T", note="P12")
    render.render_two_up([row], "", "name-detail", profile=Z)
    assert any(size < 20 for kind, size in calls)  # 字段（≈14 点）也走粗体
    calls.clear()
    render.render_two_up([row], "", "name-detail", profile=profiles.BRADY_30x15_TSPL)
    assert all(size >= 18 for kind, size in calls)  # 300 dpi 只有名称（≥18 点）用粗体
