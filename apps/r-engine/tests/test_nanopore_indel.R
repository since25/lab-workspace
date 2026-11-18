# 纳米孔 indel 谱（R/nanopore_indel.R）：合成读段回归测试。
# 数据全部在本文件里随机合成（固定种子），不含真实样本或真实序列。
# 用法：在 apps/r-engine 目录下 Rscript tests/test_nanopore_indel.R
suppressMessages(source("R/nanopore_indel.R"))
source("tests/fixtures/nanopore_synth.R")
near <- function(a, b) isTRUE(abs(a - b) < 1e-9)

# ── 合成参考：150 nt，guide 取第 66–85 位，ROI = 56–95 ───────────────────────
set.seed(20261105)
rand <- function(n) paste(sample(c("A", "C", "G", "T"), n, replace = TRUE), collapse = "")
REF <- rand(150)
GUIDE <- substr(REF, 66, 85)
chars <- strsplit(REF, "")[[1]]

# 缺失 / 插入的位置要**无歧义**（比对器在重复碱基里可以把空位左右挪），否则断言位置没意义。
del_ok <- function(s, len) chars[s - 1] != chars[s + len - 1] && chars[s] != chars[s + len]
pick_del <- function(near_pos, len) { for (s in near_pos + 0:20) if (del_ok(s, len)) return(s); stop("找不到无歧义缺失位") }
pick_ins <- function(after, len) {
  for (k in 1:200) { x <- rand(len)
    if (substr(x, 1, 1) != chars[after + 1] && substr(x, len, len) != chars[after]) return(x) }
  stop("找不到无歧义插入序列")
}

# 一条读段的设计：dels = list(c(起, 长)), ins = list(list(after, seq)), subs = list(c(位, 碱基))
make_read <- function(dels = list(), ins = list(), subs = list()) {
  x <- chars
  for (s in subs) x[as.integer(s[1])] <- s[2]
  keep <- rep(TRUE, length(x)); for (d in dels) keep[d[1]:(d[1] + d[2] - 1)] <- FALSE
  out <- character()
  for (i in seq_along(x)) {
    if (keep[i]) out <- c(out, x[i])
    for (z in ins) if (z$after == i) out <- c(out, strsplit(z$seq, "")[[1]])
  }
  paste0(rand(15), paste(out, collapse = ""), rand(15))   # 两头带接头，读段比参考长
}

D1 <- pick_del(75, 1); D3 <- pick_del(68, 3); D26 <- pick_del(44, 26)
D2a <- pick_del(58, 2); D4b <- pick_del(86, 4); DOUT <- pick_del(10, 3); DX <- pick_del(72, 1)
I1 <- list(after = 80, seq = pick_ins(80, 1)); I3 <- list(after = 64, seq = pick_ins(64, 3))
IX <- list(after = 88, seq = pick_ins(88, 1))
# ROI 外的事件，坐标换算错了会被挪进 ROI（deletion() 是读段坐标、insertion() 是参考坐标）
DFAR <- pick_del(20, 26); IFAR <- list(after = 97, seq = pick_ins(97, 3))
IEARLY <- list(after = 30, seq = pick_ins(30, 3)); DLATE <- pick_del(97, 3)
I2A <- list(after = 30, seq = pick_ins(30, 3)); I2B <- list(after = 96, seq = pick_ins(96, 1))   # 记在第 97 位，ROI 外
stopifnot(DFAR + 25 < 56)
stopifnot(D26 <= 56, D26 + 25 >= 56)                       # 26 bp 缺失跨过 ROI 左边界
target_pos <- 75L; target_to <- setdiff(c("A", "C", "G", "T"), chars[target_pos])[1]

design <- c(
  rep(list(list()), 7),                                      # 干净
  list(list(subs = list(c(20, setdiff(c("A","C","G","T"), chars[20])[1])))),   # ROI 外一个错配
  rep(list(list(subs = list(c(target_pos, target_to)))), 2), # 目标位替换：不是 indel
  rep(list(list(dels = list(c(D1, 1)))), 5),
  rep(list(list(dels = list(c(D3, 3)))), 4),
  rep(list(list(ins = list(I1))), 3),
  rep(list(list(ins = list(I3))), 2),
  rep(list(list(dels = list(c(D26, 26)))), 2),
  list(list(dels = list(c(DX, 1)), ins = list(IX))),         # 一删一插
  list(list(dels = list(c(D2a, 2), c(D4b, 4)))),             # 两段缺失，总长 6
  rep(list(list(dels = list(c(DOUT, 3)))), 2),                # 缺失在 ROI 外
  list(list(dels = list(c(DFAR, 26)), ins = list(IFAR))),     # 前面大缺失、后面插入，都在 ROI 外
  list(list(dels = list(c(DLATE, 3)), ins = list(IEARLY))),     # 前面插入、后面缺失，都在 ROI 外
  list(list(ins = list(I2A, I2B)))                           # 两段插入，第二段紧贴 ROI 外
)
seqs <- vapply(design, function(d) do.call(make_read, d), "")
reads <- data.frame(seq = seqs, mean_q = 38, stringsAsFactors = FALSE)
# 要被过滤的：3 条低质量（带大缺失，模拟「低质尾巴富集假缺失」）、2 条太短
noise <- data.frame(seq = c(rep(make_read(dels = list(c(D26, 26))), 3), substr(REF, 1, 120), substr(REF, 20, 140)),
                    mean_q = c(20, 20, 20, 38, 38), stringsAsFactors = FALSE)
all_reads <- rbind(reads, noise)

# ── ROI ───────────────────────────────────────────────────────────────────
roi <- nano_indel_roi(REF, GUIDE)
stopifnot(roi[["start"]] == 56, roi[["end"]] == 95, roi[["guide_start"]] == 66)
stopifnot(identical(nano_indel_roi(REF, as.character(reverseComplement(DNAString(GUIDE)))), roi))  # 反向 guide 同一 ROI
stopifnot(inherits(try(nano_indel_roi(REF, "ACGTACGTACGTACGTACGTAA"), silent = TRUE), "try-error"))

# ── 主流程：计数与百分比精确匹配 ───────────────────────────────────────────
res <- nano_indel_run(all_reads, REF, GUIDE, "fastq")
s <- res$summary
stopifnot(s$reads == 33, res$filtered[["low_quality"]] == 3, res$filtered[["too_short"]] == 2)
stopifnot(near(s$no_indel, 15 / 33))           # 干净 7 + 错配 1 + 目标位替换 2 + ROI 外 5
stopifnot(near(s$with_deletion, 13 / 33))      # 5 + 4 + 2 + 1 + 1
stopifnot(near(s$with_insertion, 6 / 33))      # 3 + 2 + 1
stopifnot(near(s$multi_event, 2 / 33))         # 一删一插、两段缺失
stopifnot(near(s$frameshift, 10 / 33))         # 1 bp 缺失 5、1 bp 插入 3、26 bp 缺失 2

pr <- res$per_read
stopifnot(identical(pr$del_len, c(rep(0L, 10), rep(1L, 5), rep(3L, 4), rep(0L, 5), rep(26L, 2), 1L, 6L,  0L, 0L, 0L, 0L, 0L)))
stopifnot(identical(pr$ins_len, c(rep(0L, 19), rep(1L, 3), rep(3L, 2), 0L, 0L, 1L,  0L, 0L, 0L, 0L, 0L, 0L)))
stopifnot(pr$n_del[28] == 2, pr$del_len[28] == 6, pr$del_center[28] == (D2a + D4b + 3) / 2)                       # 长度谱按 read 总长
stopifnot(all(pr$del_center[11:15] == D1), pr$del_center[25] == D26 + 12.5)

sp <- res$spectrum
stopifnot(identical(sp$length, c(1L, 3L, 6L, 26L)), identical(sp$reads, c(6L, 4L, 1L, 2L)))

# 逐位：缺失计数从设计算出来再比；目标位替换进四碱基、不进缺失；深度 = 四碱基 + 缺失
exp_del <- integer(150)
for (d in design) for (x in d$dels) exp_del[x[1]:(x[1] + x[2] - 1)] <- exp_del[x[1]:(x[1] + x[2] - 1)] + 1L
pos <- res$position
stopifnot(identical(pos$Del, exp_del[56:95]), all(pos$Depth == 33))
stopifnot(pos[[target_to]][pos$Position == target_pos] == 2)
stopifnot(near(s$deletion_share_of_depth, sum(exp_del[56:95]) / (33 * 40)))

# ── 坑 ①：一半读段反向，结果必须一模一样 ─────────────────────────────────────
flip_reads <- all_reads
idx <- seq(1, nrow(flip_reads), by = 2)
flip_reads$seq[idx] <- as.character(reverseComplement(DNAStringSet(flip_reads$seq[idx])))
res2 <- nano_indel_run(flip_reads, REF, GUIDE, "fastq")
stopifnot(identical(res2$summary, res$summary), identical(res2$position, res$position))
stopifnot(identical(res2$per_read[, -1], res$per_read[, -1]))
stopifnot(sum(res2$per_read$flipped) == length(idx[idx <= 33]), !any(res$per_read$flipped))

# ── 从 BAM 取读段：多条参考照收、跳过 secondary / supplementary、反向存的照收 ───
bam_path <- file.path(tempfile("indel_bam_"), "x.bam")
bam_reads <- lapply(seq_len(nrow(all_reads)), function(k) {
  sq <- all_reads$seq[k]; rev <- k %% 3 == 0
  if (rev) sq <- as.character(reverseComplement(DNAString(sq)))
  list(pos = 0L, cigar = sprintf("%dM", nchar(sq)), seq = sq, flag = if (rev) 16L else 0L,
       ref_id = k %% 2L, qual = rep(as.integer(all_reads$mean_q[k]), nchar(sq)))
})
bam_reads <- c(bam_reads, list(
  list(pos = 0L, cigar = "150M", seq = REF, flag = 256L, ref_id = 0L),   # secondary
  list(pos = 0L, cigar = "150M", seq = REF, flag = 2048L, ref_id = 1L)   # supplementary
))
write_bam(bam_path, c(220L, 194L), bam_reads)
from_bam <- nano_bam_reads(bam_path)
stopifnot(nrow(from_bam) == nrow(all_reads), all(from_bam$mean_q == all_reads$mean_q))
res3 <- nano_indel_run(from_bam, REF, GUIDE, "BAM")
stopifnot(identical(res3$summary, res$summary), identical(res3$position, res$position),
          identical(res3$spectrum, res$spectrum))

# 读段来源必须说明；来自 BAM 的结果带固定提示，来自 fastq 的不带（任务书 11.7）
stopifnot(res3$read_source == "BAM", identical(res3$caveat, NANO_INDEL_BAM_CAVEAT), nzchar(res3$caveat))
stopifnot(res$read_source == "fastq", identical(res$caveat, ""))
stopifnot(inherits(try(nano_indel_run(all_reads, REF, GUIDE), silent = TRUE), "try-error"))
stopifnot(inherits(try(nano_indel_run(all_reads, REF, GUIDE, "频率表"), silent = TRUE), "try-error"))

# 质量值缺失（全 0xFF）的读段按低质量过滤，不当成高质量
write_bam(bam_path, 220L, list(list(pos = 0L, cigar = "180M", seq = all_reads$seq[1], qual = rep(255L, nchar(all_reads$seq[1])))))
stopifnot(is.na(nano_bam_reads(bam_path)$mean_q))

# 一管里**一条带缺失的读段都没有**（2026-11-06 生产一管干净样本整管报错「'names' attribute [2] …」）：
# 缺失长度谱是空表，不能炸，要正常回 0。
clean <- data.frame(seq = rep(make_read(), 5), mean_q = 38, stringsAsFactors = FALSE)
rc0 <- nano_indel_run(clean, REF, GUIDE, "fastq")
stopifnot(rc0$summary$reads == 5, rc0$summary$with_deletion == 0, nrow(rc0$spectrum) == 0,
          identical(names(rc0$spectrum), c("length", "reads", "fraction")))
s0 <- nano_indel_sample_summary(rc0)
stopifnot(s0$with_deletion == 0, sum(s0$length_counts) == 0, sum(s0$center_counts) == 0)

cat("test_nanopore_indel: OK\n")
