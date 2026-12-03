-- 023_zebra_node_printer.sql: 接入局域网打印节点上的 Zebra ZD888（ZPL，203 dpi，一排两张 30×15 mm）
-- 实际地址与口令在 lab.env 的 LABELPRINT_EXTRA_PRINTERS_JSON（id 与这里的 printer_key 一致），见 docs/label-print.md 5.1 节
INSERT INTO label_printers (printer_key, name, enabled, is_default)
VALUES ('zebra-zd888', 'Zebra ZD888', true, false)
ON CONFLICT (printer_key) DO NOTHING;
