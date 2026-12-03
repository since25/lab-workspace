# 2026-12-03 局域网标签打印节点：接入另一台电脑上的 Zebra ZD888

## What was done

用户希望把局域网里其他电脑连着的标签打印机也接进来。定下的方案是：主机 windows-wg 继续统一出图，节点电脑只负责把指令转交给本机打印机。字体、模板只在主机上保留一份，节点电脑不需要装依赖。

- **标签服务**（`apps/labelprint/labelprint/`）
  - 新增 `zpl.py`：把位图编码成 ZPL 的 `^GFA` 图形。每个作业都带上浓度 `~SD30` 和速度 `^PR1`；另有 `calibrate_job()`（`~JC`）用于校准。
  - `profiles.py` 新增介质 `zebra-30x15`：203 dpi，一排两张 30×15 mm，整幅 496×120 点。
  - `render.py`：分辨率不是 300 dpi 时，字号、间距和二维码按比例换算，打出来的物理尺寸不变；203 dpi 下字段文字改用粗体。300 dpi 的走原来的路径，Brady 和 POSTEK 的输出逐字节不变。
  - `config.py`：
    - 新增配置项 `LABELPRINT_EXTRA_PRINTERS_JSON`，里面的打印机追加在本机打印机之后；
    - 每台打印机可填 `node_url`、`node_token`、`darkness`、`speed`；
    - 名称里含 zebra 或 zdesigner 时自动识别为 ZPL；
    - 配置解析合并成一个 `_normalize()` 函数。
  - 新增 `node.py`：节点客户端，只用标准库，查状态超时 3 秒、送出超时 5 秒，出错时给中文提示。
  - `app.py`：查状态、打印机列表、送打印和送出后复查，遇到填了 `node_url` 的打印机都改走节点；作业生成统一交给 `_build_job()`。`/api/printers` 不会返回口令。
- **节点程序**（`apps/labelprint/node/`）
  - `label-node.ps1`：PowerShell 5.1 + .NET HttpListener，监听 9101 端口；通过 P/Invoke 调用 winspool 发 RAW 作业，并读取打印机状态。只接受带口令、且来源在允许列表里的请求。
  - `install-node.ps1`：可重复运行。安装内容包括：受保护的 `C:\ProgramData\LabLabelNode` 目录、以 SYSTEM 身份开机自启的计划任务 `LabLabelNode`、只对允许地址开放的防火墙规则 `LabLabelNode-In`，最后用 `/ping` 自检。
  - 两份脚本都按项目惯例保存为 UTF-8 带 BOM、LF 换行。
- **已在节点电脑 DESKTOP-HRM4J3A（10.129.2.216，Windows 11 家庭版，Zebra ZD888-203dpi ZPL，USB001）上完成的现场操作**：
  1. 用户在这台电脑上运行了临时页面提供的脚本，开启了 OpenSSH（版本与 windows-wg 相同，经局域网拷过去安装）并登记了维护用的钥匙。22 端口只放行 10.129.2.125 和 10.129.2.154。第一次服务没起来，原因是主机钥匙文件的权限里带了当前账号，修复后正常。
  2. 经用户同意，清掉了 Zebra 队列里从 11/26 起卡住的 10 个 BarTender 作业。这个队列原本处于「待删除」状态，重启打印服务后被系统删掉了，随后用原名、原驱动和原端口重建。
  3. 安装了节点程序，允许 10.129.2.154（windows-wg）和 10.129.2.125（维护用的 Mac）访问。
  4. 用 `~JC` 校准后打了带边框的测试标签，位置对齐。浓度做了两轮实物对比，最终由用户选定「浓度 30 + 速度 1 + 字段粗体」。
- **文档**：`docs/label-print.md` 新增 5.1 节「局域网打印节点」，`docs/deployment.md` 增加配置说明，`README.md` 的目录说明也一并更新。

## Testing

- 标签服务的 pytest 在本机（macOS）运行，169 条全部通过，其中新增 16 条：
  - ZPL 结构、黑白极性、份数、浓度和速度、参数校验；
  - 203 dpi 下双列尺寸、列间隙全白、二维码每格点数、只有低于 300 dpi 才对字段用粗体；
  - 配置合并与 ZPL 识别；
  - 用本机假节点验证：作业发到节点而不是本机队列、状态取自节点、口令错误和节点连不上都给中文提示、预览使用 Zebra 介质。
- 回归：用 HEAD 版和本版的 `render.py`，对同一批行数据在 Brady、POSTEK 各模板下出图，哈希完全一致。
- 实机（节点电脑）：
  - 从 Mac 和 windows-wg 访问 `/ping`、`/status` 都正常，读到打印机就绪；
  - 不带口令返回 401，打印队列名写错时返回中文错误；
  - 经节点送出的 `~JC` 和测试 ZPL 都进了队列并出纸，用户看过实物照片后确认位置和浓度。
- 未验证：
  - 主机还没部署，所以「工作台网页 → windows-wg 标签服务 → 节点」这条完整链路没有实际跑过；
  - 节点电脑重启后能否自动拉起节点程序，没有实际重启验证（计划任务按开机触发配置）；
  - 贴管小码贴在 EP 管上能否扫出，没有用实物测过。

## Notes

- Changed files：
  - `apps/labelprint/labelprint/{app.py,config.py,profiles.py,render.py}`；
  - 新增 `db/migrations/023_zebra_node_printer.sql`、`apps/labelprint/labelprint/{zpl.py,node.py}`、`apps/labelprint/node/{label-node.ps1,install-node.ps1}`、`apps/labelprint/tests/{test_zpl.py,test_node.py}`；
  - `docs/label-print.md`、`docs/deployment.md`、`README.md`；
  - 本日志。
- 部署时需要做：
  1. 在 windows-wg 的 `C:\lab-workspace\config\lab.env` 追加一行 `LABELPRINT_EXTRA_PRINTERS_JSON`，写入节点地址 `http://10.129.2.216:9101` 和口令。口令不进 Git，安装时从维护电脑上的会话临时目录取；
  2. 重启 `LabWorkspace-LabelPrint`；
  3. 网页打印机目录由迁移 `023_zebra_node_printer.sql` 自动加一台 `zebra-zd888`（显示名「Zebra ZD888」，非默认），`install.ps1` 会执行；配置里的 `id` 须同为 `zebra-zd888`。

  没有新增依赖。
- 安全面：
  - 节点电脑新开了 22 端口（SSH）和 9101 端口（节点程序），防火墙都只放行 windows-wg 和维护用的 Mac；
  - 维护结束后，可以从 `LabNode-SSH-In` 和节点 `config.json` / `LabLabelNode-In` 里删掉 Mac 的地址，SSH 也可以停掉（`Stop-Service sshd; Set-Service sshd -StartupType Disabled`）。
- 节点电脑上的 Zebra 队列是重建过的，驱动里的个人设置已恢复成默认。BarTender 打印的效果需要那台电脑的使用者确认。
- Rollback：
  - 代码回退本次提交即可。主机没配 `LABELPRINT_EXTRA_PRINTERS_JSON` 时，行为与原来完全一致；
  - 节点电脑上卸载节点的方法见 `docs/label-print.md` 5.1 节。
