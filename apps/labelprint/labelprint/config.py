# -*- coding: utf-8 -*-
"""集中配置。"""
import os

HOST = os.environ.get("LABELPRINT_HOST", "127.0.0.1")
PORT = int(os.environ.get("LABELPRINT_PORT", "8080"))
# 数据库放在包目录（labelprint\）外面的 data\ 子目录下，不能放包目录里面：
# 升级时整个代码目录会被替换，如果数据库文件混在包目录里，容易被连同旧代码
# 一起删掉/覆盖，打印历史就没了。data\ 目录与代码分离，升级时只要不动 data\
# 就不会丢数据。线上由 run-labelprint.ps1 设置 LABELPRINT_DB 指向
# C:\labelprint\data\labelprint.db（代码在 C:\lab-workspace\app\labelprint，
# 每次安装都会被整体替换，不能用下面的默认路径）。
_PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))
DB_PATH = os.environ.get("LABELPRINT_DB", os.path.join(_PROJECT_ROOT, "data", "labelprint.db"))


def _read_version():
    """与工作台共用安装包里的 app\VERSION（提交号）；开发环境没有该文件时为 dev。"""
    try:
        with open(os.path.join(os.path.dirname(_PROJECT_ROOT), "VERSION"), encoding="utf-8") as f:
            return f.read().strip() or "dev"
    except OSError:
        return "dev"


VERSION = _read_version()
MAX_ROWS = 500          # 单次提交行数上限，防止误传大表
MAX_COPIES = 20         # 单个样品份数上限
INVERT = False          # TSPL 位图是否反相；若实物验证发现黑白颠倒，改这里即可，无需改代码

# 多打印机目录保存设备标识、展示名、Windows 打印队列名、指令集及介质 profile。
# 内置支持 Brady BBP12（TSPL）与 POSTEK C168/300s（EPL）；Zebra（ZPL）按名称识别或显式写 command_set。
DEFAULT_PRINTERS = [
    {
        "id": "brady-bbp12",
        "name": "Brady BBP12",
        "printer_name": "Brady BBP12",
        "command_set": "tspl",
        "profile": "brady-30x15",
    },
    {
        "id": "postek-c168",
        "name": "POSTEK C168/300s",
        "printer_name": "POSTEK C168/300s",
        "command_set": "epl",
        "profile": "postek-30x20",
    },
]


# 模拟打印机（docs/lab-qr-codes.md 第 10 节验收用）：打印机标识填 simulate 即可，不需要改 LABELPRINT_PRINTERS_JSON。
# 与真打印机走同一套排版出图，但不发给硬件，把标签图片原样返回给网页显示，可直接用手机扫屏幕上的二维码。
SIMULATE_ID = "simulate"


# 指令集 -> 默认介质 profile；不写 command_set 时按名称猜：含 postek 为 EPL，含 zebra/zdesigner 为 ZPL，其余 TSPL。
_DEFAULT_PROFILE = {"tspl": "brady-30x15", "epl": "postek-30x20", "zpl": "zebra-30x15"}


def _guess_command_set(*names):
    text = " ".join(names).lower()
    if "postek" in text:
        return "epl"
    if "zebra" in text or "zdesigner" in text:
        return "zpl"
    return "tspl"


def _normalize(item):
    """把一条配置（字符串或字典）整理成统一字典；无效返回 None。

    node_url / node_token：打印机接在局域网另一台电脑上时填写，作业经该电脑的
    打印节点（apps/labelprint/node）转交给它本机的 printer_name 队列。
    """
    if isinstance(item, str) and item.strip():
        item = {"id": item.strip()}
    if not isinstance(item, dict):
        return None
    ident = str(item.get("id", "")).strip()
    name = str(item.get("name", ident)).strip()
    printer_name = str(item.get("printer_name", name)).strip()
    if not (ident and name and printer_name):
        return None
    cs = str(item.get("command_set", "")).strip().lower() or _guess_command_set(ident, printer_name)
    prof = str(item.get("profile", "")).strip() or _DEFAULT_PROFILE.get(cs, "brady-30x15")
    out = {"id": ident, "name": name, "printer_name": printer_name, "command_set": cs, "profile": prof}
    for key in ("darkness", "speed"):  # 只对 ZPL 打印机生效，不写用 zpl.py 的默认值
        value = item.get(key)
        if isinstance(value, int) and not isinstance(value, bool):
            out[key] = value
    node_url = str(item.get("node_url", "")).strip().rstrip("/")
    if node_url:
        out["node_url"] = node_url
        out["node_token"] = str(item.get("node_token", "")).strip()
    return out


def _parse_list(raw):
    if not raw.strip():
        return None
    try:
        value = __import__("json").loads(raw)
    except Exception:
        return None
    if not isinstance(value, list):
        return None
    return [p for p in (_normalize(i) for i in value) if p]


def configured_printers():
    """本机打印机（LABELPRINT_PRINTERS_JSON，缺省为内置两台）+ 远程节点打印机（LABELPRINT_EXTRA_PRINTERS_JSON）。"""
    base = _parse_list(os.environ.get("LABELPRINT_PRINTERS_JSON", "")) or DEFAULT_PRINTERS
    extra = _parse_list(os.environ.get("LABELPRINT_EXTRA_PRINTERS_JSON", "")) or []
    ids = {p["id"] for p in base}
    return list(base) + [p for p in extra if p["id"] not in ids]


def get_printer_config(printer_id: str | None) -> dict:
    """根据传入的 printer_id 或队列名查找配置字典，未匹配时根据名称或回退首台。"""
    ident = (printer_id or "").strip()
    printers = configured_printers()
    if ident:
        for p in printers:
            if p["id"] == ident or p["printer_name"] == ident:
                return p
        return _normalize(ident)
    return printers[0] if printers else DEFAULT_PRINTERS[0]
