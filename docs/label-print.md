# 标签打印

## 1. 能力范围

工作台「标签打印」把三类记录按模板排成双列标签纸，经服务端代理交给本机标签打印服务（代码在 `apps/labelprint/`，Python）出纸。浏览器不直接访问 8080。

| 来源 | 取数 | 可打印字段 | 归属规则 |
|---|---|---|---|
| 部门物料 | `material_items` | 名称、物料编码、规格型号、品牌、部门、单位 | 按 `MATERIAL_DISPLAY_DEPARTMENTS_JSON` 展示部门 |
| 冰箱样品 | `freezer_samples`（仅 `stored`） | 样品信息、项目号、样品类型、位置、存入日期、备注 | 普通成员只看自己的；管理员或「冰箱总览」看全部；可选「二维码 + 文字」模板 |
| 冰箱盒子 | `freezer_containers` | 盒子名、位置（短写，如「-80 1号 · 2层 · 3架 · 3-2」） | 只能打自己的盒子，管理员可打公共盒；只用「二维码 + 文字」模板，二维码内容为 `<LAB_PUBLIC_URL>/q/<短码>`（2026-12 起；此前打出的 `/f/b/<盒子编号>` 继续有效） |
| 固定资产 | `fixed_assets` | 资产名称、资产编号、规格型号、存放地点、使用人、使用部门 | 按 `ASSET_DISPLAY_DEPARTMENTS_JSON` 展示部门 |
| 细胞冻存 | `cell_inventory`（在库） | 细胞名称、代次、冻存日期、位置、冻存人、密度、来源、冻存液、管数、备注 | 全体在库细胞可见；支持按在库管数（每管一张）倍增打印；可选「二维码 + 文字」模板（同一批共用一张码） |
| 自定义批次 | `label_custom_batches` / `label_custom_items` | 表格列名动态字段（所选标题列保存为首列） | 普通成员看自己的批次；管理员可看全部批次 |

自定义批次支持 `.xlsx`（可选工作表）、`.csv`（自动识别 UTF-8 / GBK / GB18030）、`.tsv` / `.txt`，也可直接粘贴 Excel / WPS 表格。文本按前 5 个非空行识别制表符、逗号或分号，粘贴优先制表符；文件或文本最多 20 MB，单批次最多 500 行。

导入先预览、不写库：前 10 行中，首个非空格数至少为 2、达到最宽行非空格数的 60%、且非空格均非数字或日期的行作为表头；没有则用首行，单列表取首个非空行。标题列按「名称、品名、样品、样本、细胞、name、title、编号、code」顺序匹配，否则取首个有数据的列。日期单元格统一为 `YYYY-MM-DD`，数字保留 12 位有效数字，布尔值转为「是 / 否」，文本去首尾空格；去全空列，空列名补「列N」，重名列加 `_N`。预览前 10 行，可调整工作表、表头行、标题列、列名、保留列与批次名；确认后才保存，跳过所选列全空的行，空标题补「样本-N」。

可见性按账号控制：`users.label_print_enabled`（与「冰箱总览」同一模型），管理员在「账号管理」勾选或关闭；关掉只影响入口与接口，不影响登录。

## 2. 纸张与画布

- 画布固定 703 × 178 点，对应 Brady BBP12 的 59.5 × 15.1 mm @300 dpi 双列标签纸；
- 一格 351 点宽（29.75 mm），两格之间留 1 点缝；格内四周留白：左右 15 点（约 1.27 mm）、上下 14 点；
- 一次提交按选择顺序两两配对：第 1 条落左列、第 2 条落右列；奇数最后一条只打左列、右列留空；
- 换纸张或换打印机时，需要同时校准 `SLOT_W`、`TWO_UP_GAP`、`SLOT_MARGIN_X`、`LABEL_W/H`。

尺寸由标签服务统一给出（`/api/media` → `MEDIA`），工作台只展示、不另写一份：模板选项标注「30 × 15 mm」，预览把位图套在一个固定外框里，外框左上标整张 `59.5 × 15.1 mm`、右下标单格 `30 × 15 mm`，中间虚线示意双列裁切。所有模板的预览外框尺寸完全一致，字号不同不会让人觉得打出来的纸不一样大。

## 3. 内置模板

模板只改字号与是否排字段，不改纸张；名称超宽时按 2 点步长自动缩字号，不换行。

| 模板 | 名称字号 | 字段字号 | 说明 |
|---|---|---|---|
| `name-detail` 名称 + 字段 | 34（最窄缩到 18） | 20（缩到 13） | 默认；第一个选中字段做大字标题 |
| `uniform` 等宽全字段 | 22（缩到 16） | 22（缩到 13） | 名称与字段同字号，信息密度高 |
| `name-only` 仅名称 | 46（缩到 24） | 不排字段 | 货架、抽屉、柜门 |
| `qr-name` 二维码 + 文字 | 30（缩到 14） | 18（缩到 12） | 冰箱盒子、冰箱样品、细胞冻存，以及空白码、新建冻存标签、手机重打（`lab-qr-codes.md`）；左侧二维码：盒子码占满格高（Brady 纸约 12.3 mm 见方、每模块约 0.42 mm），其余贴管子的码用小码（行数据带 `qr_small: true`，每模块固定 3 点约 0.25 mm，常见网址约 7.4 mm 见方）；纠错 M 级，靠格内留白当静区，右侧第一个字段大字、其余只打值。每条记录取一张码（已有就用原来那张）。不开放自定义模板 |

排版规则（2026-10-23 重做）：

- 名称最多 3 行、每条字段最多 2 行；拉丁字母/数字连写（`0.2ml`、`PCR`、`SFPES013122SI`）当作一个整体，只在中英文交界或空格处断行，不会把 `PCR` 拆成 `PC` / `R`；
- 两行能排下时优先用大字换行，而不是把字号缩到很小；只有排不下才逐档缩字号，缩到下限仍超出再截断字段；
- 内容整体在格内**垂直居中**，短名称不会贴在上边、下面空一大片；
- 同一行数下会挑左右更接近的断点，避免「……试剂 / 盒」这种孤字尾。

所以「同一张标签在不同模板下大小不同」是字号差异，不是纸张差异。字段顺序按勾选顺序，第一个字段永远是标题。

### 自定义模板（2026-10-23，TASK-90）

管理员在「管理 → 标签模板」选好来源，从内置模板「复制并编辑」，可调：名称字号（12–72 点）、字段字号（10–48 点）、行距（字段行之间 0–20 点，内置为 2）、字段勾选与顺序（上移/下移）、每个字段的前缀（原样打印，留空只打值；标题不加前缀）。编辑页用该来源前 4 条记录（可按关键字换一批）预览，外框与打印页一致，满意后保存。

- 模板存 `label_templates`，绑定一个来源；打印页切到该来源后出现在模板选项里（标「自定义」），选中后字段与顺序由模板决定、复选框变灰。所有开通标签打印的账号都能选用，只有管理员能编辑。
- 渲染仍由标签服务完成：工作台传「基于的内置模板 + `style`」，标签服务 `render.custom_style()` 套用字号与行距，自动缩字号的下限取内置下限与设定值的较小者；不传 `style` 时内置三套输出与改动前逐字节一致。
- 打印记录 `label_print_jobs.template_id` 记录所用模板；删除模板只是隐藏。

### 本次微调与模板对齐（2026-10-24）

所有开通标签打印的用户，在首次预览后可调整名称字号、字段字号（每次增减 2 点）和各自的左 / 中 / 右对齐。修改后约 400 ms 自动重新预览；新预览成功前不能确认打印。预览与打印携带相同的 `style_override`，仅作用于当前页面；切换来源或模板会重置，「恢复默认」恢复所选模板的样式。仅名称模板禁用字段字号和字段对齐。

管理员可在打印页将当前效果「存为新模板」，输入名称后保存并选用；内置模板沿用当前选中字段的顺序，自定义模板保留原字段与前缀。管理页也可直接设置名称对齐、字段对齐，草稿预览和保存均生效。

自定义批次来源也可建模板，字段按列名匹配，使用最新可见批次的表头和前 4 条记录编辑、预览；没有批次时需先在打印页上传。模板允许最多 30 个不同的非空列名，每个不超过 60 字；用于其他批次时，缺少的列按空值跳过，全部字段为空仍报错。已有模板的列名即使不在最新批次中，编辑时也会保留。

数据库新增迁移 `019_label_template_align.sql`，两项对齐默认 `left`。内置模板未微调或恢复默认时不发送 `style`；自定义模板及有覆盖的请求发送完整样式，打印审计记录实际使用的样式。迁移随安装包由 `install.ps1` 自动执行；工作台与标签服务同包同版本发布，对齐参数两端同时生效。

## 4. 打印流程

1. 页面选来源、勾选记录（跨页保留）、选模板与字段、填份数（1–20）；
2. 预览：服务端用同一套渲染参数生成 703×178 位图，页面只是显示；预览后可微调字号与对齐，仅作用于本次打印，管理员可存为新模板（见上节）；
3. 提交：工作台写入 `label_print_jobs`（`template` 记 `来源:模板`），再带 `layout:"two-up"`、`template`、`printer_id`、`copies` 调标签服务；
4. 标签服务把位图转 TSPL，RAW 提交到对应 Windows 打印队列；接口只保证「作业已送出」，是否出纸以现场为准。

## 5. 打印机

`label_printers` 是全局设备目录，工作台管理员维护显示名、启停和默认设备；实际队列名由标签服务的 `LABELPRINT_PRINTERS_JSON` 决定。当前线上只有 Brady BBP12。POSTEK C168/300s 需要单独的 EPL 输出后端，见 TASK-91 与 `docs/label-print-postek-epl.md`。

接在**局域网其他电脑**上的打印机（如 Zebra）经「打印节点」转交，配置在 `LABELPRINT_EXTRA_PRINTERS_JSON`，见下一节。

## 5.1 局域网打印节点（2026-12-03）

主机 windows-wg 仍负责全部排版出图并生成打印机指令；节点电脑只把收到的指令原样交给它本机的打印队列（RAW），所以字体、模板、二维码在所有打印机上一致，节点电脑不装 Python、字体或任何依赖。

```
浏览器 → 工作台 3000 → 标签服务 8080（出图 + TSPL/EPL/ZPL）─┬→ 本机 USB 队列（Brady、POSTEK）
                                                          └→ http://<节点>:9101 → 节点本机队列（Zebra）
```

| 项目 | 说明 |
|---|---|
| 节点程序 | `apps/labelprint/node/label-node.ps1`：系统自带 PowerShell 5.1 + .NET，监听 9101。`GET /ping`（不需口令）、`GET /status?printer=<队列名>`、`POST /print?printer=<队列名>&doc=<名>`（请求体为指令原始字节，上限 5 MB）；状态判断与 `printer.py` 同一套（阻断性故障才算未就绪） |
| 安全 | 除 `/ping` 外须带请求头 `X-Node-Token`；来源地址须在节点 `config.json` 的 `allow` 列表里，防火墙规则 `LabLabelNode-In` 也只对这些地址开放 9101 |
| 安装 | `install-node.ps1 -Token <口令> -Allow <windows-wg 地址>[,<维护用地址>]`（管理员，可重复运行）：程序与配置放 `C:\ProgramData\LabLabelNode`（只许 SYSTEM 与管理员组访问，口令只存这里），计划任务 `LabLabelNode` 以 SYSTEM 开机自启、异常退出 1 分钟后重启，最后自检 `/ping` |
| 日志 | 节点 `C:\ProgramData\LabLabelNode\node.log`（超过 1 MB 轮换一份） |
| 主机配置 | `lab.env` 加一行 `LABELPRINT_EXTRA_PRINTERS_JSON`（追加在本机打印机之后，不影响 Brady/POSTEK 默认配置），改完重启计划任务 `LabWorkspace-LabelPrint`；再在网页「管理 → 打印机」新增同名 `printer_key` |
| 节点离线 | 页面显示「连不上打印节点 …，请确认那台电脑已开机」，不会提交；查状态超时 3 秒、送出超时 5 秒 |

`LABELPRINT_EXTRA_PRINTERS_JSON` 示例（口令为占位）：

```
LABELPRINT_EXTRA_PRINTERS_JSON=[{"id":"zebra-zd888","name":"Zebra ZD888","printer_name":"ZDesigner ZD888-203dpi ZPL","node_url":"http://10.129.2.216:9101","node_token":"<口令>"}]
```

- 名称含 `zebra` / `zdesigner` 时自动按 ZPL（`command_set: "zpl"`、`profile: "zebra-30x15"`）；也可显式写。
- `darkness`（0–30）、`speed`（英寸/秒，1–6）可按打印机单独写，不写用默认浓度 30、速度 1。
- 第一台（DESKTOP-HRM4J3A 上的 ZD888）的网页目录项由迁移 `023_zebra_node_printer.sql` 加入，`printer_key` 为 `zebra-zd888`。

**Zebra ZD888（203 dpi，ZPL）**：介质 `zebra-30x15`，一排两张 30 × 15 mm，整幅 496 × 120 点（单格 240 点、列间隙 16 点、四周留白 10 点 ≈ 1.25 mm）。模板字号、间距与二维码都以 300 dpi 点数定义，渲染时按 dpi 等比换算，物理尺寸与 Brady 一致；二维码每格至少 2 点（≈ 0.25 mm），贴管小码约 7.3 mm。203 dpi 下常规体小字笔画只有 1 点宽、实测断笔，所以字段也用粗体（300 dpi 不变，Brady/POSTEK 输出逐字节不变）。每个作业带 `~SD30`（浓度）与 `^PR1`（速度 1 英寸/秒）：2026-12-03 实物对比浓度 20/25 偏淡、30 + 速度 2 小字仍断笔，30 + 速度 1 + 粗体最清楚。同一台机的 BarTender 发自己的设置，互不影响。

**校准**：换纸卷或打印位置偏移时，向打印机发一次 `~JC`（`zpl.calibrate_job()`），它会走几张空白标签测缝隙；也可现场长按进纸键到指示灯闪两下松开。

**新增一个节点**：

1. 节点电脑（Windows 10/11）先能被远程维护：本机临时服务提供的「开 SSH + 登记钥匙」脚本在管理员 PowerShell 里粘贴运行（只放行维护电脑与 windows-wg 的 22 端口；系统自带 OpenSSH 装不上时改用从 windows-wg 拷来的同版本安装包）。也可以把下一步的两个脚本拷过去在现场运行，不开 SSH。
2. 把 `label-node.ps1`、`install-node.ps1` 拷到节点电脑，管理员运行 `install-node.ps1 -Token <新生成的随机口令> -Allow <windows-wg 内网地址>`，看到「标签打印节点已启动」。
3. 从 windows-wg 查 `GET /status`，确认打印机就绪；先 `~JC` 校准，再打一张带边框的测试标签核对位置与浓度。
4. 主机 `lab.env` 追加该打印机，重启标签服务；网页「管理 → 打印机」新增同名 `printer_key`。

**卸载节点**：节点上 `Unregister-ScheduledTask LabLabelNode -Confirm:$false`、`Remove-NetFirewallRule -Name LabLabelNode-In`、删除 `C:\ProgramData\LabLabelNode`；主机删掉对应配置并重启标签服务，网页停用该打印机。

## 6. 部署与版本（2026-10-23 起，TASK-94）

标签打印服务与工作台同仓库、同安装包、同版本，选型理由见 [`decisions.md`](decisions.md)「标签打印统一工程化」。

| 项目 | 位置 / 做法 |
|---|---|
| 源码与测试 | `apps/labelprint/`（`labelprint/` 包、`tests/` pytest、`verify.bat` 自检） |
| 线上代码 | `C:\lab-workspace\app\labelprint`，随 `app.zip` 整体替换 |
| Python | 嵌入版 3.13.15 装在 `C:\lab-workspace\python`；依赖版本锁定在 `apps/labelprint/requirements-win.txt`（与校准时线上一致：Pillow 12.3.0、pywin32 312） |
| 守护与自启 | 计划任务 `LabWorkspace-LabelPrint` → `deploy\run-labelprint.ps1`，SYSTEM、开机启动、不限运行时长；取代旧任务 `LabelPrintService` |
| 配置 | `lab.env` 中 `LABELPRINT_` 开头的项（如 `LABELPRINT_PRINTERS_JSON`）；历史库路径默认 `C:\labelprint\data\labelprint.db` |
| 日志 | `E:\lab-workspace\logs\labelprint.log` |
| 版本 | `app\VERSION` 一份；`GET http://127.0.0.1:8080/api/status` 返回同一个 `version` |
| 历史库备份 | 每次安装前自动复制到 `E:\lab-workspace\backups\labelprint_<时间>.db` |

**开发与测试**：`cd apps/labelprint && python3 -m venv .venv && .venv/bin/pip install -r requirements.txt && .venv/bin/python -m pytest -q`。改 `render.py` 后仍须在目标机跑一次自检（桌面「标签打印 - 自检」）再算验证。

**升级**：与工作台相同，`bash infra/windows/build-bundle.sh` 后把 `app.zip`、`deploy\` 覆盖到 `C:\lab-workspace\incoming\`，执行 `install.ps1`。`runtime\` 里的 Python 两个 zip 只在首次或 `requirements-win.txt` 变化（文件名摘要变化）时需要一并拷过去；安装脚本按文件名判断是否重装依赖。安装日志末尾依次出现「网页服务已启动」「标签打印服务已启动（版本 xxx，打印机就绪/未就绪）」才算两端都成功；版本不一致会报错退出。

**回滚**：恢复上一份 `app.zip` 与同版本 `deploy\` 后重跑 `install.ps1`，网页与标签服务一起回到旧版；历史库不受影响。若要回到并入之前（TASK-94 之前）的版本：先 `schtasks /End /TN LabWorkspace-LabelPrint` 并 `schtasks /Delete /TN LabWorkspace-LabelPrint /F`，再用 `C:\labelprint` 下保留的旧代码执行 `powershell -ExecutionPolicy Bypass -File C:\labelprint\deploy\install.ps1` 单独恢复旧服务（它使用系统 Python 与原 `data\`）。

## 试剂标签

试剂标签不经「标签打印」页，在「试剂档案」品种页入库 / 配制时选打印机即打印每盒一张码，或在实物行点「打印码」补打实物码与组分管码（组分管码大字为组分编号、小字为品种名）。同样用「二维码 + 文字」模板，手机扫码页可「重打标签」。

## 模拟打印机（不出纸）

标签服务内置打印机标识 `simulate`：不需要改 `LABELPRINT_PRINTERS_JSON`，管理员在「管理 → 打印机」新增一台标识为 `simulate` 的打印机即可。选它打印时不查打印机状态、不发硬件，排版出图与真打印完全相同，标签图片（PNG）随结果返回并显示在页面上（印空白码、新建冻存标签、手机重打），可直接用手机扫屏幕上的二维码；打印历史照常记一条。图片不写进 `label_print_jobs.result`。用于没有标签机时的验收（`lab-qr-codes-acceptance.md`），不要设为默认打印机。

