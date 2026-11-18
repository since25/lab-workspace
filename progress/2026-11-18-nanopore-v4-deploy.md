# 2026-11-18 16:33–17:20（服务器时间）纳米孔方法版本 4 部署到 windows-wg（9b29f01 → b67cd7b）

## What was done

- 本机提交 `9b29f01`（同步 EditR_wang 纳米孔方法版本 4，见 `2026-11-18-nanopore-method-v4-sync.md`），未推 GitHub。
- 部署前备份：数据库 `E:\lab-workspace\backups\lab_workspace_20261118_1633.dump`（341,248 字节）；旧包 `incoming\app.prev-nanov4-20261118_1633.zip`（`39b94dc`）与 `deploy.prev-nanov4-20261118_1633`。
- 第一次安装 `9b29f01`：一次性 SYSTEM 任务执行 `install.ps1`（日志 `install-nanov4.log`，LastTaskResult=0，无数据库变更）。
- 在服务器上用真实订单（56 管）实测，发现两个问题，修复后本机提交 `b67cd7b`：
  1. 检查后台进程是否还在时，`tasklist` 的过滤条件用了单引号，在 Windows 的 cmd 下不生效，算到一半就被误判为「后台计算进程意外退出」。改为按平台加引号；测试补上「运行中必须判为活着」。
  2. 内存：这台机器 8 GB，空闲可提交内存约 3 GB。并行 5 核时有管报 `cannot allocate`，甚至后台进程整个崩掉；3 核时峰值约 1.8 GB、37 秒算完，结果与 Mac 逐字节相同。默认并行上限由 7 改为 3。
- 第二次安装 `b67cd7b`：先另存旧包 `incoming\app.prev-nanov4b-9b29f01.zip`；日志 `install-nanov4b.log`，LastTaskResult=0。临时安装任务、`run-once.ps1` 以及服务器上的测试目录 `E:\lab-workspace\tmp-nanotest`（含真实订单副本）都已删除。
- 两次打包时，Next.js 都先以「16.4.2 有已知安全公告」为由中止构建，重跑后构建成功；Next.js 本身没有升级。

## Testing

- 线上：`app\VERSION` = `b67cd7b`；`/api/v1/health` → `{"status":"ok","db":true,"r_engine":true}`；Web / R / LabelPrint 计划任务 Running。
- 服务器上用 R 4.5.3 跑测试（源码按 UTF-8 读）：`test_nanopore_bam`、`test_nanopore_indel`、`test_nanopore_indel_session`（含独立进程、PSOCK、`tasklist` / `taskkill`）、`test_nanopore_upload` 通过。`test_nanopore.R` 在 Windows 上源码含 GBK 无法表示的字符，读到中途被截断、没跑完；测试文件不进安装包，不影响线上。
- 线上分析服务端到端：在服务器本机向 `127.0.0.1:8001` 上传真实整包，56 管全部识别；提交得到 202，轮询 40.5 秒后 `done`，56/56 成功，indel 长表 4,928 行。56 管的编辑率与读段数都与 Mac 结果一致；计算期间健康检查正常。
- 未验证：通过网页登录后上传的完整操作（需要账号）；下载结果包里的 indel 工作表。

## Notes

- Changed files（`b67cd7b`）：`apps/r-engine/R/nanopore_job.R`、`apps/r-engine/tests/test_nanopore_indel_session.R`、`apps/r-engine/README.md`、`docs/deployment.md`。
- 端到端检查留下的分析会话 `e2e_nanov4_check` 在分析服务临时目录里，24 小时后自动清理；没有写入数据库。
- 不要把 `EDITR_INDEL_CORES` 调高到 3 以上，除非给机器加内存。
- Rollback：用 `incoming\app.prev-nanov4-20261118_1633.zip`（`39b94dc`）覆盖 `app.zip`、`deploy.prev-nanov4-20261118_1633` 覆盖 `incoming\deploy\` 后重跑 `install.ps1`。没有数据库变更。
