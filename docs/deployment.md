# 部署与运维（windows-wg）

## 1. 部署形态

| 组件 | 位置 | 运行方式 | 端口 |
|---|---|---|---|
| 网页（Next.js 独立构建） | `C:\lab-workspace\app\web` | 计划任务 `LabWorkspace-Web`，开机以 SYSTEM 启动 `deploy\run-web.ps1` 守护循环 | 3000（对外） |
| 分析服务（R plumber） | `C:\lab-workspace\app\r-engine` | 计划任务 `LabWorkspace-R`，`deploy\run-r.ps1` 守护循环 | 8001（仅本机） |
| 标签打印服务（Python/Flask） | `C:\lab-workspace\app\labelprint`，历史库 `C:\labelprint\data\labelprint.db` | 计划任务 `LabWorkspace-LabelPrint`，`deploy\run-labelprint.ps1` 守护循环 | 8080（仅本机） |
| 识别服务（Python，拍照识别） | `C:\lab-workspace\app\ocr`，独立 Python `C:\lab-workspace\python-ocr` | 计划任务 `LabWorkspace-OCR`，`deploy\run-ocr.ps1` 守护循环；每张照片起一个子进程识别、用完即退出 | 8002（仅本机） |
| 数据库 PostgreSQL 16 | 程序 `C:\lab-workspace\pgsql`，数据 `E:\lab-workspace\pgdata` | Windows 服务 `lab-workspace-postgresql`（Network Service） | 5432（仅本机） |
| 运行环境 | `C:\lab-workspace\node`、`C:\lab-workspace\R`、`C:\lab-workspace\python`（嵌入版，标签打印用）、`C:\lab-workspace\python-ocr`（同一嵌入版另一份，识别服务用，依赖互不影响） | — | — |
| 配置 | `C:\lab-workspace\config\lab.env`（仅 SYSTEM 与管理员可读） | — | — |
| 分析临时文件 | `E:\lab-workspace\jobs`，24 小时后自动删除 | — | — |
| 日志 | `E:\lab-workspace\logs\web.log`、`r-engine.log`、`labelprint.log`、`ocr.log`、`backup.log`；数据库日志在 `pgdata\log` | — | — |
| 上传文件 | `E:\lab-workspace\files`（试剂附件；`lab.env` 的 `LAB_FILES_DIR`，安装脚本缺项时自动补） | — | — |
| 备份 | `E:\lab-workspace\backups`，每天 02:30，数据库保留 30 天；上传文件目录镜像到 `backups\files` | 计划任务 `LabWorkspace-Backup` | — |

防火墙规则 `LabWorkspace-Web-In-TCP-3000` 只放行单位内网 `10.129.0.0/16` 与 WireGuard 内网 `192.168.7.0/24`。如同事电脑不在这两个网段，需要在该规则里补充来源。

本系统不占用同机的 MariaDB（3306）。标签打印服务仅监听 `127.0.0.1:8080`，工作台通过 `LABELPRINT_URL=http://127.0.0.1:8080` 服务端代理调用；浏览器不得直接访问 8080。2026-10-23（TASK-94）起标签打印服务并入本仓库与本安装包，同一次安装、同一个版本号，部署与回滚见 [`label-print.md`](label-print.md) 第 6 节。

冰箱盒子二维码与拍照识别（2026-11-30，设计见 [`freezer-box-qr.md`](freezer-box-qr.md)）：

- `lab.env` 新增两项，`install.ps1` 只在缺少时补上、已有值不改：`LAB_PUBLIC_URL`（盒子二维码里的网址，安装时自动取本机 `10.129.*` 地址，形如 `http://<内网地址>:3000`；取不到会提示手动补，没配置时打印盒子标签会报错提示）、`OCR_ENABLED=true`（改成 `false` 并重启网页服务即隐藏「拍照识别」）。
- 识别服务只监听 `127.0.0.1:8002`，网页服务代理调用（`OCR_URL` 默认即此地址）；照片只在内存中转发，不落盘、不入库。依赖（rapidocr + onnxruntime + OpenCV，自带 PP-OCR 中英文模型，离线可用）打成 `runtime\ocr-packages-*.zip`，约 110 MB，装开后约 300 MB。
- 安装日志末尾多一行「识别服务已启动（版本 xxx，识别库就绪）」。若显示「识别库无法加载」，是该机 Microsoft Visual C++ 运行库太旧或缺失（onnxruntime 1.32 需要 VS2022 版 `msvcp140.dll` 与 `msvcp140_1.dll`），其他功能不受影响。windows-wg 原有的是 VS2015 版，2026-12-01 已装微软 VC++ 2015–2022 x64 运行库 14.44（安装包留在 `incoming\runtime\vcredist\vc_redist.x64.exe`，`/install /quiet /norestart`）；换机器重装时需先装它，装完重启识别服务（计划任务 `LabWorkspace-OCR`）。

标签服务可通过 `lab.env` 的 `LABELPRINT_PRINTERS_JSON` 配置多台 Windows 打印队列，例如 `[{"id":"brady-a","name":"Brady A","printer_name":"Brady A"}]`。工作台管理员页面维护同名 `printer_key`，停用设备后工作台不会再允许提交。 接在局域网其他电脑上的打印机（经打印节点转交）另写在 `LABELPRINT_EXTRA_PRINTERS_JSON`，追加在本机打印机之后，节点安装与配置见 [`label-print.md`](label-print.md) 5.1 节；改完重启计划任务 `LabWorkspace-LabelPrint`。

### 常用耗材类别配置（可选）

`lab.env` 可增加 `MATERIAL_STOCK_CATEGORIES_JSON`，覆盖默认的「大类/子类」类别与采购记录匹配关键词；不配置时使用内置四大类（普通用品/塑料耗材/生物试剂/试剂盒）+ 其他。升级到两级分类版本时，若 `lab.env` 里还留着旧五类配置，需删除该行或换成新格式，否则标签卡仍是旧五类。格式与注意事项见 [`consumable-stock.md`](consumable-stock.md)。升级到包含 `011_consumable_stock.sql` / `012_stock_reconcile.sql` / `013_consumable_slots.sql` 的版本时，安装脚本会自动执行迁移；迁移只新增库存相关的表和列，不修改既有采购记录。2026-10-21 起默认类别改为槽位模板的五大类（细胞耗材/塑料耗材/通用耗材/培养基/常用试剂）+ 其他，上线后由管理员依次「建立槽位模板 → 匹配采购记录 → 核对工作台确认 → 第一次核对」。真实类别与部门名称不写入安装包或 Git。

agent 用的 MCP 服务不部署在 windows-wg，而由使用 agent 的电脑以 stdio 启动，通过 HTTP 连接工作台；使用普通成员账号，批准仍在网页「物料审批 → 库存校对」完成。安装与配置见 [`agent-mcp.md`](agent-mcp.md)。

## 2. 生成安装包（开发机 macOS）

```bash
bash infra/windows/build-bundle.sh
```

输出 `dist/bundle/`：`app.zip`（应用，含网页、分析服务与标签打印服务）、`deploy/`（脚本）、`runtime/`（Node、PostgreSQL、R 安装文件与 R 包离线仓库，Python 嵌入版与标签服务依赖包）。该机国际下载不稳定，所有运行环境都在开发机下载后拷过去，安装过程不访问外网。

纳米孔读段比对器 minimap2（方法版本 9 起需要）由 `build-bundle.sh` 调 `infra/windows/build-minimap2.sh` 在开发机交叉编译：从官方 GitHub 取 minimap2 2.31 与 zlib 1.3.1 源码（核对固定的 SHA-256），用 mingw-w64 静态链接成单个 `minimap2.exe`（只依赖 Windows 10 自带的系统库），缓存在 `dist/minimap2/`，放进 `app.zip` 的 `r-engine\bin\`。开发机需先 `brew install mingw-w64`。

## 3. 首次安装

1. 把 `dist/bundle/` 整个拷到目标机 `C:\lab-workspace\incoming\`。
2. 管理员 PowerShell 执行：`powershell -ExecutionPolicy Bypass -File C:\lab-workspace\incoming\deploy\install.ps1`。经 SSH 远程安装时，建议建一次性 SYSTEM 计划任务执行并把输出重定向到 `E:\lab-workspace\logs\install.log`，避免断线中断安装，完成后删除该任务。
3. 创建第一个管理员（密码通过环境变量传入，不进命令历史）：
   ```powershell
   $env:DATABASE_URL = (Select-String -Path C:\lab-workspace\config\lab.env -Pattern '^DATABASE_URL=(.*)').Matches[0].Groups[1].Value
   $env:ADMIN_PASSWORD = '<初始密码>'
   C:\lab-workspace\node\node.exe C:\lab-workspace\app\scripts\create-admin.mjs <用户名> <姓名>
   Remove-Item Env:\ADMIN_PASSWORD, Env:\DATABASE_URL
   ```
4. 浏览器打开 `http://<目标机地址>:3000`，用管理员登录：
   - 「账号管理」创建同事账号；
   - 「细胞冻存 → 导入登记表」导入原《细胞冻存登记表》；
   - 「部门物料 → 导入采购导出」导入采购系统导出。

## 4. 升级

开发机重新执行 `build-bundle.sh`，只需把新的 `app.zip` 与 `deploy/` 覆盖到 `C:\lab-workspace\incoming\`，再执行一次 `install.ps1`。脚本会停旧进程（含标签打印服务）、备份标签历史库、替换 `app\`、执行新的数据库迁移并重启；运行环境、配置与数据不受影响。`runtime\` 中 Python 嵌入版与依赖 zip（`python-packages-*`、`ocr-packages-*`）只在首次或对应依赖变化时需要补拷。安装日志末尾应依次出现「网页服务已启动」「标签打印服务已启动（版本 xxx）」「识别服务已启动（版本 xxx）」。

## 5. 日常检查

- 网页与分析服务为常驻任务，`ExecutionTimeLimit` 必须为 `PT0S`（无限）；Windows 默认的 `PT72H` 会在三天后连同守护循环一起终止。安装脚本在注册这两个任务后显式取消时限；备份与 OA 同步任务保持各自原有时限。
- 一键体检（开发机上运行，只读）：`bash infra/windows/remote-check.sh [期望版本]`。经 SSH 检查线上版本、健康接口、标签服务、三个常驻任务、数据库服务、最近备份、磁盘与内存、日志报错行数；退出码 0 通过、1 有失败项、2 连不上服务器。日志只计数不显示内容。
- 健康检查：`http://<地址>:3000/api/v1/health` 返回 `{"status":"ok","db":true,"r_engine":true}`；标签服务在本机 `http://127.0.0.1:8080/api/status`、识别服务在本机 `http://127.0.0.1:8002/health`，`version` 都应与 `C:\lab-workspace\app\VERSION` 相同；识别服务另返回 `engine`（识别库能否加载）。
- 服务状态：`schtasks /Query /TN LabWorkspace-Web`、`Get-Service lab-workspace-postgresql`。
- 手动重启网页或分析服务：`schtasks /End /TN LabWorkspace-Web` 后 `schtasks /Run /TN LabWorkspace-Web`（R 同理）。

## 6. 备份与恢复

- 手动备份：`powershell -ExecutionPolicy Bypass -File C:\lab-workspace\deploy\backup.ps1`。同时把 `E:\lab-workspace\files` 镜像到 `backups\files`（robocopy /MIR，镜像失败写 backup.log）。
- 恢复上传文件：把 `backups\files` 拷回 `E:\lab-workspace\files`；文件按内容摘要命名，与数据库附件记录对应。
- 恢复（会覆盖当前数据，先停网页服务）：
  ```powershell
  $env:PGPASSWORD = '<lab.env 中 DATABASE_URL 的密码>'
  C:\lab-workspace\pgsql\bin\pg_restore.exe -h 127.0.0.1 -U lab_app -d lab_workspace --clean --if-exists E:\lab-workspace\backups\<文件>.dump
  ```

## 7. 卸载 / 回滚

`powershell -File C:\lab-workspace\deploy\uninstall.ps1`：移除计划任务、防火墙规则与数据库服务，保留 `E:\lab-workspace` 数据。确认不再需要后手动删除 `C:\lab-workspace` 与 `E:\lab-workspace`。

## 8. 该机的已知约束

- Windows 10 LTSC 2019 上 R 的本地编码是 GBK。`start.R` 已设 `options(encoding = "UTF-8")`；R 源码中不得出现 GBK 无法表示的字符（emoji、数学减号等），否则 `source()` 会静默截断文件。`apps/r-engine/tests/test_gbk_safe.R` 负责检查。
- PowerShell 5.1：含中文的 `.ps1` 必须是 UTF-8 带 BOM；多行代码不要用 `Rscript -e` 传参。
- 不支持 Docker / WSL2；国际下载不稳定，运行环境一律在开发机下载。
- 拍照识别每张照片起一个识别子进程，本机（macOS）实测内存峰值约 0.58 GB、单张约 1 秒；同一时间只识别一张，其余排队。8 GB 主机上与纳米孔分析同时运行时的余量尚未在 windows-wg 实测。
- 纳米孔分析（2026-11-18 起）在分析服务之外另起 `Rscript R/nanopore_worker.R` 子进程，并按 `EDITR_INDEL_CORES`（默认 CPU 核数减 1、最多 3）起同数量的 R 工作进程，每个都加载 Biostrings；2026-11-18 在 windows-wg（8 GB）实测 3 核时 R 进程合计峰值约 1.8 GB、56 管 37 秒，5 核会因可提交内存不足失败，不要调高 `EDITR_INDEL_CORES`；同时只跑一批。子进程失败时原因写进 `r-engine.log`。上传会多解出每管的 `fastq/`，临时目录占用随之增加（按 24 小时清理）。
- 纳米孔方法版本 9（2026-11-24 部署，`5331c7d`）起读段比对调用外部程序 **minimap2**：分析服务按环境变量 `EDITR_MINIMAP2` 或 `PATH` 找 `minimap2.exe`，找不到时每管报错、整批读不出。安装包自带交叉编译的 `app\r-engine\bin\minimap2.exe`（见第 2 节），`run-r.ps1` 在 `lab.env` 没设 `EDITR_MINIMAP2` 时自动指向它；后台计算子进程与并行工作进程都继承这个环境变量。2026-11-24 在 windows-wg 实测：合成 56 管 × 3000 条读段，默认并行设置下 89 秒算完，Rscript 进程合计峰值约 2.2 GB（方法版本 4 真实 56 管时约 1.8 GB），结果与 Mac 一致。读段多的大批次内存会更高，仍不要调高 `EDITR_INDEL_CORES`。

## 9. 本地开发

- 数据库：任意 PostgreSQL 16，`DATABASE_URL=postgres://...`，`node apps/web/scripts/migrate.mjs` 建表，`ADMIN_PASSWORD=... node apps/web/scripts/create-admin.mjs admin 管理员`。
- 分析服务：`cd apps/r-engine && LAB_TEMP_DIR=/tmp/lab_jobs Rscript start.R`（需 R 4.5 与 `build-rpkgs.R` 中列出的包）。
- 网页：`cd apps/web && npm install && npm run dev`。
- 测试：`cd apps/web && npx vitest run`；`cd apps/r-engine && Rscript tests/<文件>.R`。

## 10. OA 部门物料导出（独立部署）

OA 流程使用单独的程序目录和每周六计划任务，每次重新登录后通过网页下载，按配置增量写入部门物料库，保留本地已用完及待审批状态。2026-10-15 已部署新网页、执行迁移 `009_material_usage.sql`、配置两个展示部门并启用增量入库。任务 `LabWorkspace-OA-Export` 每周六北京时间 03:00 执行，使用安装时的现有管理员账号 S4U 无密码登录；该机 Edge 无法在 SYSTEM 下启动。`lab.env` 的部门 JSON 必须使用无外层引号的单行 ASCII（中文用 `\uXXXX` 转义），以兼容 PowerShell 5.1 的读取方式。不可启用旧的整表替换逻辑。详见 [`materials-update-plan.md`](materials-update-plan.md) 与 [`oa-material-export.md`](oa-material-export.md)。

## 11. 固定资产展示部门

台账是**全量入库**（所有部门），页面能看哪些部门由 `lab.env` 的 `ASSET_DISPLAY_DEPARTMENTS_JSON` 决定：

- 未配置：默认只展示「研发部」（线上当前即此状态，不需要改配置）。
- 配置多个部门：`ASSET_DISPLAY_DEPARTMENTS_JSON=["\u7814\u53d1\u90e8","\u5206\u6790\u5e73\u53f0"]`（`研发部`、`分析平台`）。JSON 与物料一致，必须是**单行、纯 ASCII、中文用 `\uXXXX`**，否则 PowerShell 5.1 读到的中文会乱码。
- 配置 `["*"]`：不限部门，页面上出现「使用部门」筛选与部门列。
- 改完配置后执行 `schtasks /End /TN LabWorkspace-Web` + `schtasks /Run /TN LabWorkspace-Web` 让网页服务重新读取。

增加部门、增加台账条目都只需要改配置或重新导入台账，不需要改代码。迁移 `010_asset_codes.sql` 之后必须由管理员在「固定资产 → 导入台账」重新导入一次《固定资产台账》，资产编号和研发部以外的部门才会进入数据库。
