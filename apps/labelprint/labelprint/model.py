# -*- coding: utf-8 -*-
"""标签数据行。"""
from dataclasses import dataclass


@dataclass
class LabelRow:
    """一行样品数据，对应一张标签。"""
    sample: str            # 样品名称
    conc: str = ""         # 浓度(ng/uL)
    ratio: str = ""        # 260/280
    note: str = ""         # 备注
    qr: str = ""           # 二维码内容（仅「二维码 + 名称」模板使用，如盒子页网址）

    def is_empty(self) -> bool:
        """样品名为空即视为空行，不出标签。"""
        return not self.sample.strip()
