# 分析服务（R plumber）

Sanger 编辑效率与纳米孔交付包分析。算法与处理函数从 EditR_wang（提交 `0ca92f0`）的 `R/` 目录复制，只保留 Sanger、纳米孔、结果打包和重命名；归档、Hub 推送、SQLite 模板库未迁移。该部分沿用 EditR 的 GPL-3.0 许可（见 `LICENSE-EditR`）。

- 入口：`Rscript start.R`，只监听 `127.0.0.1:${R_ENGINE_PORT:-8001}`，由网页服务转发并负责鉴权。
- 临时文件：`LAB_TEMP_DIR`，按 `TEMP_JOB_TTL_HOURS`（默认 24）自动清理。
- Windows 上必须设 `EDITR_ENABLE_PARALLEL=false`（`mclapply` 不支持 Windows 多进程）。
- 相对 EditR 的改动：`handlers_nanopore.R` 上传时只解出 Sequences / Bam(`*.bam`) / Frequency_tables / Suspious_sites，便于直接上传厂商整包；summary 末尾加 `Data_Source` / `Data_Note` 两列。`nanopore.R` 的 BAM 主源（2026-10-13）已同步回 EditR_wang。
- 2026-11-18 从 EditR_wang 同步纳米孔方法版本 4（`nanopore.R`、`nanopore_indel.R` 及对应测试，提交 `bd35296` 时的版本）：编辑率与 indel 由读段比对到同一条参考得出。本仓差异：上传多解出 `fastq/`；`nanopore_indel.R` 的按管并行改走 `nano_indel_lapply()`；上游用 fork（`mcparallel`）的后台任务在 Windows 上不可用，由 `R/nanopore_job.R` 覆盖为独立 Rscript 进程（`R/nanopore_worker.R`，进程内用 PSOCK 集群并行）；summary 不再加 `Data_Source` / `Data_Note`。核数由环境变量 `EDITR_INDEL_CORES` 指定，默认 CPU 核数减 1、最多 3（受生产机内存限制）。
- 2026-11-24 从 EditR_wang 同步纳米孔方法版本 9（`nanopore.R`、`nanopore_indel.R` 及对应测试，提交 `0c3cb83` 时的版本）：读段比对器由 pwalign 换成 **minimap2**（一管所有扩增子共用一个索引、串联读段同一扩增子只取一份）、一管多簇按 guide 打分挑一致性序列、参考按产物边界裁掉一致性序列两端尾巴、支持扫描检测（`window_mode = "scan"`）。本仓差异仍只有：按管并行走 `nano_indel_lapply()`、注释里 GBK 无法表示的字符换成普通字符。`test_nanopore_scan.R` 删去了依赖 Hub 派发 / 推送代码的两段。**运行需要 minimap2 可执行文件**：环境变量 `EDITR_MINIMAP2` 指向它，或放进 `PATH`；找不到时每管报「服务器上找不到 minimap2」。windows-wg 上用安装包自带的 `bin\minimap2.exe`（`infra/windows/build-minimap2.sh` 交叉编译，`run-r.ps1` 自动设环境变量）。
- 测试：`Rscript tests/test_*.R`（数据均为合成或上游公开示例）。
