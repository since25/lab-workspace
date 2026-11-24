# 纳米孔一管多簇交付包：每管读全部簇、按打分挑一致性序列（方法版本 8，EditR TASK-170 / Hub TASK-169）。
# 两仓约定见 Hub docs/editr-nanopore-multi-cluster.md。数据全部合成（fixtures/nanopore_synth.R 的 60 nt 扩增子
# 加一段随机的「别的扩增子」），不含真实包、真实 guide 与样品名。
# 用法：在 apps/r-engine 目录下 Rscript tests/test_nanopore_multi_cluster.R
suppressMessages({ source("R/nanopore.R"); source("R/nanopore_indel.R") })
source("tests/fixtures/nanopore_synth.R")

set.seed(170)
rand_seq <- function(n) paste(sample(c("A", "C", "G", "T"), n, replace = TRUE), collapse = "")
OTHER <- rand_seq(60)                       # 同一管里的另一个扩增子，与 AMPLICON 无关
stopifnot(!grepl(GUIDE, OTHER, fixed = TRUE))
pad <- function(s) paste0(READ_PAD_L, s, READ_PAD_R)
with_del <- function(seq, from, len) paste0(substr(seq, 1, from - 1), substr(seq, from + len, nchar(seq)))

write_fastq <- function(root, slot, seqs) {
  d <- file.path(root, slot, NANO_FASTQ_DIR); dir.create(d, recursive = TRUE, showWarnings = FALSE)
  lines <- unlist(lapply(seq_along(seqs), function(i) c(sprintf("@r%d", i), seqs[i], "+", strrep("I", nchar(seqs[i])))))
  writeLines(lines, file.path(d, paste0(slot, ".fastq")))
}
fasta <- function(path, seqs, nums) {
  dir.create(dirname(path), recursive = TRUE, showWarnings = FALSE)
  writeLines(unlist(lapply(seq_along(seqs), function(i)
    c(sprintf(">Clust_%d.1.1|len:%d|num:%d|ratio:0.5|complete:Yes|sus:0", i - 1L, nchar(seqs[i]), nums[i]), seqs[i]))), path)
}

# 一管：别的扩增子的簇在文件名排序里排第一（`_1`），本扩增子在 `_2`，另有一个多记录的合并文件（`.fasta`，
# radix 排序排最前，且合并文件里别的扩增子写在前面）。读段：本扩增子 n_on 条、别的扩增子 n_off 条。
# `on_seq` 是这一管本扩增子的一致性序列（可带编辑 / 缺失），读段与它一致。
write_multi <- function(root, slot, on_seq, n_on = 30L, n_off = 60L, merged = TRUE, singles = TRUE) {
  sdir <- file.path(root, slot, "Sequences")
  if (singles) {
    fasta(file.path(sdir, paste0(slot, "_1.fasta")), OTHER, n_off)
    fasta(file.path(sdir, paste0(slot, "_2.fasta")), on_seq, n_on)
  }
  if (merged) fasta(file.path(sdir, paste0(slot, ".fasta")), c(OTHER, on_seq), c(n_off, n_on))
  dir.create(file.path(root, slot, "Suspious_sites"), recursive = TRUE, showWarnings = FALSE)
  write_fastq(root, slot, pad(c(rep(on_seq, n_on), rep(OTHER, n_off))))
}

det <- function(extra = list()) c(list(target = "T1", guide = GUIDE, target_position = TARGET_SITE,
                                       target_base = "C", edited_base = "T"), extra)
rows_of <- function(slots, extra = list()) lapply(slots, function(s) list(file = s, detections = list(det(extra))))
new_root <- function() { r <- file.path(tempfile("multi_"), "order_PROJ-001"); dir.create(r, recursive = TRUE); r }

# ---- 读簇：合并文件拆成单条、与单簇文件去重、排序 radix ----
root <- new_root()
write_multi(root, "1", AMPLICON)
cl <- nano_sample_clusters(file.path(root, "1", "Sequences"))
stopifnot(length(cl) == 2, cl[[1]]$sequence == OTHER, cl[[2]]$sequence == AMPLICON, cl[[2]]$reads == 30L)
pkg <- nano_read_package(root, counts = FALSE)
stopifnot(pkg[[1]]$consensus == OTHER)                               # 未挑簇前就是第一个簇，不再是两条拼起来
stopifnot(nchar(pkg[[1]]$consensus) == 60)

# ---- ① 错的簇排在第一、合并文件存在、不贴参比：每管挑对簇，读段只计本扩增子 ----
root <- new_root()
for (s in c("1", "2", "3")) write_multi(root, s, AMPLICON, n_on = 20L + as.integer(s))
picked <- nano_pick_clusters(nano_read_package(root, counts = FALSE), GUIDE)
stopifnot(all(vapply(picked, function(s) s$consensus == AMPLICON, logical(1))))
out <- nano_indel_rows(root, rows_of(c("1", "2", "3")), cores = 1L)
for (s in c("1", "2", "3")) {
  x <- out$samples[[s]]
  stopifnot(is.null(x$error), x$reads == 20L + as.integer(s), x$reference_kind == "anchor_consensus")
}
an <- nano_analyze_rows(root, rows_of(c("1", "2", "3")), reads = out)
stopifnot(nrow(an$summary_df) == 3, all(!nzchar(an$summary_df$Skipped_Reason)))

# 只有合并文件（没有单簇文件）同样成立
root <- new_root()
write_multi(root, "1", AMPLICON, singles = FALSE)
x <- nano_indel_rows(root, rows_of("1"), cores = 1L)$samples[["1"]]
stopifnot(is.null(x$error), x$reads == 30L)

# ---- ② 部分样本 guide 处被编辑（替换）、不贴参比：锚取未编辑那管，被编辑的管按 guide 两侧挑对簇 ----
edited <- AMPLICON; substr(edited, nchar(LEFT) + 6L, nchar(LEFT) + 8L) <- "TTT"
root <- new_root()
write_multi(root, "1", AMPLICON)
write_multi(root, "2", edited, n_on = 40L)
write_multi(root, "3", nano_reverse_complement(edited), n_on = 25L)     # 反向交付
picked <- nano_pick_clusters(nano_read_package(root, counts = FALSE), GUIDE)
stopifnot(picked[[2]]$consensus == edited, picked[[3]]$consensus == nano_reverse_complement(edited))
out <- nano_indel_rows(root, rows_of(c("1", "2", "3")), cores = 1L)
stopifnot(out$samples[["2"]]$reads == 40L, out$samples[["3"]]$reads == 25L)
an <- nano_analyze_rows(root, rows_of(c("1", "2", "3")), reads = out)
s2 <- an$summary_df[an$summary_df$Table_Name == "2", ]
stopifnot(nrow(s2) == 1, !nzchar(s2$Skipped_Reason), s2$Target_Position_Edit_Rate == 100)

# ---- ③ 整批 guide 处大缺失：不贴参比报定不出窗口并提示贴参比；贴参比后每管挑对簇、读出 ----
big_del <- with_del(AMPLICON, nchar(LEFT) + 3L, 12L)
root <- new_root()
for (s in c("1", "2")) write_multi(root, s, big_del, n_on = 30L + as.integer(s))
no_ref <- nano_indel_rows(root, rows_of(c("1", "2")), cores = 1L)$samples
stopifnot(grepl("贴参比", no_ref[["1"]]$error))
ref_extra <- list(amplicon = AMPLICON, amplicon_guide_offset = nchar(LEFT), amplicon_source = "本地参比")
picked <- nano_pick_clusters(nano_read_package(root, counts = FALSE), GUIDE, AMPLICON, nchar(LEFT))
stopifnot(all(vapply(picked, function(s) s$consensus == big_del, logical(1))))
with_ref <- nano_indel_rows(root, rows_of(c("1", "2"), ref_extra), cores = 1L)$samples
for (s in c("1", "2")) {
  x <- with_ref[[s]]
  stopifnot(is.null(x$error), x$reads == 30L + as.integer(s), x$reference_from == "本地参比", x$with_deletion == x$reads)
}

# 参比打分：盖不住 guide 的簇不算分（只与参比一侧共有短序列的残片挑不上）
half <- substr(AMPLICON, 1, nchar(LEFT) + 5L)                         # 只有 guide 左侧那段
rk <- substring(AMPLICON, 1:(60 - 14), 15:60)
stopifnot(nano_cluster_ref_score(half, rk, nchar(LEFT) + 1L, nchar(LEFT) + 20L) == 0L,
          nano_cluster_ref_score(AMPLICON, rk, nchar(LEFT) + 1L, nchar(LEFT) + 20L) > 0L)
# 并列取读段数多的
tie <- nano_best_cluster(list(list(sequence = "A", reads = 5L), list(sequence = "B", reads = 9L)), c(3L, 3L))
stopifnot(tie$sequence == "B")

# ---- ④ 与语言设置无关：zh_CN 与 C 两种排序规则下结果逐字相同 ----
root <- new_root()
for (s in c("1", "2", "3")) write_multi(root, s, AMPLICON, n_on = 10L * as.integer(s))
run <- function(loc) {
  old <- Sys.getlocale("LC_COLLATE")
  on.exit(Sys.setlocale("LC_COLLATE", old))
  if (!nzchar(suppressWarnings(Sys.setlocale("LC_COLLATE", loc)))) return(NULL)
  out <- nano_indel_rows(root, rows_of(c("1", "2", "3")), cores = 1L)
  nano_analyze_rows(root, rows_of(c("1", "2", "3")), reads = out)$summary_df
}
a <- run("C"); b <- run("zh_CN.UTF-8")
stopifnot(!is.null(a))
if (!is.null(b)) stopifnot(identical(a, b)) else message("本机没有 zh_CN.UTF-8，跳过语言对比")

# ---- 一管只有一个簇：挑簇什么都不动 ----
root <- make_package(with_reads = FALSE)
pkg <- nano_read_package(root, counts = FALSE)
stopifnot(identical(nano_pick_clusters(pkg, GUIDE), pkg))

cat("test_nanopore_multi_cluster: OK\n")
