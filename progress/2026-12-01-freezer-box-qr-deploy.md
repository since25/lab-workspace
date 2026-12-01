# 2026-12-01 冰箱盒子二维码部署到 windows-wg（0e3de16）

## What was done

- 本机生成安装包（VERSION `0e3de16`），上传 `app.zip`、部署脚本与新增的两个 Python 依赖包（标签服务 `python-packages-9531615b.zip`、识别服务 `ocr-packages-3c130565.zip`），两端 SHA256 一致。
- 升级前手动备份数据库 `lab_workspace_20261201_0950.dump`；旧包另存 `incoming\app.prev-boxqr-20261201_0950.zip`、`deploy.prev-boxqr-20261201_0950`。
- 一次性 SYSTEM 计划任务执行 `install.ps1`（约 1 分钟，退出码 0），完成后删除临时任务与脚本。新增 `python-ocr` 运行目录与计划任务 `LabWorkspace-OCR`；`lab.env` 自动补 `LAB_PUBLIC_URL=http://10.129.2.154:3000`、`OCR_ENABLED=true`。无数据库变更。
- 部署前发现网页、分析、标签打印三个开机任务在 12-01 开机后都没有运行（网页不可访问）；本次安装已把它们重新拉起。详细过程记在 `../myserver/windows-wg.md`。
- 用户确认后在服务器安装微软 VC++ 2015–2022 x64 运行库 14.44.35211（官方下载，签名核对为 Microsoft Corporation，安装包留在 `incoming\runtime\vcredist\`），修复识别库加载失败；退出码 3010（成功，建议择机重启服务器）。

## Testing

- 线上：VERSION `0e3de16`；`/api/v1/health` → `{"status":"ok","db":true,"r_engine":true}`；Web / R / LabelPrint / OCR 四个计划任务 Running；识别服务 `/health` 版本一致，常驻约 19 MB。
- 从 Mac 经 WireGuard：`/f/b/1` 未登录 307 跳 `/login?next=%2Ff%2Fb%2F1`；`/api/v1/freezer/containers/1/scan` 401。
- 首次安装后识别服务 `engine:false`：服务器系统 VC++ 运行库是 VS2015 版（`msvcp140.dll` 14.00.24212），缺 `msvcp140_1.dll`；onnxruntime 1.32 需要 VS2022 版 `MSVCP140.dll` 与 `MSVCP140_1.dll`（已用 pefile 核对其导入表）。装新版运行库并重启识别服务后 `engine:true`。
- 服务器本机识别实测：脱敏合成样品表（4 行 5 列、倾斜 2°）3.1 秒，20 个文字块全部正确。
- 未验证：登录后在手机上扫真实打印的盒子标签；真实样品表拍照识别；二维码标签实物打印；识别时与纳米孔分析同时运行的内存余量。

## Notes

- Changed files：本日志；`docs/deployment.md`（注明 VC++ 运行库要求）。服务器侧变化见上。
- `install.ps1` 不负责装 VC++ 运行库；以后换机器重装时需先装该运行库（已在 `docs/deployment.md` 注明）。
- Rollback：`app.prev-boxqr-20261201_0950.zip` 覆盖 `app.zip`、`deploy.prev-boxqr-20261201_0950` 覆盖 `incoming\deploy\` 后重跑 `install.ps1`，再删除计划任务 `LabWorkspace-OCR`；`lab.env` 多出的两项不影响旧版。
