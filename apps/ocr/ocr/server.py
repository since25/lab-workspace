# -*- coding: utf-8 -*-
"""本机识别服务：只监听 127.0.0.1，由网页服务代理，浏览器不直接访问。

- GET  /health：{"status": "ok", "version": 提交号, "engine": 识别库能否导入}
- POST /ocr：请求体为图片原始字节（jpeg/png），返回 {"blocks": [...]}（见 ocr.worker）
- POST /qr：请求体同上，返回 {"texts": [二维码内容, ...]}
同一时间只识别一张，其余请求排队等待；照片只在内存和子进程标准输入里流转，不落盘。
"""
import json
import subprocess
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

from ocr import config

_lock = threading.Lock()
_engine_ok: bool | None = None


def engine_ok() -> bool:
    """识别库能否在子进程里导入（首次检查后缓存）；缺系统运行库时，健康检查能直接看出来。"""
    global _engine_ok
    if _engine_ok is None:
        try:
            r = subprocess.run([config.PYTHON, "-c", "import rapidocr, onnxruntime"], capture_output=True, timeout=120)
            _engine_ok = r.returncode == 0
        except (OSError, subprocess.TimeoutExpired):
            _engine_ok = False
    return _engine_ok


class OcrError(Exception):
    def __init__(self, status: int, message: str):
        super().__init__(message)
        self.status = status


def run_worker(data: bytes, mode: str = "ocr"):
    if not _lock.acquire(timeout=config.QUEUE_WAIT):
        raise OcrError(503, "识别排队超时，请稍后再试")
    cmd = config.WORKER_CMD + (["--qr"] if mode == "qr" else [])
    try:
        r = subprocess.run(cmd, input=data, capture_output=True, timeout=config.WORKER_TIMEOUT)
    except subprocess.TimeoutExpired:
        raise OcrError(504, "识别超时，请换一张更清晰的照片")
    finally:
        _lock.release()
    lines = [x for x in r.stdout.decode("utf-8", "replace").splitlines() if x.strip()]
    try:
        out = json.loads(lines[-1])
    except (IndexError, ValueError):
        raise OcrError(500, "识别进程没有返回结果")
    if "error" in out:
        raise OcrError(422, out["error"])
    return out.get("texts", []) if mode == "qr" else out.get("blocks", [])


def is_image(data: bytes) -> bool:
    return data.startswith(b"\xff\xd8\xff") or data.startswith(b"\x89PNG\r\n\x1a\n")


class Handler(BaseHTTPRequestHandler):
    def _send(self, status: int, body: dict):
        raw = json.dumps(body, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(raw)))
        self.end_headers()
        self.wfile.write(raw)

    def do_GET(self):
        if self.path != "/health":
            return self._send(404, {"error": "not found"})
        self._send(200, {"status": "ok", "version": config.VERSION, "engine": engine_ok()})

    def do_POST(self):
        if self.path not in ("/ocr", "/qr"):
            return self._send(404, {"error": "not found"})
        try:
            length = int(self.headers.get("Content-Length") or 0)
        except ValueError:
            length = 0
        if length <= 0:
            return self._send(400, {"error": "没有收到图片"})
        if length > config.MAX_BYTES:
            return self._send(413, {"error": "照片超过 10 MB"})
        data = self.rfile.read(length)
        if not is_image(data):
            return self._send(415, {"error": "只支持 jpg 或 png 照片"})
        try:
            if self.path == "/qr":
                self._send(200, {"texts": run_worker(data, "qr")})
            else:
                self._send(200, {"blocks": run_worker(data)})
        except OcrError as exc:
            self._send(exc.status, {"error": str(exc)})

    def log_message(self, fmt, *args):  # 不记录请求内容
        pass


def make_server(host=None, port=None) -> ThreadingHTTPServer:
    return ThreadingHTTPServer((host or config.HOST, config.PORT if port is None else port), Handler)


if __name__ == "__main__":
    srv = make_server()
    print(f"识别服务启动：{config.HOST}:{config.PORT}（版本 {config.VERSION}）", flush=True)
    srv.serve_forever()
