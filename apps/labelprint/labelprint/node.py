# -*- coding: utf-8 -*-
"""远程打印节点客户端：打印机接在局域网另一台电脑上时，作业经它的打印节点转交。

节点程序见 apps/labelprint/node/label-node.ps1：
  GET  {node_url}/status?printer=<队列名>          -> 与 printer.status() 同结构的 JSON
  POST {node_url}/print?printer=<队列名>&doc=<名>  -> 请求体为打印机指令原始字节，返回 {"job": id}
两者都要带请求头 X-Node-Token。只用标准库，不新增依赖。
"""
import json
import time
import urllib.error
import urllib.parse
import urllib.request


class NodeError(RuntimeError):
    pass


def _call(cfg: dict, method: str, path: str, params: dict, body: bytes | None, timeout: float) -> dict:
    url = "%s%s?%s" % (cfg["node_url"], path, urllib.parse.urlencode(params))
    req = urllib.request.Request(url, data=body, method=method)
    req.add_header("X-Node-Token", cfg.get("node_token", ""))
    if body is not None:
        req.add_header("Content-Type", "application/octet-stream")
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            return json.loads(resp.read().decode("utf-8-sig") or "{}")
    except urllib.error.HTTPError as exc:
        try:
            msg = json.loads(exc.read().decode("utf-8-sig")).get("error") or str(exc)
        except Exception:
            msg = str(exc)
        raise NodeError("打印节点返回错误：%s" % msg) from exc
    except (urllib.error.URLError, OSError, ValueError) as exc:
        reason = getattr(exc, "reason", exc)
        raise NodeError("连不上打印节点 %s（%s），请确认那台电脑已开机" % (cfg["node_url"], reason)) from exc


def status(cfg: dict, timeout: float = 3) -> dict:
    data = _call(cfg, "GET", "/status", {"printer": cfg["printer_name"]}, None, timeout)
    return {
        "status": data.get("status", 0),
        "jobs": int(data.get("jobs") or 0),
        "ready": bool(data.get("ready")),
        "reason": str(data.get("reason") or ""),
        "notes": str(data.get("notes") or ""),
    }


def send_raw(cfg: dict, data: bytes, doc_name: str, timeout: float = 5) -> int:
    result = _call(cfg, "POST", "/print", {"printer": cfg["printer_name"], "doc": doc_name}, data, timeout)
    return int(result.get("job") or 0)


def ping(cfg: dict, timeout: float = 2.0) -> dict:
    """探测局域网打印节点 /ping，返回可达性、耗时（ms）和版本号。"""
    url = "%s/ping" % cfg["node_url"]
    req = urllib.request.Request(url, method="GET")
    t0 = time.monotonic()
    try:
        with urllib.request.urlopen(req, timeout=timeout) as resp:
            data = json.loads(resp.read().decode("utf-8-sig") or "{}")
        ms = round((time.monotonic() - t0) * 1000)
        return {
            "ok": bool(data.get("ok", True)),
            "version": str(data.get("version") or ""),
            "latency_ms": ms,
            "error": "",
        }
    except (urllib.error.URLError, OSError, ValueError) as exc:
        ms = round((time.monotonic() - t0) * 1000)
        reason = getattr(exc, "reason", exc)
        return {
            "ok": False,
            "version": "",
            "latency_ms": ms,
            "error": "连不上打印节点 %s（%s）" % (cfg["node_url"], reason),
        }
