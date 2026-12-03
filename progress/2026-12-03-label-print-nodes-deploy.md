# 2026-12-03 局域网标签打印节点（Zebra ZD888）部署到 windows-wg（9bb59fb）

## What was done

- 把分支 `claude/lan-label-printer-nodes-e784a6` 合并进 main，合并后为 `9bb59fb`，改动内容见 `2026-12-03-label-print-nodes.md`。经用户确认后推送到 GitHub，连同 main 上原本只存在本机的 22 个提交一起推了上去。
- 部署到 windows-wg：线上 `f6ef865` → `9bb59fb`（服务器时间 2026-12-03 15:17–15:19）。
  - 升级前手动备份 `E:\lab-workspace\backups\lab_workspace_20261203_1517.dump`（392,729 字节），安装脚本另外备份了 `labelprint_20261203_1518.db`。
  - 旧包另存为 `incoming\app.prev-zebra-f6ef865.zip`（SHA256 前 16 位 `847532699f0bebff`）和 `deploy.prev-zebra-f6ef865`。
- 上传 app.zip（SHA256 前 16 位 `62282da2393d75e0`，两端一致）和部署脚本；运行环境没变，没有传 runtime。
- 用一次性 SYSTEM 任务 `LabWorkspace-DeployZebra` 执行 install.ps1（日志 `E:\lab-workspace\logs\install_zebra.log`，约 1 分钟）。安装时执行了迁移 `023_zebra_node_printer.sql`，在 `label_printers` 里加了 `zebra-zd888`「Zebra ZD888」，不是默认打印机。临时任务和脚本都已删除。
- 在 `C:\lab-workspace\config\lab.env` 追加 `LABELPRINT_EXTRA_PRINTERS_JSON`：id 为 `zebra-zd888`，节点地址 `http://10.129.2.216:9101`，外加口令。口令通过上传的临时脚本写入，没有在屏幕上显示，脚本已删除。修改前的原文件另存为 `lab.env.prev-zebra`。
- 开发机打包时，第一次运行被 Next.js 的已知安全漏洞提示中断，没有产出安装包；重跑后成功。这个漏洞本身还没处理。

## Testing

- `remote-check.sh 9bb59fb` 全部通过，只有 1 项是以前就有的提示（web.log 里含 error 的行数）。安装日志显示网页、标签打印、识别服务的版本都是 `9bb59fb`。
- 在服务器上查标签服务：
  - `/api/printers` 列出 brady、postek、zebra 三台，返回内容里没有口令字段；
  - `/api/media?printer_id=zebra-zd888` 返回 203 dpi、62.1×15.0 mm、`zebra-30x15`。
- 第一次查 Zebra 状态超时。原因是节点电脑（笔记本）睡着了：电源方案为「平衡」，插电 5 分钟、用电池 3 分钟就会睡眠。现场唤醒后，`/api/status?printer_id=zebra-zd888` 返回 ready。
- 在服务器上调用标签服务 `/api/print`（qr-name 模板，一排两张，大码加小码），返回「已送出 2 张」。节点日志记录了作业 8，来源 10.129.2.154，说明「主机 → 节点 → Zebra」整条链路是通的。
- 未验证：
  - 登录网页后在「标签打印」页选 Zebra 打印，没有实际操作过（网页到标签服务这一段代码没改）；
  - 节点电脑重启后节点程序能否自动启动，没有实测。

## Notes

- Changed files：本日志；仓库外的 `../myserver/windows-wg.md`。
- 遗留问题：节点电脑会睡眠，睡眠期间这台 Zebra 打不了，网页会提示「连不上打印节点…请确认那台电脑已开机」。是否改成插电时不睡眠，等用户决定。
- Rollback：
  1. 用 `app.prev-zebra-f6ef865.zip` 覆盖 `incoming\app.zip`，用 `deploy.prev-zebra-f6ef865` 覆盖 `incoming\deploy\`，再重跑 install.ps1，即回到 `f6ef865`。
  2. 用 `lab.env.prev-zebra` 恢复配置，或者删掉 `LABELPRINT_EXTRA_PRINTERS_JSON` 那一行。
  3. 迁移 023 只新增了一条打印机记录，回退后在网页「管理 → 打印机」里停用即可。
