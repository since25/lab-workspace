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
DFAR <- pick_del(25, 10); IFAR <- list(after = 97, seq = pick_ins(97, 3))
IEARLY <- list(after = 30, seq = pick_ins(30, 3)); DLATE <- pick_del(97, 3)
I2A <- list(after = 30, seq = pick_ins(30, 3)); I2B <- list(after = 96, seq = pick_ins(96, 1))   # 记在第 97 位，ROI 外
stopifnot(DFAR + 9 < 56)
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
  list(list(dels = list(c(DFAR, 10)), ins = list(IFAR))),     # 前面缺失、后面插入，都在 ROI 外
  # （方法版本 5：离参考末端不到 20 位的大缺失 minimap2 会软剪切而不记缺失，所以这里放在第 25 位附近、10 bp）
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

# ── 方法版本 5：一管多扩增子按片段归属（TASK-159）；方法版本 7：同一读段同一扩增子只取读段上最靠前的一份 ──
REF_B <- rand(150); GUIDE_B <- substr(REF_B, 66, 85)
rc_s <- function(x) as.character(reverseComplement(DNAString(x)))
mid <- function(x) substr(x, 16, nchar(x) - 15)                      # 去掉 make_read 两头的接头
del_a <- make_read(dels = list(c(D3, 3)))
mix <- data.frame(seq = c(
  rep(make_read(), 4),                                               # 4 条单份 A
  paste0(rand(15), mid(make_read()), rand(8), mid(del_a), rand(15)), # A+A：一份干净、一份带 3 bp 缺失
  paste0(rand(15), mid(make_read()), rand(8), rc_s(mid(make_read())), rand(15)),   # A + 反向 A
  paste0(rand(15), REF_B, rand(15)),                                 # 单份 B
  paste0(rand(15), mid(make_read()), rand(8), REF_B, rand(15)),      # A+B
  paste0(rand(15), rand(150), rand(15))                              # 对不上任何参考
), mean_q = 38, stringsAsFactors = FALSE)
mr <- nano_indel_run_multi(mix, list(A = list(ref = REF, guide = GUIDE), B = list(ref = REF_B, guide = GUIDE_B)), "fastq")
stopifnot(mr$A$summary$reads == 7)                                   # 4 + 1 + 1 + 1：方法版本 7 起 A+A 只给 A 一份
stopifnot(mr$B$summary$reads == 2)                                   # 单份 B + A+B 里那份 B
stopifnot(all(mr$A$position$Depth == 7), all(mr$B$position$Depth == 2))
stopifnot(sum(mr$A$per_read$del_len == 3L) == 0)                     # A+A 里带缺失的是第二份：只取靠前那份，缺失不计（取的是位置、不是得分）
stopifnot(mr$A$copies$detected_copies == 9, mr$A$copies$read_copies == 7)   # 检出 9 份（含 A+A 多出的 2 份），计入 7 份
stopifnot(mr$A$copies$contributing_reads == 7, mr$A$copies$concatemer_reads == 3)   # A+A、A+反向A、A+B
stopifnot(mr$B$copies$contributing_reads == 2, mr$B$copies$concatemer_reads == 1)
stopifnot(mr$A$filtered[["too_short"]] == 1)                         # 对不上任何参考的那条
# summary 两列：一行一个扩增子
ss <- list(A = nano_indel_sample_summary(c(mr$A, list(roi_sequence = ""))),
           B = nano_indel_sample_summary(c(mr$B, list(roi_sequence = ""))))
cols <- nano_indel_summary_cols(data.frame(Table_Name = c("A", "B"), stringsAsFactors = FALSE), ss)
stopifnot(identical(cols$Read_Copies, c(7L, 2L)), identical(cols$Indel_Reads, c(7L, 2L)), identical(cols$Detected_Copies, c(9L, 2L)))
stopifnot(identical(cols$Concatemer_Read_Rate, c(round(3 / 7 * 100, 2), 50)))
# 只有一个扩增子时，B 的读段不会被硬凑到 A 上
only_a <- nano_indel_run(mix, REF, GUIDE, "fastq")
stopifnot(only_a$summary$reads == 7, only_a$filtered[["too_short"]] == 2)

# 同一扩增子上的两个窗口（一管两个 guide）：不互相抢读段，两条都拿到全部拷贝；同一段读段不重复算串联
G1 <- substr(REF, 40, 59); G2 <- substr(REF, 90, 109)
win <- nano_indel_run_multi(mix, list(W1 = list(ref = substr(REF, 1, 130), guide = G1),
                                      W2 = list(ref = substr(REF, 21, 150), guide = G2)), "fastq")
stopifnot(win$W1$summary$reads == 7, win$W2$summary$reads == 7)
stopifnot(win$W1$copies$concatemer_reads == 2, win$W2$copies$concatemer_reads == 2)   # A+A、A+反向A（这里没放 B 参考，A+B 只算 1 份）

# 大缺失：220 nt 参考上缺 120 bp（比一侧侧翼还长），整份照计、缺失长度记全
REF_L <- rand(220); G_L <- substr(REF_L, 101, 120)
big <- paste0(substr(REF_L, 1, 50), substr(REF_L, 171, 220))
big_reads <- data.frame(seq = c(rep(paste0(rand(15), REF_L, rand(15)), 3), rep(paste0(rand(15), big, rand(15)), 2)),
                        mean_q = 38, stringsAsFactors = FALSE)
rb <- nano_indel_run(big_reads, REF_L, G_L, "fastq")
stopifnot(rb$summary$reads == 5, sum(rb$per_read$del_len == 120L) == 2, near(rb$summary$with_deletion, 2 / 5))

# 短扩增子串联：接缝处的跨接缝假比对不能多算一份、也不能带出假缺失（2026-11-19 合成演示包里实测出过 2 份）
set.seed(3)
aa <- vapply(1:60, function(i) paste0(rand(12), AMPLICON, rand(6), AMPLICON, rand(12)), "")
ra <- nano_indel_run(data.frame(seq = aa, mean_q = 38, stringsAsFactors = FALSE), AMPLICON, "GGTTACCCGTAAGCTTGACA", "fastq")   # 合成包的 guide（本文件的 GUIDE 已另作他用）
stopifnot(ra$copies$read_copies == 60, ra$copies$detected_copies == 120, ra$copies$concatemer_reads == 60, ra$summary$with_deletion == 0)


# 方法版本 7：同一读段、同一扩增子只取读段上位置最靠前的一份（与比对得分、方向无关）。
# A+A（同向、一正一反）、三份、混合扩增子都只给 A 一份；A+B 各给一份。
set.seed(9)
reads_v7 <- data.frame(seq = c(
  paste0(rand(15), mid(del_a), rand(8), mid(make_read()), rand(15)),                                        # A+A，靠前那份带 3 bp 缺失 → 缺失计入
  paste0(rand(15), mid(make_read()), rand(8), rc_s(mid(del_a)), rand(15)),                                  # A + 反向 A，靠后那份带缺失 → 缺失不计
  paste0(rand(15), mid(make_read()), rand(8), mid(make_read()), rand(8), mid(make_read()), rand(15)),       # 三份同向
  paste0(rand(15), mid(make_read()), rand(8), rc_s(mid(make_read())), rand(8), mid(make_read()), rand(15)), # 两正一反
  paste0(rand(15), mid(make_read()), rand(8), mid(make_read()), rand(8), REF_B, rand(15)),                  # A+A+B
  paste0(rand(15), REF_B, rand(8), mid(make_read()), rand(8), rc_s(mid(make_read())), rand(15)),            # B+A+反向 A
  make_read()                                                                                               # 单份 A
), mean_q = 38, stringsAsFactors = FALSE)
v7 <- nano_indel_run_multi(reads_v7, list(A = list(ref = REF, guide = GUIDE), B = list(ref = REF_B, guide = GUIDE_B)), "fastq")
stopifnot(v7$A$summary$reads == 7, all(v7$A$position$Depth == 7))        # 每条读段给 A 一份
stopifnot(v7$B$summary$reads == 2, all(v7$B$position$Depth == 2))        # A+A+B、B+A+反向A 各给 B 一份
stopifnot(v7$A$copies$detected_copies == 15, v7$A$copies$read_copies == 7)   # 2+2+3+3+2+2+1 份检出，计入 7
stopifnot(v7$B$copies$detected_copies == 2, v7$B$copies$read_copies == 2)
stopifnot(v7$A$copies$concatemer_reads == 6, v7$B$copies$concatemer_reads == 2)   # 串联读段数不因取一份而变
stopifnot(sum(v7$A$per_read$del_len == 3L) == 1)                         # 只有靠前那份带缺失的那条算数

cat("test_nanopore_indel: OK\n")
