# 纳米孔逐读段 indel 接到会话上（nano_indel_rows，2026-11-05，任务书 11.8）。
# 数据全部合成（fixtures/nanopore_synth.R 的 60 nt 扩增子），不含真实样本。
# 用法：在 apps/r-engine 目录下 Rscript tests/test_nanopore_indel_session.R
# lab-workspace：后台任务换成独立 Rscript 进程（R/nanopore_job.R），子进程里用 2 核 PSOCK 集群，测 Windows 那条路。
Sys.setenv(EDITR_INDEL_CORES = "2")
suppressMessages({ source("R/nanopore.R"); source("R/nanopore_indel.R"); source("R/nanopore_job.R") })
source("tests/fixtures/nanopore_synth.R")

set.seed(11)
adapter <- function() paste(sample(c("A", "C", "G", "T"), 12, replace = TRUE), collapse = "")
with_del <- function(seq, from, len) paste0(substr(seq, 1, from - 1), substr(seq, from + len, nchar(seq)))
padded <- function(x) vapply(x, function(s) paste0(adapter(), s, adapter()), "")

write_fastq <- function(root, slot, seqs) {
  d <- file.path(root, slot, NANO_FASTQ_DIR); dir.create(d, recursive = TRUE, showWarnings = FALSE)
  lines <- unlist(lapply(seq_along(seqs), function(i) c(sprintf("@r%d", i), seqs[i], "+", strrep("I", nchar(seqs[i])))))
  writeLines(lines, file.path(d, paste0(slot, ".fastq")))
}
bam_of <- function(seqs) lapply(seqs, function(s) list(pos = 0L, cigar = sprintf("%dM", nchar(s)), seq = s,
                                                      qual = rep(40L, nchar(s))))

root <- make_package(with_reads = FALSE)
# 9：fastq 10 条，4 条在 guide 里缺 3 bp；同时放一份全干净的 BAM，验证 fastq 优先
write_fastq(root, "9", padded(c(rep(AMPLICON, 6), rep(with_del(AMPLICON, 26, 3), 4))))
write_bam(file.path(root, "9", "Bam", "9.bam"), 60L, bam_of(padded(rep(AMPLICON, 5))))
# 27：只有 BAM，8 条里 2 条缺 5 bp
write_bam(file.path(root, "27", "Bam", "27.bam"), 60L, bam_of(padded(c(rep(AMPLICON, 6), rep(with_del(AMPLICON, 30, 5), 2)))))
# 44：反向交付的样本，读段也是反向的
rc_reads <- vapply(c(rep(AMPLICON, 4), rep(with_del(AMPLICON, 26, 3), 2)), nano_reverse_complement, "")
write_fastq(root, "44", padded(rc_reads))
# 45：什么读段都没有

det <- function(guide, site = TARGET_SITE, target = "T1") list(target = target, guide = guide,
  target_position = site, target_base = "C", edited_base = "T")
rows <- list(
  list(file = "9", detections = list(det(GUIDE))),
  list(file = "27", detections = list(det(GUIDE, target = "T1"), det(RIGHT, 9L, target = "T2"))),
  list(file = "44", detections = list(det(GUIDE))),
  list(file = "45", detections = list(det(GUIDE))),
  list(file = "99", detections = list(det(GUIDE)))
)
out <- nano_indel_rows(root, rows)$samples

# Table_Name 与 nano_analyze_rows 同一套：一管两条检测叫「目录号#目标名」
stopifnot(setequal(names(out), c("9", "27#T1", "27#T2", "44", "45", "99")))

s9 <- out[["9"]]
stopifnot(s9$read_source == "fastq", identical(s9$caveat, ""))          # 有 fastq 就不用 BAM
stopifnot(s9$reads == 10, s9$with_deletion == 4, s9$no_indel == 6, s9$length_counts[3] == 4)
stopifnot(sum(s9$center_counts) == s9$with_deletion)                   # 每条带缺失的读段在位置色带里记一次
# 参考从锚样本 consensus 截：60 nt 扩增子比 guide ±100 短，整条都在；ROI = guide ±10
stopifnot(s9$reference_kind == "anchor_consensus", s9$reference_from == "锚样本 9 的 consensus", s9$first_site == -9L, identical(s9$guide_sites, c(1L, 20L)))
stopifnot(s9$roi_sequence == substr(AMPLICON, 11, 50), length(s9$center_counts) == 40, length(s9$length_counts) == 41)

s27 <- out[["27#T1"]]
stopifnot(s27$read_source == "BAM", identical(s27$caveat, NANO_INDEL_BAM_CAVEAT))   # 只有 BAM：带提示
stopifnot(s27$reads == 8, s27$with_deletion == 2, s27$length_counts[5] == 2)
stopifnot(is.null(out[["27#T2"]]$error), out[["27#T2"]]$read_source == "BAM")

s44 <- out[["44"]]
stopifnot(s44$read_source == "fastq", s44$reads == 6, s44$with_deletion == 2, s44$length_counts[3] == 2)

stopifnot(identical(out[["45"]]$error, NANO_NO_READS_REASON))
stopifnot(grepl("没有这个样本目录", out[["99"]]$error))

# 锚样本反向交付时，截出来的参考也要按 guide 方向摆正
# （44、45 的合成 consensus 已带编辑、guide 精确匹配不上，所以另造一管未编辑的反向样本 46）
write_sample(root, "46", nano_reverse_complement(AMPLICON))
write_fastq(root, "46", padded(rc_reads))
ref <- nano_indel_reference(Filter(function(s) s$slot == "46", nano_read_package(root)), GUIDE)
stopifnot(ref$anchored_on == "46", grepl(GUIDE, ref$sequence, fixed = TRUE), ref$sequence == AMPLICON)
rev_only <- list(list(file = "46", detections = list(det(GUIDE))))
r46 <- nano_indel_rows(root, rev_only)$samples[["46"]]
stopifnot(r46$roi_sequence == substr(AMPLICON, 11, 50), r46$with_deletion == 2, r46$reference_from == "锚样本 46 的 consensus")

# 一个都匹配不上 guide：整组报错，不猜
bad <- nano_indel_rows(root, list(list(file = "9", detections = list(det("AAAAAAAAAACCCCCCCCCC")))))$samples
stopifnot(grepl("匹配上", bad[["9"]]$error))

# ---- Hub 派来的扩增子（2026-11-05，Hub docs/editr-amplicon-reference.md）----
# 合成「基因组」：扩增子两侧比交付的 60 nt 产物各长 40 nt；参考两侧要被裁到锚样本 consensus 也有的那段
genome_left <- paste(rep("GATC", 10), collapse = ""); genome_right <- paste(rep("CTAG", 10), collapse = "")
hub_amp <- paste0(genome_left, AMPLICON, genome_right)
g_off <- nchar(genome_left) + regexpr(GUIDE, AMPLICON, fixed = TRUE)[[1]] - 1L
with_amp <- function(off = g_off, amp = hub_amp) list(list(file = "9", detections = list(c(det(GUIDE),
  list(amplicon = amp, amplicon_guide_offset = off, amplicon_source = "hg38 chr1:101-120(+)")))))
ra <- nano_indel_rows(root, with_amp())$samples[["9"]]
stopifnot(ra$reference_kind == "hub_amplicon", ra$reference_from == "Hub 扩增子 hg38 chr1:101-120(+)")
stopifnot(ra$reads == 10, ra$with_deletion == 4)                   # 与锚样本截取同样的数：参考被裁回产物范围
ref_amp <- nano_indel_reference(Filter(function(s) s$slot == "9", nano_read_package(root)), GUIDE,
                                amplicon = hub_amp, amplicon_offset = g_off)
stopifnot(ref_amp$sequence == AMPLICON)                             # 不超出 consensus 两端
# 方法版本 6（2026-11-20）：guide 处已被编辑、定不出窗口时，仍按 consensus 两端在扩增子上量出产物边界，
# 参考不伸出产物外——此前按 flank 截，伸出去的那段让「片段跨度 ≥ 参考 × 0.9」把整管读段滤光（读不出）。
edited <- AMPLICON; substr(edited, nchar(LEFT) + 6L, nchar(LEFT) + 7L) <- "TT"   # guide 第 6、7 位 C→T
stopifnot(!grepl(GUIDE, edited, fixed = TRUE))
for (cons in list(edited, nano_reverse_complement(edited))) {
  r6 <- nano_indel_reference(list(list(slot = "E", consensus = cons)), GUIDE, amplicon = hub_amp, amplicon_offset = g_off)
  stopifnot(r6$sequence == AMPLICON, r6$anchored_on == "E")         # 正反交付都裁回产物范围
}
lost <- nano_indel_reference(list(list(slot = "X", consensus = strrep("A", 60))), GUIDE, amplicon = hub_amp, amplicon_offset = g_off)
stopifnot(nchar(lost$sequence) == nchar(hub_amp), lost$anchored_on == "")   # 两端都对不上：仍按 flank 截（扩增子只有这么长）
bad_off <- nano_indel_rows(root, with_amp(off = g_off + 1L))$samples[["9"]]
stopifnot(grepl("差 .* 个碱基", bad_off$error))                      # 采纳的位点与 guide 对不上：说清楚，不猜

# 方法版本 9（2026-11-22，TASK-184）：厂商 consensus 两端带约 25 nt 非基因组尾巴（引物尾巴 / 接头），
# 读段两端也带着它。此前按 consensus 两侧长度裁扩增子，参考在两侧各多伸出 25 nt 产物外的基因组，
# 读段只盖得住 60/110 < 0.9，整管被滤光。现在参考裁回产物（= AMPLICON），读段全数计入。
# 尾巴与扩增子相邻那一位刻意不同（genome_left 以 C 收尾、genome_right 以 C 开头），免得逐位延时偶然多延。
TAIL_L <- paste0(strrep("TTGA", 6), "A"); TAIL_R <- paste0("A", strrep("AGTT", 6))   # 各 25 nt
stopifnot(nchar(TAIL_L) == 25, nchar(TAIL_R) == 25)
tailed <- function(s) paste0(TAIL_L, s, TAIL_R)
write_sample(root, "TL", tailed(AMPLICON))
write_fastq(root, "TL", padded(tailed(c(rep(AMPLICON, 6), rep(with_del(AMPLICON, 26, 3), 4)))))
ref_tl <- nano_indel_reference(Filter(function(s) s$slot == "TL", nano_read_package(root)), GUIDE,
                               amplicon = hub_amp, amplicon_offset = g_off)
stopifnot(ref_tl$anchored_on == "TL", ref_tl$sequence == AMPLICON)  # 定得出窗口：不再带上尾巴那 25 nt
rtl <- nano_indel_rows(root, list(list(file = "TL", detections = list(c(det(GUIDE),
  list(amplicon = hub_amp, amplicon_guide_offset = g_off))))))$samples[["TL"]]
stopifnot(is.null(rtl$error), rtl$reads == 10, rtl$with_deletion == 4)   # 读段全数计入，不被整管滤光
# 定不出窗口（guide 处已编辑）且带尾巴、正反交付：同样裁回产物范围
for (cons in list(tailed(edited), nano_reverse_complement(tailed(edited)))) {
  r9 <- nano_indel_reference(list(list(slot = "E", consensus = cons)), GUIDE, amplicon = hub_amp, amplicon_offset = g_off)
  stopifnot(r9$sequence == AMPLICON, r9$anchored_on == "E")
}
# 端头是测序错（不是尾巴）：逐位延到错处为止，参考略短于产物但仍盖住 guide，不伸出产物外
noisy <- AMPLICON; substr(noisy, 2, 2) <- "T"                       # 第 2 位 C→T 的测序错
sp <- nano_consensus_span_on_amplicon(noisy, hub_amp)
stopifnot(sp$start0 == nchar(genome_left) + 2L, sp$end == nchar(genome_left) + nchar(AMPLICON))

# ---- 进结果：长表与 summary 五列 ----
long <- nano_indel_long_df(out, c("27#T1", "9"))
stopifnot(identical(names(long), c("Table_Name", "Read_Source", "Section", "Key", "Count", "Reads", "Fraction", "Note")))
stopifnot(identical(unique(long$Table_Name)[1:2], c("27#T1", "9")))  # 给定顺序在前，其余自然序
l9 <- long[long$Table_Name == "9", ]
stopifnot(nrow(l9) == 7 + 40 + 41, l9$Count[l9$Key == "with_deletion"] == 4, l9$Fraction[l9$Key == "with_deletion"] == 0.4)
stopifnot(l9$Note[l9$Key == "reference"] == "锚样本 9 的 consensus", is.na(l9$Fraction[l9$Key == "reference"]))
stopifnot(long$Note[long$Table_Name == "27#T1" & long$Key == "reads"] == NANO_INDEL_BAM_CAVEAT)
stopifnot(long$Section[long$Table_Name == "45"] == "error")
sm <- nano_indel_summary_cols(data.frame(Table_Name = c("9", "27#T1", "45"), stringsAsFactors = FALSE), out)
stopifnot(identical(sm$Indel_Read_Source, c("fastq", "BAM", NA)), identical(sm$Indel_Reads, c(10L, 8L, NA)))
stopifnot(sm$Indel_Deletion_Read_Rate[1] == 40, sm$Indel_Deletion_Read_Rate[2] == 25, is.na(sm$Indel_Deletion_Read_Rate[3]))
stopifnot(is.na(sm$Indel_Caveat[1]), sm$Indel_Caveat[2] == NANO_INDEL_BAM_CAVEAT)  # fastq 不发提示

# ---- 后台任务（第 2 步）：fork 子进程算，轮询取进度与结果 ----
wait_job <- function(key, limit = 60) {
  for (i in seq_len(limit * 10)) {
    st <- nano_indel_job_status(key)
    if (!identical(st$status, "running")) return(st)
    Sys.sleep(0.1)
  }
  stop("后台任务超时")
}
stopifnot(is.null(nano_indel_job_status("never_submitted")))          # 没提交过 = NULL（接口回 404）

seen <- character(0)
progress_rows <- nano_indel_rows(root, rows, progress = function(d, t) seen <<- c(seen, sprintf("%d/%d", d, t)),
                                cores = 1)
stopifnot(identical(seen, c("0/5", "1/5", "3/5", "4/5", "5/5")))   # 逐管算：每算完一管报一次（27 号管两条检测一起算完，方法版本 5 按管比对）；99 不在包里不算

# 按管并行（2026-11-06）：结果与逐管顺序算逐字节相同，进度按「一轮几管」报
stopifnot(identical(nano_indel_rows(root, rows, cores = 1)$samples, out))
seen <- character(0)
par_rows <- nano_indel_rows(root, rows, progress = function(d, t) seen <<- c(seen, sprintf("%d/%d", d, t)), cores = 2)
stopifnot(identical(par_rows$samples, out), identical(seen, c("0/5", "3/5", "5/5")))

st <- nano_indel_job_start("job_a", root, rows)
stopifnot(isTRUE(st$ok))
done <- wait_job("job_a")
stopifnot(done$status == "done", identical(done$samples, out))       # 和同步算的一模一样
stopifnot(!file.exists(nano_indel_progress_file("job_a")))

# 同一会话再提交：替换旧任务，不并存
invisible(nano_indel_job_start("job_a", root, rev_only))
stopifnot(identical(names(wait_job("job_a")$samples), "46"))

# 子进程里出错要带回来，不能卡在 running
err <- nano_indel_job_start("job_err", file.path(root, "no_such_dir"), rows)
e <- wait_job("job_err")
stopifnot(e$status == "error", grepl("indel 计算失败", e$error))

# 同时在跑的超过上限：直接回「忙」，不排队（子进程启动加载包要几秒，第二个提交时第一个必然还在跑）
k <- paste0("busy_", seq_len(NANO_INDEL_MAX_JOBS))
for (x in k) stopifnot(isTRUE(nano_indel_job_start(x, root, rows)$ok))
b <- nano_indel_job_start("busy_extra", root, rows)
stopifnot(!isTRUE(b$ok), isTRUE(b$busy))
for (x in k) stopifnot(wait_job(x)$status == "done")

# 子进程被杀：不能永远 running，要报「意外退出」
invisible(nano_indel_job_start("job_kill", root, rows))
for (i in 1:100) { if (!is.na(nano_job_pid(.nano_indel_jobs[["job_kill"]]))) break; Sys.sleep(0.1) }
stopifnot(nano_pid_alive(nano_job_pid(.nano_indel_jobs[["job_kill"]])))  # 还在算时必须判为活着
stopifnot(nano_indel_job_status("job_kill")$status == "running")
invisible(nano_pid_kill(nano_job_pid(.nano_indel_jobs[["job_kill"]])))
kk <- wait_job("job_kill")
stopifnot(kk$status == "error", grepl("意外退出", kk$error))

# ---- 算完收尾进会话缓存（方法版本 4：编辑率与 indel 一次出）；幂等 ----
store <- new.env()
stopifnot(nano_session_finish("job_m", store) == "none")            # 没提交过任务
invisible(nano_indel_job_start("job_m", root, rows, meta = list(template_name = "nano_t")))
stopifnot(nano_session_finish("job_m", store) == "running")         # 还在算：归档要挡
invisible(wait_job("job_m"))
stopifnot(nano_session_finish("job_m", store) == "finished")
m <- store[["job_m"]]
stopifnot(identical(m$kind, "nanopore"), identical(m$template_name, "nano_t"), identical(m$nanopore_rows, rows))
sm_m <- m$analysis$summary_df
stopifnot(all(NANO_INDEL_SUMMARY_COLUMNS %in% names(sm_m)), is.null(m$zip_path), nrow(m$analysis$indel_df) > 0)
stopifnot(sm_m$Indel_Deletion_Read_Rate[sm_m$Table_Name == "9"] == 40)
# 编辑率也在：9 号 fastq 10 条读段，目标位没编辑
stopifnot(sm_m$Target_Position_Edit_Rate[sm_m$Table_Name == "9"] == 0)
stopifnot(nano_session_finish("job_m", store) == "already")

# ---- 2026-11-06 生产 500 的守卫：store 不许有默认值，处理函数调用时必须显式传会话缓存 ----
# 默认值会在全局环境里找 session_results，而它在 plumber 的环境里，单测（显式传 store）测不出来。
stopifnot(identical(formals(nano_session_finish)$store, quote(expr = )))
for (f in c("R/handlers_nanopore.R")) {  # lab-workspace 没有归档 handler
  calls <- grep("nano_session_finish\\(", readLines(f), value = TRUE)
  stopifnot(length(calls) >= 1, all(grepl("session_results", calls)))
}

cat("test_nanopore_indel_session: OK\n")
