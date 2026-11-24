# 2026-11-24 20:20–20:30（服务器时间）纳米孔方法版本 9 + Windows 版 minimap2 部署到 windows-wg（0599755 → 5331c7d）

## What was done

- 本机提交 `5331c7d`（方法版本 9 同步 + minimap2 交叉编译，见 `2026-11-24-nanopore-method-v9-sync.md`、`2026-11-24-minimap2-windows-build.md`），未推 GitHub。线上原版本 `0599755`（在线表格模块此前已部署），这次只多出纳米孔相关改动。
- 打包：第一次 Next.js 又以「已知安全公告」为由中止构建，重跑一次成功（与 2026-11-18 相同，Next.js 未升级）。`app.zip` 8.3 MB，含 `r-engine/bin/minimap2.exe`，`VERSION` = `5331c7d`；上传后两边 SHA-256 一致。
- 部署前：`minimap2.exe` 先单独拷到服务器临时目录，`--version` 输出 `2.31-r1302`（与 Mac 相同）；合成 200 条读段（CRLF 换行）的比对结果与 Mac 逐字节相同。
- 备份：数据库 `E:\lab-workspace\backups\lab_workspace_20261124_2021.dump`（352 KB，`backup.ps1`）；旧包 `incoming\app.prev-nanov9-20261124_2021.zip` 与 `incoming\deploy.prev-nanov9-20261124_2021`。
- 安装：一次性 SYSTEM 计划任务执行 `install.ps1`（日志 `E:\lab-workspace\logs\install-nanov9.log`），LastTaskResult=0，无数据库结构变更；临时任务与 bat 已删除。

## Testing

- 线上：`app\VERSION` = `5331c7d`；`/api/v1/health` → `{"status":"ok","db":true,"r_engine":true}`；Web / R / LabelPrint 计划任务 Running；`app\r-engine\bin\minimap2.exe` 存在，`lab.env` 未设 `EDITR_MINIMAP2`（由 `run-r.ps1` 自动设置）。
- 线上分析服务端到端（合成数据，全部随机序列，不含真实样本）：56 管、每管 3000 条带约 3% 测序错的读段（一半反向交付、一半读段反向、0–90% C→T、4% 带 6 nt 缺失），在服务器本机向 `127.0.0.1:8001` 上传 → 202 → 轮询，89 秒 `done`，56/56 成功；Rscript 进程合计峰值约 2.2 GB。同一个包在 Mac 上用同一套代码（独立进程 + 3 核 PSOCK）跑 21 秒。两边 summary 56 管逐格一致、逐位点表一致、indel 长表 4,928 行一致（比对时已排除测试脚本读回 JSON 的编码误读与接口序列化的 4 位小数）。
- 部署后 `r-engine.log` 无报错（匹配到的只是 R 包加载时列出的函数名）。
- 未验证：真实订单在服务器上的结果与内存（这次刻意不用真实数据）；通过网页登录后上传的完整操作；结果包下载。

## Notes

- Changed files（本轮仅文档）：`docs/deployment.md`、本文件。
- 服务器测试目录 `E:\lab-workspace\tmp-mm2test` 已删除；分析会话 `e2e_nanov9_synth`（合成数据）留在分析服务临时目录，24 小时后自动清理，未写数据库。
- 内存：合成批次峰值 2.2 GB，比方法版本 4 真实批次多约 0.4 GB；该机空闲可提交内存约 3 GB，读段特别多的大批次可能吃紧，出现 `cannot allocate` 时先把 `EDITR_INDEL_CORES` 降到 2。
- 本轮会话中一次查找本机测序包的命令误把下载目录下的文件夹名（含真实姓名与订单号）打印进了会话；未写进任何文件或仓库，之后改用合成数据。
- Rollback：用 `incoming\app.prev-nanov9-20261124_2021.zip`（`0599755`）覆盖 `app.zip`、`deploy.prev-nanov9-20261124_2021` 覆盖 `incoming\deploy\` 后重跑 `install.ps1`。没有数据库变更。
