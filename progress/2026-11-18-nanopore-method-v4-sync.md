# 2026-11-18 同步 EditR_wang 纳米孔方法版本 4（读段比对 + indel，Windows 后台进程）

## What was done

- 从 EditR_wang（`bd35296` 时的工作区）同步 `R/nanopore.R`、新增 `R/nanopore_indel.R`：编辑率改为每管读段（优先 fastq，其次 BAM）比对到同一条参考后计数，同时出 indel 谱。只把注释里 GBK 无法表示的字符换成普通字符。
- `nanopore_indel.R` 唯一的逻辑改动：按管并行改走新增的 `nano_indel_lapply()`，有 PSOCK 集群时用集群，否则 Linux/macOS 照上游 fork、Windows 逐管算。
- 新增 `R/nanopore_job.R`（覆盖上游用 fork 的后台任务三函数，接口不变）和 `R/nanopore_worker.R`（独立 Rscript 子进程：写 pid、按 `EDITR_INDEL_CORES` 建 PSOCK 集群、结果原子写 `result.rds`）。子进程消失或启动超时记为错误，失败时把子进程日志末尾写进 `r-engine.log`。用户选定此方案（2026-11-18）。
- `handlers_nanopore.R`：分析接口改为上游的「POST 提交 202 + GET 轮询」；上传多解出 `fastq/`；去掉 `Data_Source` / `Data_Note` 两列（新口径不再读频率表）。`api.R` 增加 GET 路由，结果包多 `indel` 工作表（`data_processing.R` 只加 `indel_df` 参数，导出图版本号未改）。
- 网页：纳米孔分析路由在队列任务里提交后轮询，R 忙时等待重提，最长等 1 小时；纳米孔初始预估改为每管 3 秒（之后仍按实际耗时滑动更新）；页面说明与上传路由注释同步。
- 文档：`docs/api-contract.md`、`docs/decisions.md`、`docs/deployment.md`、`docs/nanopore-data-source.md`、`apps/r-engine/README.md`。

## Testing

- `apps/r-engine`：`tests/` 下 9 个测试全部通过。其中从上游带来的有 `test_nanopore.R`、`test_nanopore_bam.R`、`test_nanopore_indel.R`、`test_nanopore_indel_session.R`；`test_nanopore_indel_session.R` 改为测独立进程版：2 核 PSOCK、与同步算逐字节相同、同会话替换、出错带回、忙、子进程被杀报「意外退出」、收尾幂等。`test_nanopore_upload.R` 重写为上传含 fastq 并轮询取结果。`test_gbk_safe.R` 也通过。
- `apps/web`：`tsc --noEmit` 通过，`vitest run` 17 个文件 148/148 通过。
- 本机真实订单（56 管，只读，结果放在会话临时目录、不进仓库）：本仓独立进程 + 7 核 PSOCK 用时 11.4 秒，逐读段结果与上游 fork 版逐字节相同（`identical = TRUE`），编辑率也相同。与旧口径相比 56 管都能读出，差值最大 0.23 个百分点。这一单编辑很弱（约 8%），所以看不到上游说的「编辑强的管高估 2.6–7.3 个点」。读段 56 管全部来自 fastq。
- 未验证：Windows 上独立进程那条路（`Rscript.exe`、`tasklist` / `taskkill`），只在 macOS 上跑过同一套 PSOCK 代码；网页上传整包后的端到端操作；生产部署。

## Notes

- Changed files：`apps/r-engine/{api.R,README.md}`、`apps/r-engine/R/{nanopore.R,handlers_nanopore.R,data_processing.R}`、新增 `apps/r-engine/R/{nanopore_indel.R,nanopore_job.R,nanopore_worker.R}`、`apps/r-engine/tests/{fixtures/nanopore_synth.R,test_nanopore_bam.R,test_nanopore_upload.R}`、新增 `apps/r-engine/tests/{test_nanopore.R,test_nanopore_indel.R,test_nanopore_indel_session.R}`、`apps/web/src/app/(app)/tools/nanopore/page.tsx`、`apps/web/src/app/api/v1/analysis/nanopore/{analyze,upload}/route.ts`、`apps/web/src/lib/queue.ts`、`docs/{api-contract,decisions,deployment,nanopore-data-source}.md`。
- 结果口径变化：同一份数据的纳米孔编辑率可能与此前不同；summary 列从 `Data_Source` / `Data_Note` 换成 `Indel_*` 五列。
- 依赖：`pwalign`、`Biostrings` 已在离线 R 包清单内；`parallel` / `tools` 是 R 自带包，不需要新增依赖。
- 未提交、未部署。
- Rollback：还原上述文件、删除新增文件即可，无数据结构变化。
