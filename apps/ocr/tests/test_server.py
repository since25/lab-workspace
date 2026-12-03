# -*- coding: utf-8 -*-
import io
import json
import sys
import threading
import urllib.error
import urllib.request

import pytest

from ocr import config, server

PNG = b"\x89PNG\r\n\x1a\n" + b"0" * 32
JPG = b"\xff\xd8\xff" + b"0" * 32


@pytest.fixture()
def base(monkeypatch):
    srv = server.make_server("127.0.0.1", 0)
    t = threading.Thread(target=srv.serve_forever, daemon=True)
    t.start()
    yield f"http://127.0.0.1:{srv.server_address[1]}"
    srv.shutdown()


def fake_worker(monkeypatch, script: str):
    monkeypatch.setattr(config, "WORKER_CMD", [sys.executable, "-c", script])


def call(url, data=None):
    req = urllib.request.Request(url, data=data, method="POST" if data is not None else "GET")
    try:
        with urllib.request.urlopen(req, timeout=30) as r:
            return r.status, json.loads(r.read())
    except urllib.error.HTTPError as e:
        return e.code, json.loads(e.read())


def test_health_reports_version_and_engine(base, monkeypatch):
    monkeypatch.setattr(server, "_engine_ok", None)
    monkeypatch.setattr(config, "PYTHON", sys.executable)
    status, body = call(base + "/health")
    assert status == 200 and body["status"] == "ok" and body["version"] == config.VERSION
    assert isinstance(body["engine"], bool)


def test_ocr_returns_worker_blocks_and_passes_image_on_stdin(base, monkeypatch):
    # 假识别进程：把收到的字节数当文字返回，证明照片经标准输入传入
    fake_worker(monkeypatch, "import sys,json;d=sys.stdin.buffer.read();print('日志');"
                             "print(json.dumps({'blocks':[{'text':str(len(d)),'box':[[0,0],[1,0],[1,1],[0,1]],'score':1}]}))")
    status, body = call(base + "/ocr", JPG)
    assert status == 200
    assert body["blocks"][0]["text"] == str(len(JPG))


def test_ocr_rejects_empty_and_non_image(base, monkeypatch):
    fake_worker(monkeypatch, "raise SystemExit('不应被调用')")
    assert call(base + "/ocr", b"")[0] == 400
    status, body = call(base + "/ocr", b"GIF89a....")
    assert status == 415 and "jpg" in body["error"]


def test_ocr_rejects_oversized(base, monkeypatch):
    monkeypatch.setattr(config, "MAX_BYTES", 10)
    assert call(base + "/ocr", PNG)[0] == 413


def test_worker_error_and_garbage_output(base, monkeypatch):
    fake_worker(monkeypatch, "import json;print(json.dumps({'error':'识别失败：坏图'}))")
    assert call(base + "/ocr", PNG) == (422, {"error": "识别失败：坏图"})
    fake_worker(monkeypatch, "print('not json')")
    assert call(base + "/ocr", PNG)[0] == 500


def test_worker_timeout(base, monkeypatch):
    monkeypatch.setattr(config, "WORKER_TIMEOUT", 1)
    fake_worker(monkeypatch, "import time;time.sleep(5)")
    assert call(base + "/ocr", PNG)[0] == 504


def test_requests_are_serialized(monkeypatch):
    """同一时间只跑一个识别子进程。"""
    fake_worker(monkeypatch, "import time,json;time.sleep(0.3);print(json.dumps({'blocks':[]}))")
    active, peak = [0], [0]
    real_run = server.subprocess.run

    def counting_run(*a, **k):
        active[0] += 1
        peak[0] = max(peak[0], active[0])
        try:
            return real_run(*a, **k)
        finally:
            active[0] -= 1

    monkeypatch.setattr(server.subprocess, "run", counting_run)
    threads = [threading.Thread(target=server.run_worker, args=(PNG,)) for _ in range(3)]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    assert peak[0] == 1


def test_real_engine_reads_printed_text():
    """装了识别库时，用真实模型识别一张合成的打印体图片（无识别库时跳过）。"""
    pytest.importorskip("rapidocr")
    from PIL import Image, ImageDraw, ImageFont
    from ocr import worker

    img = Image.new("RGB", (700, 120), "white")
    ImageDraw.Draw(img).text((20, 30), "HEK293-sgA   P2025-01", font=ImageFont.load_default(size=44), fill="black")
    buf = io.BytesIO()
    img.save(buf, "PNG")
    texts = " ".join(b["text"] for b in worker.recognize(buf.getvalue()))
    assert "HEK293" in texts and "P2025-01" in texts


def test_qr_mode_passes_flag_and_returns_texts(base, monkeypatch):
    # 假解码进程：收到 --qr 参数时返回二维码内容
    fake_worker(monkeypatch, "import sys,json;sys.stdin.buffer.read();"
                             "print(json.dumps({'texts':['http://x/q/ABCDEFG'] if '--qr' in sys.argv else []}))")
    status, body = call(base + "/qr", PNG)
    assert status == 200 and body["texts"] == ["http://x/q/ABCDEFG"]


def test_real_decoder_reads_generated_qr():
    """装了 OpenCV 与 segno 时，用真实解码器读一张生成的二维码图片（缺库时跳过）。"""
    pytest.importorskip("cv2")
    segno = pytest.importorskip("segno")
    from ocr import worker

    buf = io.BytesIO()
    segno.make("http://10.0.0.1:3000/q/ABCDEFG", error="m").save(buf, kind="png", scale=8, border=4)
    assert worker.decode_qr(buf.getvalue()) == ["http://10.0.0.1:3000/q/ABCDEFG"]


def test_real_decoder_reads_small_tilted_qr():
    """手机拍的小码（每格约 3 像素、斜拍、轻微模糊）：原先只用 OpenCV 认不出，加了 zxing 后能认出（缺库时跳过）。"""
    cv2 = pytest.importorskip("cv2")
    np = pytest.importorskip("numpy")
    segno = pytest.importorskip("segno")
    pytest.importorskip("zxingcpp")
    from ocr import worker

    url = "http://10.0.0.1:3000/q/ABCDEFG"
    mat = np.array([[0 if d else 255 for d in row] for row in segno.make(url, error="m").matrix_iter(scale=1, border=4)], np.uint8)
    qr = cv2.resize(mat, (100, 100), interpolation=cv2.INTER_AREA)
    canvas = np.full((400, 400), 170, np.uint8)
    canvas[150:250, 150:250] = qr
    src = np.float32([[0, 0], [400, 0], [400, 400], [0, 400]])
    dst = np.float32([[40, 0], [400, 40], [360, 400], [0, 360]])
    img = cv2.warpPerspective(canvas, cv2.getPerspectiveTransform(src, dst), (400, 400), borderValue=170)
    img = cv2.GaussianBlur(img, (0, 0), 1.0)
    ok, jpg = cv2.imencode(".jpg", img, [cv2.IMWRITE_JPEG_QUALITY, 85])
    assert worker.decode_qr(jpg.tobytes()) == [url]
