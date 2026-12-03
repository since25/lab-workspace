# -*- coding: utf-8 -*-
"""识别服务配置。"""
import os
import sys

HOST = os.environ.get("OCR_HOST", "127.0.0.1")
PORT = int(os.environ.get("OCR_PORT", "8002"))
MAX_BYTES = 10 * 1024 * 1024   # 单张照片上限（网页端已缩小：识字长边约 1600 像素、拍二维码约 3200 像素，正常远小于此）
WORKER_TIMEOUT = 90            # 单张识别最长秒数，超时结束子进程
QUEUE_WAIT = 120               # 排队等待上一张识别完成的最长秒数
# 每张照片起一个子进程识别、识别完即退出：模型与推理占用约 0.5 GB，用完就还给系统，
# 识别出错也不拖垮常驻服务。测试里会替换成假的识别命令。
PYTHON = sys.executable
WORKER_CMD = [PYTHON, "-m", "ocr.worker"]

_PROJECT_ROOT = os.path.dirname(os.path.dirname(os.path.abspath(__file__)))


def _read_version():
    """与工作台共用安装包里的 app\\VERSION（提交号）；开发环境没有该文件时为 dev。"""
    try:
        with open(os.path.join(os.path.dirname(_PROJECT_ROOT), "VERSION"), encoding="utf-8") as f:
            return f.read().strip() or "dev"
    except OSError:
        return "dev"


VERSION = _read_version()
