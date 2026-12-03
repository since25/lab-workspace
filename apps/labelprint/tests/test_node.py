# -*- coding: utf-8 -*-
"""远程打印节点：配置解析、客户端与 /api/print 转发（用本机假节点代替那台电脑）。"""
import json
import threading
from http.server import BaseHTTPRequestHandler, ThreadingHTTPServer

import pytest

from labelprint import app as app_module
from labelprint import config


class _FakeNode(BaseHTTPRequestHandler):
    received = []
    status = {}

    def log_message(self, *args):
        pass

    def _reply(self, code, obj):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(code)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def do_GET(self):
        if self.path == "/ping":
            return self._reply(200, {"ok": True, "version": "1.2.3"})
        if self.headers.get("X-Node-Token") != "t0ken":
            return self._reply(401, {"error": "口令不对"})
        self._reply(200, type(self).status)

    def do_POST(self):
        if self.headers.get("X-Node-Token") != "t0ken":
            return self._reply(401, {"error": "口令不对"})
        data = self.rfile.read(int(self.headers["Content-Length"]))
        type(self).received.append((self.path, data))
        self._reply(200, {"job": 7})


@pytest.fixture
def fake_node():
    _FakeNode.received = []
    _FakeNode.status = {"status": 0, "jobs": 0, "ready": True, "reason": "", "notes": ""}
    server = ThreadingHTTPServer(("127.0.0.1", 0), _FakeNode)
    threading.Thread(target=server.serve_forever, daemon=True).start()
    yield "http://127.0.0.1:%d" % server.server_address[1]
    server.shutdown()


@pytest.fixture
def client(tmp_path, monkeypatch):
    monkeypatch.setattr(app_module.config, "DB_PATH", str(tmp_path / "t.db"))
    application = app_module.create_app()
    application.config["TESTING"] = True
    return application.test_client()


def _extra(monkeypatch, url, token="t0ken"):
    monkeypatch.delenv("LABELPRINT_PRINTERS_JSON", raising=False)
    monkeypatch.setenv("LABELPRINT_EXTRA_PRINTERS_JSON", json.dumps([{
        "id": "zebra-a", "name": "Zebra A", "printer_name": "ZDesigner ZD888-203dpi ZPL",
        "node_url": url + "/", "node_token": token, "darkness": 28}]))


def test_extra_printers_are_appended_to_defaults(monkeypatch):
    _extra(monkeypatch, "http://10.0.0.9:9101")
    assert [p["id"] for p in config.configured_printers()] == ["brady-bbp12", "postek-c168", "zebra-a"]
    z = config.get_printer_config("zebra-a")
    assert z["command_set"] == "zpl" and z["profile"] == "zebra-30x15"
    assert z["node_url"] == "http://10.0.0.9:9101" and z["node_token"] == "t0ken"


def test_local_printers_have_no_node(monkeypatch):
    monkeypatch.delenv("LABELPRINT_EXTRA_PRINTERS_JSON", raising=False)
    monkeypatch.delenv("LABELPRINT_PRINTERS_JSON", raising=False)
    assert all("node_url" not in p for p in config.configured_printers())
    assert config.get_printer_config("POSTEK X")["command_set"] == "epl"
    assert config.get_printer_config("Brady X")["command_set"] == "tspl"


def test_print_goes_to_node_as_zpl_without_touching_local_queue(client, monkeypatch, fake_node):
    _extra(monkeypatch, fake_node)
    monkeypatch.setattr(app_module, "_printer_status", lambda *a: pytest.fail("不应查本机队列"))
    monkeypatch.setattr(app_module, "_send_raw", lambda *a: pytest.fail("不应发本机队列"))
    r = client.post("/api/print", json={"rows": [{"sample": "S1"}, {"sample": "S2"}, {"sample": "S3"}],
                                        "copies": 2, "layout": "two-up", "printer_id": "zebra-a"})
    assert r.status_code == 200, r.get_json()
    assert r.get_json()["sent"] == 6
    path, data = _FakeNode.received[0]
    assert path.startswith("/print?printer=ZDesigner+ZD888-203dpi+ZPL")
    assert data.count(b"^XA") == 2 and b"^PQ2^XZ" in data
    assert data.startswith(b"~SD28\r\n")  # 配置里的浓度随作业下发


def test_status_and_printers_list_come_from_node(client, monkeypatch, fake_node):
    _extra(monkeypatch, fake_node)
    _FakeNode.status = {"status": 16, "jobs": 1, "ready": False, "reason": "缺纸或缺标签", "notes": ""}
    monkeypatch.setattr(app_module, "_printer_status", lambda name=None: {"ready": True, "reason": "", "jobs": 0, "notes": ""})
    st = client.get("/api/status?printer_id=zebra-a").get_json()
    assert st["ready"] is False and st["reason"] == "缺纸或缺标签"
    listed = {p["id"]: p for p in client.get("/api/printers").get_json()["printers"]}
    assert listed["zebra-a"]["reason"] == "缺纸或缺标签"
    assert "node_token" not in listed["zebra-a"]
    r = client.post("/api/print", json={"rows": [{"sample": "S1"}], "layout": "two-up", "printer_id": "zebra-a"})
    assert r.status_code == 409 and "缺纸" in r.get_json()["error"]


def test_wrong_token_and_unreachable_node_give_chinese_errors(client, monkeypatch, fake_node):
    _extra(monkeypatch, fake_node, token="wrong")
    assert "口令不对" in client.get("/api/status?printer_id=zebra-a").get_json()["reason"]
    _extra(monkeypatch, "http://127.0.0.1:9")
    st = client.get("/api/status?printer_id=zebra-a").get_json()
    assert st["ready"] is False and "连不上打印节点" in st["reason"]


def test_preview_uses_zebra_media(client, monkeypatch):
    _extra(monkeypatch, "http://10.0.0.9:9101")
    r = client.post("/api/preview", json={"rows": [{"sample": "S1"}], "layout": "two-up", "printer_id": "zebra-a"})
    media = r.get_json()["media"]
    assert media["dpi"] == 203 and media["media_w"] == 496 and media["slot_width_mm"] == 30.0


def test_api_health_pings_remote_nodes(client, monkeypatch, fake_node):
    _extra(monkeypatch, fake_node)
    res = client.get("/api/health")
    assert res.status_code == 200
    data = res.get_json()
    assert data["status"] == "ok"
    assert len(data["nodes"]) == 1
    assert data["nodes"][0]["printer_key"] == "zebra-a"
    assert data["nodes"][0]["ok"] is True
    assert data["nodes"][0]["version"] == "1.2.3"
    assert isinstance(data["nodes"][0]["latency_ms"], int)

    _extra(monkeypatch, "http://127.0.0.1:9")
    bad = client.get("/api/health").get_json()
    assert bad["nodes"][0]["ok"] is False
    assert "连不上打印节点" in bad["nodes"][0]["error"]
