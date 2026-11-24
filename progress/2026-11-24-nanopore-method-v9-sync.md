# 2026-11-24 同步 EditR_wang 纳米孔方法版本 9（minimap2、串联读段只取一份、挑簇、参考裁尾巴、扫描检测）

## What was done

- 从 EditR_wang（`0c3cb83`）整份同步 `apps/r-engine/R/nanopore.R`、`nanopore_indel.R`，跨越上游方法版本 5–9：
  - 5：读段比对器由 pwalign 换成 minimap2，一管所有扩增子共用一个索引，片段按比对归属；
  - 6 / 9：参考按一致性序列在扩增子上的产物边界裁，不再伸出产物外、也不再带上两端约 25 nt 的非基因组尾巴（此前可能整管读段被滤光、误报读不出）；
  - 7：同一读段同一扩增子只取一份，summary 加 `Read_Copies` / `Concatemer_Read_Rate` / `Detected_Copies`；
  - 8：一管多簇时按 guide 打分挑一致性序列；
  - 扫描检测（`window_mode = "scan"`）与 `Max_Total_Edit_Rate` / `Top_Total_Edit_Position` 两列。
- 重新打上本仓补丁：按管并行改走 `nano_indel_lapply()`（PSOCK / fork / 逐管）；注释中 GBK 无法表示的字符（⚠️、数学减号、↔、⓪）换成普通字符，均只在注释里。
- 测试：同步上游 `test_nanopore.R`、`test_nanopore_bam.R`、`test_nanopore_indel.R`、`fixtures/nanopore_synth.R`，新增 `test_nanopore_multi_cluster.R`、`test_nanopore_scan.R`（删去依赖 Hub 派发 / 推送代码的两段）；`test_nanopore_indel_session.R` 打上游增量补丁，保留本仓独立进程版用例。
- 上游的 Hub 专用改动（无界面重跑、推送载荷、归档重分析、一代测序 signals 工作表、导出图版本）不同步，本仓不对接 Hub。
- 网页端不改：结果表按列自动展示，新列直接出现；网页不提供扫描检测入口。
- 文档：`apps/r-engine/README.md`、`docs/decisions.md`、`docs/api-contract.md`、`docs/deployment.md`、`docs/nanopore-data-source.md`。

## Testing

- macOS（R 4.5，minimap2 2.31）在 `apps/r-engine` 下逐个跑 `tests/test_*.R`：11 个全部通过（含 `test_gbk_safe`、`test_nanopore_indel_session` 的 2 核 PSOCK 与同步算逐字节相同、`test_nanopore_upload` 上传轮询）。
- 未验证：真实订单对比；windows-wg 上的 minimap2 与内存占用；网页端到端；生产部署。

## Notes

- Changed files：`apps/r-engine/R/{nanopore.R,nanopore_indel.R}`、`apps/r-engine/tests/{fixtures/nanopore_synth.R,test_nanopore_indel.R,test_nanopore_indel_session.R}`、新增 `apps/r-engine/tests/{test_nanopore_multi_cluster.R,test_nanopore_scan.R}`、`apps/r-engine/README.md`、`docs/{api-contract,decisions,deployment,nanopore-data-source}.md`。
- **部署阻塞**：windows-wg 上没有 minimap2，直接部署会让纳米孔分析每管报「找不到 minimap2」。需先在开发机交叉编译 Windows 版、随安装包分发并在 `run-r.ps1` 设 `EDITR_MINIMAP2`。
- 结果口径变化：同一份数据的编辑率、读段数可能与方法版本 4 不同。
- 未提交、未部署。
- Rollback：`git checkout -- ` 上述已修改文件，删除两个新增测试文件；无数据库变化。
