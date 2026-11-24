# 纳米孔 indel 谱：逐 read 比对到设计参考，按 read 统计缺失 / 插入（2026-11-05 原型落地）。
#
# 2026-11-06 起（方法版本 4，Hub docs/editr-nanopore-unified-reads.md）这里的读段比对是纳米孔**唯一**的数据来源：
# 同一次比对同时出 indel 与编辑率要用的逐位计数（`table`），由 `POST /api/nanopore/analyze` 在后台子进程里算、
# `GET` 同路径取进度与结果。口径与实测见 `docs/indel-spectrum-task-brief.md` 第 11、12 节。
#
# 和 `R/nanopore.R` 旧那条（`nano_read_package` 默认读的厂商逐位计数）的区别：那边参考是**每管自己的 consensus**，
# 编辑强的管被高估、consensus 长短不一的管整管跳过；这里所有管比对到**同一条参考**，所以多簇交付、
# consensus 吸收了固定缺失这些情况在这条链路上不存在（任务书 12.4、12.8）。
#
# 2026-11-19 起（方法版本 5，TASK-159）比对器换成 minimap2，按拷贝计；口径见 NANO_INDEL_PARAMS 上方说明。
#
# 必须照做、实测踩过的坑：
#   ① 读段正反两个方向都有（真包约一半是反向）——minimap2 两条链都比，SAM 的 0x10 记方向。
#   ② 质量过滤阈值会把「无缺失读段」比例整体挪约 8 个百分点，比比对参数敏感得多，
#      所以它进 `NANO_INDEL_PARAMS`，改了就是改口径。
#   ③ 从 BAM 取读段只跳过 secondary / supplementary（flag 0x900）；**BAM 里有几条参考都收**——
#      `nano_read_bam()` 遇到多条参考直接 stop()，这里不能复用它（任务书 12.15）。

library(Biostrings)

# 方法口径。改任何一项都会让同样的输入算出不同的数。
# 2026-11-19 起（方法版本 5，TASK-159）比对器从 pwalign 整体换成 minimap2：
#   - 一管里所有扩增子参考放进**同一个索引**，读段的每个比对片段自己找归属（bc-A / bc-B / bc-A+B / bc-A+A 都能分开）；
#   - 串联读段（方法版本 7 起）：同一读段、同一扩增子只取读段上位置最靠前的一份计入深度（bc-A+A 给 A 贡献 1 份；
#     方法版本 5、6 是每个合格片段各算一份，给 A 贡献 2 份）；检出的拷贝总数另记在 Detected_Copies；
#   - 合格片段 = 在参考上的跨度 ≥ 参考长 × min_ref_cov，且完整盖住 ROI；对不上任何参考的片段不计。
NANO_INDEL_PARAMS <- list(
  aligner      = "minimap2",
  preset       = "map-ont",
  # 短扩增子 + 大缺失要靠这几项（2026-11-19 合成数据实测，见 docs/metrics.md「方法版本 5」）：
  # 默认 map-ont 在 60 nt 扩增子上带缺失的读段大半比不上；在 220 nt 参考上，比侧翼还长的缺失（≥120 bp）
  # 会被拆成两截、整份不计。小种子（-k 8 -w 3）+ 低门槛（-m 20 -s 30）+ 长空位不按长度加罚（-O 4,12 -E 2,0）后
  # 0–150 bp 缺失全部比上。
  extra        = c("-k", "8", "-w", "3", "-m", "20", "-s", "30", "-O", "4,12", "-E", "2,0"),
  min_mean_q   = 35,   # 读段平均质量下限（Phred），按整条读段算
  min_ref_cov  = 0.9,  # 片段在参考上的跨度至少占参考长这么多（缺失在跨度之内，不会被它误伤）
  roi_flank    = 10,   # ROI = guide 两侧各加这么多 nt
  ref_flank    = 100   # 从锚样本 consensus 上截参考时，guide 两侧各取这么多 nt（任务书 11.8）
)

# minimap2 可执行文件：环境变量 EDITR_MINIMAP2 优先，否则在 PATH 里找。
nano_minimap2_bin <- function() {
  b <- Sys.getenv("EDITR_MINIMAP2", "")
  if (!nzchar(b)) b <- Sys.which("minimap2")[[1]]
  if (!nzchar(b) || !file.exists(b)) stop("服务器上找不到 minimap2（可设环境变量 EDITR_MINIMAP2 指向它）")
  b
}

# 厂商交付包里每管原始读段的目录（本地上传才有；Hub 派发不送）。
NANO_FASTQ_DIR <- "fastq"

# 读段来自厂商 BAM 时随结果一起出现的提示（任务书 11.7、12.17）。
# 厂商 BAM 会丢一部分读段，实测 18 管里有 2 管丢光了 ≥20 bp 的缺失读段；从 BAM 本身看不出丢没丢。
NANO_INDEL_BAM_CAVEAT <- "读段来自测序公司的 BAM 文件，其中可能缺少部分大缺失读段，大缺失比例与缺失率可能偏低。"

# ── 从 BAM 取读段 ─────────────────────────────────────────────────────────
#
# 返回 data.frame(name, seq, mean_q)。`seq` 是 BAM 里存的方向（反向比对的读段存的是
# 反向互补），不还原——后面反正正反都比。质量值全是 0xFF（缺失）的读段 mean_q 记 NA。
# 2026-11-05 真包 12 管实测：与 fastq 共有的读段逐字节一致、无硬剪切。
nano_bam_reads <- function(path) {
  con <- gzfile(path, "rb")
  chunks <- list()
  repeat {
    piece <- readBin(con, "raw", n = 4e6)
    if (length(piece) == 0) break
    chunks[[length(chunks) + 1L]] <- piece
  }
  close(con)
  b <- unlist(chunks, use.names = FALSE)
  if (length(b) < 12 || !identical(b[1:4], as.raw(c(0x42, 0x41, 0x4d, 0x01)))) stop("不是 BAM 文件")
  le <- function(o, n = 1L) readBin(b[o + seq_len(4L * n)], "integer", n = n, size = 4L, endian = "little")
  o <- 4L
  o <- o + 4L + le(o)                       # 头文本
  n_ref <- le(o); o <- o + 4L
  for (i in seq_len(n_ref)) o <- o + 4L + le(o) + 4L   # 每条参考：名字 + 长度
  nib <- strsplit("=ACMGRSVTWYHKDBN", "")[[1]]
  names <- character(); seqs <- character(); qs <- numeric()
  total <- length(b)
  while (o + 4L <= total) {
    block <- le(o)
    if (is.na(block) || block < 32L || o + 4L + block > total) stop("BAM 记录不完整")
    fixed <- le(o + 4L, 8L)
    l_name <- as.integer(b[o + 4L + 9L])
    n_cigar <- readBin(b[o + 4L + 13:14], "integer", size = 2L, signed = FALSE, endian = "little")
    flag <- readBin(b[o + 4L + 15:16], "integer", size = 2L, signed = FALSE, endian = "little")
    l_seq <- fixed[5]
    q <- o + 4L + 32L
    o <- o + 4L + block
    if (bitwAnd(flag, 0x900L) != 0L || l_seq <= 0L) next
    name <- rawToChar(b[q + seq_len(l_name - 1L)])
    q <- q + l_name + 4L * n_cigar
    packed <- as.integer(b[q + seq_len((l_seq + 1L) %/% 2L)])
    q <- q + (l_seq + 1L) %/% 2L
    qual <- as.integer(b[q + seq_len(l_seq)])
    names <- c(names, name)
    seqs <- c(seqs, paste(nib[as.vector(rbind(bitwShiftR(packed, 4L), bitwAnd(packed, 15L)))[seq_len(l_seq)] + 1L],
                          collapse = ""))
    qs <- c(qs, if (all(qual == 255L)) NA_real_ else mean(qual))
  }
  data.frame(name = names, seq = seqs, mean_q = qs, stringsAsFactors = FALSE)
}

# ── ROI：guide 在参考里的位置 ± flank ─────────────────────────────────────
# guide 正向或反向互补在参考里必须**恰好命中一次**，否则 stop()。
nano_indel_roi <- function(ref, guide, flank = NANO_INDEL_PARAMS$roi_flank) {
  ref <- toupper(ref); guide <- toupper(guide)
  hits <- c(gregexpr(guide, ref, fixed = TRUE)[[1]],
            gregexpr(as.character(reverseComplement(DNAString(guide))), ref, fixed = TRUE)[[1]])
  hits <- unique(hits[hits > 0])
  if (length(hits) == 0) stop("guide 在参考序列里找不到（正反向都试过）")
  if (length(hits) > 1) stop(sprintf("guide 在参考序列里命中 %d 处，无法定 ROI", length(hits)))
  c(start = max(1L, hits - flank), end = min(nchar(ref), hits + nchar(guide) - 1L + flank),
    guide_start = hits, guide_end = hits + nchar(guide) - 1L)
}

# ── 主流程（方法版本 5：minimap2，按拷贝计）──────────────────────────────
#
# 一次比对、多条参考：`nano_minimap2_segments()` 把一管的读段比到这管所有扩增子参考上，
# 返回每个比对片段（primary + supplementary；secondary 不要）。一条串联读段会出几个片段，
# 每个合格片段就是一份**拷贝**，各自计入它归属的那条参考。
#
# reads：data.frame(seq, mean_q)（来自 nano_fastq_reads / nano_bam_reads，或测试里直接造）。
# refs ：具名字符向量，名字 = 参考编号，值 = 参考序列。
# 返回 list(segments = data.frame(read, ref, flag, pos, cigar, seq), passed = 过了质量线的读段下标, low_quality = 条数)
nano_minimap2_segments <- function(reads, refs, params = NANO_INDEL_PARAMS) {
  keep <- !is.na(reads$mean_q) & reads$mean_q >= params$min_mean_q
  passed <- which(keep)
  empty <- data.frame(read = integer(0), ref = character(0), flag = integer(0), pos = integer(0),
                      cigar = character(0), seq = character(0), score = numeric(0), stringsAsFactors = FALSE)
  out <- list(segments = empty, passed = passed, low_quality = sum(!keep))
  if (length(passed) == 0) return(out)
  dir <- tempfile("nano_mm2_"); dir.create(dir)
  on.exit(unlink(dir, recursive = TRUE), add = TRUE)
  ref_fa <- file.path(dir, "ref.fa"); read_fa <- file.path(dir, "reads.fa"); sam <- file.path(dir, "out.sam")
  writeLines(paste0(">", names(refs), "\n", toupper(refs)), ref_fa)
  writeLines(paste0(">", passed, "\n", reads$seq[passed]), read_fa)
  # -Y：supplementary 也用软剪切，SEQ 是整条读段，CIGAR 才能从头走；--secondary=no：同一段读段只留一个归属。
  # -t 1：并行在 R 这边按管 fork，每管一个线程。
  rc <- system2(nano_minimap2_bin(),
                c("-a", "-x", params$preset, params$extra, "-Y", "--secondary=no", "-t", "1", shQuote(ref_fa), shQuote(read_fa)),
                stdout = sam, stderr = file.path(dir, "log.txt"))
  if (!identical(as.integer(rc), 0L)) {
    stop(paste("minimap2 比对失败：", paste(tail(readLines(file.path(dir, "log.txt"), warn = FALSE), 3), collapse = " ")))
  }
  lines <- readLines(sam, warn = FALSE)
  lines <- lines[!startsWith(lines, "@")]
  if (length(lines) == 0) return(out)
  f <- do.call(rbind, lapply(strsplit(lines, "\t", fixed = TRUE), `[`, 1:10))
  flag <- as.integer(f[, 2])
  as_tag <- suppressWarnings(as.numeric(sub("^.*\tAS:i:(-?[0-9]+).*$", "\\1", lines)))   # 比对得分，去重时用
  ok <- bitwAnd(flag, 0x104L) == 0L & f[, 6] != "*"     # 去掉未比上（0x4）与 secondary（0x100）
  out$segments <- data.frame(read = as.integer(f[ok, 1]), ref = f[ok, 3], flag = flag[ok],
                             pos = as.integer(f[ok, 4]), cigar = f[ok, 6], seq = f[ok, 10],
                             score = as_tag[ok], stringsAsFactors = FALSE)
  out
}

# 把片段的 CIGAR 拆成一行一个操作：seg（片段下标）、op、len、q_start（读段上 1 起）、r_start（参考上 1 起）。
nano_cigar_ops <- function(seg) {
  if (nrow(seg) == 0) return(data.frame(seg = integer(0), op = character(0), len = integer(0),
                                        q_start = integer(0), r_start = integer(0)))
  m <- regmatches(seg$cigar, gregexpr("[0-9]+[MIDNSHP=X]", seg$cigar))
  id <- rep(seq_along(m), lengths(m)); tok <- unlist(m, use.names = FALSE)
  op <- substr(tok, nchar(tok), nchar(tok)); len <- as.integer(substr(tok, 1L, nchar(tok) - 1L))
  qc <- len * (op %in% c("M", "I", "S", "=", "X")); rc <- len * (op %in% c("M", "D", "N", "=", "X"))
  q_before <- ave(qc, id, FUN = cumsum) - qc; r_before <- ave(rc, id, FUN = cumsum) - rc
  data.frame(seg = id, op = op, len = len, q_start = q_before + 1L, r_start = seg$pos[id] + r_before,
             stringsAsFactors = FALSE)
}

# 一条参考、它名下的合格片段 → 与此前同形的结果（per_read 现在一行一份拷贝）。
# 返回 list：
#   per_read  —— 一行一份**计入的拷贝**：是否反向、读段下标、ROI 内缺失 / 插入的事件数与总长、缺失中心
#   position  —— ROI 每一位的 A/C/G/T/Del 计数与深度（深度 = 四碱基 + 缺失，插入不进深度，
#                与 `R/nanopore.R` 的逐位口径同形，见任务书 11.2）
#   table     —— 参考全长的逐位计数，列形与厂商频率表一致（`nano_read_site` 直接读）
#   summary   —— 分母 = 计入的拷贝数（含带 indel 的那群，任务书 11.1）
#   filtered  —— too_short：过了质量线、却没有任何片段完整对上这管任一参考的读段；low_quality：质量不够的读段
#   copies    —— read_copies（计入深度的拷贝数）/ detected_copies（取一份之前检出的，由 nano_indel_run_multi 补上）/
#                contributing_reads / concatemer_reads（见 nano_indel_summary_cols）
#
# 计数口径（与方法版本 4 相同）：
#   - 与 ROI 有任何重叠的缺失按**全长**计入（一段 26 bp 的缺失只露出一半也记 26）；
#   - 插入记在它**之后**那一位参考上，落在 ROI 内才计；
#   - 长度谱按**每份拷贝的缺失总长**，不是单个空位长度——噪声会把一段真缺失切成两段
#     （任务书 12.8 实测 16 + 9 = 25）。
nano_indel_from_segments <- function(seg, ref, guide, read_source, filtered, copies_per_read, params = NANO_INDEL_PARAMS) {
  read_source <- match.arg(read_source, c("BAM", "fastq"))
  ref <- toupper(ref); L <- nchar(ref)
  roi <- nano_indel_roi(ref, guide, params$roi_flank)
  if (nrow(seg) == 0) stop("过滤后没有读段")
  ops <- nano_cigar_ops(seg)

  # 逐位碱基：把 M/=/X 展开到参考坐标，缺失记 "-"。所有片段的 SEQ 拼成一串，一次取字。
  allc <- strsplit(paste(seg$seq, collapse = ""), "")[[1]]
  off <- cumsum(nchar(seg$seq)) - nchar(seg$seq)
  al <- ops[ops$op %in% c("M", "=", "X"), ]; dl <- ops[ops$op == "D", ]
  k_al <- sequence(al$len) - 1L; k_dl <- sequence(dl$len) - 1L
  pos_al <- rep(al$r_start, al$len) + k_al
  base_al <- toupper(allc[rep(off[al$seg] + al$q_start, al$len) + k_al])
  pos_dl <- rep(dl$r_start, dl$len) + k_dl
  cnt <- function(p) tabulate(p[p >= 1L & p <= L], nbins = L)
  ins <- ops[ops$op == "I", ]
  table <- data.frame(Position = seq_len(L),
                      A_num = cnt(pos_al[base_al == "A"]), C_num = cnt(pos_al[base_al == "C"]),
                      G_num = cnt(pos_al[base_al == "G"]), T_num = cnt(pos_al[base_al == "T"]),
                      Del_num = cnt(pos_dl), Ins_num = cnt(ins$r_start))
  table$Depth <- table$A_num + table$C_num + table$G_num + table$T_num + table$Del_num
  span <- roi[["start"]]:roi[["end"]]
  position <- data.frame(Position = span, A = table$A_num[span], C = table$C_num[span], G = table$G_num[span],
                         T = table$T_num[span], Del = table$Del_num[span])
  position$Depth <- position$A + position$C + position$G + position$T + position$Del

  # 逐拷贝的 ROI 内事件
  ev <- rbind(data.frame(seg = dl$seg, ref_start = dl$r_start, ref_end = dl$r_start + dl$len - 1L, width = dl$len, is_ins = rep(FALSE, nrow(dl))),
              data.frame(seg = ins$seg, ref_start = ins$r_start, ref_end = ins$r_start, width = ins$len, is_ins = rep(TRUE, nrow(ins))))
  ev <- ev[ifelse(ev$is_ins, ev$ref_start >= roi[["start"]] & ev$ref_start <= roi[["end"]],
                  ev$ref_start <= roi[["end"]] & ev$ref_end >= roi[["start"]]), ]
  n <- nrow(seg)
  tally <- function(x, idx) { out <- numeric(n); if (any(idx)) { s <- rowsum(x[idx], ev$seg[idx]); out[as.integer(rownames(s))] <- s }; out }
  d <- !ev$is_ins
  lo <- rep(NA_real_, n); hi <- rep(NA_real_, n)
  if (any(d)) {
    lo[sort(unique(ev$seg[d]))] <- tapply(ev$ref_start[d], ev$seg[d], min)
    hi[sort(unique(ev$seg[d]))] <- tapply(ev$ref_end[d], ev$seg[d], max)
  }
  per_read <- data.frame(
    flipped = bitwAnd(seg$flag, 16L) != 0L,
    read = seg$read,
    n_del = as.integer(tally(rep(1, nrow(ev)), d)),
    del_len = as.integer(tally(ev$width, d)),
    del_center = (lo + hi) / 2,
    n_ins = as.integer(tally(rep(1, nrow(ev)), ev$is_ins)),
    ins_len = as.integer(tally(ev$width, ev$is_ins))
  )

  has_del <- per_read$n_del > 0; has_ins <- per_read$n_ins > 0
  summary <- list(
    reads = n,
    no_indel = sum(!has_del & !has_ins) / n,
    with_deletion = sum(has_del) / n,
    with_insertion = sum(has_ins) / n,
    multi_event = sum(per_read$n_del + per_read$n_ins >= 2) / n,
    frameshift = sum((has_del | has_ins) & (per_read$del_len - per_read$ins_len) %% 3 != 0) / n,
    deletion_share_of_depth = sum(position$Del) / sum(position$Depth)
  )
  # 注意 一条带缺失的拷贝都没有时 table() 是空表，as.data.frame 只回 1 列，直接改名会炸
  # （2026-11-06 生产一管干净样本整管报错）。空的时候显式给 0 行。
  spectrum <- if (any(has_del)) {
    sp <- as.data.frame(table(length = per_read$del_len[has_del]), stringsAsFactors = FALSE)
    names(sp) <- c("length", "reads")
    sp
  } else data.frame(length = character(0), reads = integer(0), stringsAsFactors = FALSE)
  spectrum$length <- as.integer(spectrum$length)
  spectrum$fraction <- spectrum$reads / n

  contributing <- unique(seg$read)
  copies <- list(read_copies = n, contributing_reads = length(contributing),
                 concatemer_reads = sum(copies_per_read[as.character(contributing)] >= 2L))
  list(per_read = per_read, position = position, table = table, summary = summary, spectrum = spectrum,
       roi = roi, filtered = filtered, copies = copies, params = params, read_source = read_source,
       caveat = if (read_source == "BAM") NANO_INDEL_BAM_CAVEAT else "")
}

# 两条参考是不是同一扩增子上的窗口：共享任一 25 nt 精确子串就算（同一管两个 guide 落在同一扩增子上时，
# 两条参考是同一段序列的不同截取，不能互相抢读段）。
nano_refs_overlap <- function(refs, k = 25L) {
  km <- lapply(refs, function(x) { n <- nchar(x); if (n < k) x else unique(substring(x, 1:(n - k + 1L), k:n)) })
  n <- length(refs); ov <- diag(TRUE, n)
  for (i in seq_len(n)) for (j in seq_len(n)) if (i < j) ov[i, j] <- ov[j, i] <- any(km[[i]] %in% km[[j]])
  ov
}

# 片段在读段上的区间（换回读段原始方向，1 起闭区间）。反向片段的 SEQ 是反向互补，要翻回来。
nano_segment_query_span <- function(seg) {
  lead <- as.integer(ifelse(grepl("^[0-9]+S", seg$cigar), sub("^([0-9]+)S.*$", "\\1", seg$cigar), "0"))
  qc <- vapply(regmatches(seg$cigar, gregexpr("[0-9]+[MI=X]", seg$cigar)),
               function(x) sum(as.integer(sub("[MI=X]$", "", x))), numeric(1))
  qs <- lead + 1L; qe <- lead + qc; len <- nchar(seg$seq)
  rev <- bitwAnd(seg$flag, 16L) != 0L
  data.frame(qs = ifelse(rev, len - qe + 1L, qs), qe = ifelse(rev, len - qs + 1L, qe))
}

# 同一条读段、同一条参考上的片段去重：按比对得分从高到低取，读段上的区间一半以上已被得分更高的片段占住的丢掉。
# 起因（2026-11-19 合成串联读段实测）：低门槛下 minimap2 会在两份拷贝的接缝处多给一条跨接缝的假比对，
# 跨度够长、能过覆盖度线，不去重就会多算一份、还带出一个假缺失。
nano_dedupe_segments <- function(seg) {
  if (nrow(seg) < 2) return(seg)
  sp <- nano_segment_query_span(seg)
  keep <- logical(nrow(seg))
  for (idx in split(seq_len(nrow(seg)), seg$read)) {
    taken <- integer(0)
    for (i in idx[order(-seg$score[idx], idx)]) {
      q <- sp$qs[i]:sp$qe[i]
      if (sum(q %in% taken) <= 0.5 * length(q)) { keep[i] <- TRUE; taken <- c(taken, q) }
    }
  }
  seg[keep, , drop = FALSE]
}

# 同一条读段、同一条参考上有多份合格拷贝时，只留读段上位置最靠前的一份（方法版本 7，用户 2026-11-20 拍板方案一）。
# 为什么：串联读段里两份拷贝不是独立观察——反向的那份大概率是同一分子的另一条链（2026-11-20 实测：
# 反向串联读段里两份拷贝的编辑状态一致率比独立时高约 15 个百分点，同向基本独立）；业内的深度口径也是「一条读段一次」。
# 为什么按位置、不按得分：带缺失的拷贝比对得分更低，按得分取会系统性地挑走没缺失的那份，让缺失率偏低。
# 位置是读段坐标（反向片段已换回读段原方向），与方向、与内容无关。
# 一管多扩增子时每条参考各自取：A+B 给 A 一份、给 B 一份（不同位点，不构成重复观察）。
nano_first_copy_per_read <- function(seg) {
  if (nrow(seg) < 2) return(seg)
  sp <- nano_segment_query_span(seg)
  ord <- order(seg$read, sp$qs, -seg$score)
  seg[sort(ord[!duplicated(seg$read[ord])]), , drop = FALSE]
}

# 一条读段有几份拷贝：读段上的区间重叠过半的算同一份（同一段落在两条重叠参考上不重复计）。
nano_copies_per_read <- function(seg, passed) {
  out <- setNames(integer(length(passed)), passed)
  if (nrow(seg) == 0) return(out)
  sp <- cbind(read = seg$read, nano_segment_query_span(seg))
  for (r in split(sp, sp$read)) {
    r <- r[order(r$qs), ]; n <- 1L; cur_e <- r$qe[1]; cur_s <- r$qs[1]
    for (i in seq_len(nrow(r))[-1]) {
      ov <- min(cur_e, r$qe[i]) - r$qs[i] + 1
      if (ov > 0.5 * min(cur_e - cur_s + 1, r$qe[i] - r$qs[i] + 1)) { cur_e <- max(cur_e, r$qe[i]); next }
      n <- n + 1L; cur_s <- r$qs[i]; cur_e <- r$qe[i]
    }
    out[as.character(r$read[1])] <- n
  }
  out
}

# 一管读段对一组参考，片段按比对归属分给各参考。
# targets：list(<名字> = list(ref = 序列, guide = guide))，名字只用来认结果。
#   - 不相干的扩增子（A、B）放进**同一个索引**互相竞争，片段归给比对更好的那条；
#   - 同一扩增子上的几条窗口（nano_refs_overlap）不互相竞争：每条各比一次，索引里只放它自己和与它不相干的参考；
#   - 序列完全相同的几条共用一份比对。
# 返回 list(<名字> = nano_indel_from_segments 的结果 | error 对象)。
nano_indel_run_multi <- function(reads, targets, read_source, params = NANO_INDEL_PARAMS) {
  read_source <- match.arg(read_source, c("BAM", "fastq"))
  seqs <- vapply(targets, function(t) toupper(t$ref), character(1))
  uniq <- unique(seqs); ref_ids <- paste0("ref", seq_along(uniq)); names(uniq) <- ref_ids
  tgt_ref <- ref_ids[match(seqs, uniq)]
  rois <- lapply(targets, function(t) tryCatch(nano_indel_roi(t$ref, t$guide, params$roi_flank), error = function(e) e))
  ov <- nano_refs_overlap(unname(uniq))
  kept <- list(); passed <- integer(0); low_q <- 0L
  for (i in seq_along(uniq)) {
    idx <- c(i, which(!ov[i, ]))
    mm <- nano_minimap2_segments(reads, uniq[idx], params)
    passed <- mm$passed; low_q <- mm$low_quality
    seg <- mm$segments[mm$segments$ref == ref_ids[i], , drop = FALSE]
    # 合格片段：参考跨度够长，且盖住用这条参考的每一个 ROI。
    ref_span <- vapply(regmatches(seg$cigar, gregexpr("[0-9]+[MDN=X]", seg$cigar)),
                       function(x) sum(as.integer(sub("[MDN=X]$", "", x))), numeric(1))
    seg_end <- seg$pos + ref_span - 1L
    good <- ref_span >= params$min_ref_cov * nchar(uniq[i])
    for (t in which(tgt_ref == ref_ids[i])) {
      r <- rois[[t]]; if (inherits(r, "error")) next
      good <- good & seg$pos <= r[["start"]] & seg_end >= r[["end"]]
    }
    kept[[ref_ids[i]]] <- nano_dedupe_segments(seg[good, , drop = FALSE])
  }
  copies_per_read <- nano_copies_per_read(do.call(rbind, unname(kept)), passed)   # 取一份之前：串联读段按拷贝数
  detected <- vapply(kept, nrow, integer(1))                                       # 每条参考检出的合格拷贝总数
  kept <- lapply(kept, nano_first_copy_per_read)                                   # 方法版本 7：每条读段每条参考只留一份
  filtered <- c(too_short = sum(copies_per_read == 0L), low_quality = low_q)
  lapply(seq_along(targets), function(i) {
    if (inherits(rois[[i]], "error")) return(rois[[i]])
    s <- kept[[tgt_ref[i]]]; rownames(s) <- NULL
    tryCatch({
      r <- nano_indel_from_segments(s, targets[[i]]$ref, targets[[i]]$guide, read_source,
                                    filtered, copies_per_read, params)
      r$copies$detected_copies <- as.integer(detected[[tgt_ref[i]]])
      r
    }, error = function(e) e)
  }) |> setNames(names(targets))
}

# 只有一条参考时的便捷入口（测试与单检测管用）。
# 注意 read_source 没有默认值，调用方必须说清楚读段是哪来的（任务书 11.7：
# 来自 BAM 时结果上必须标明可能缺大缺失读段）。
nano_indel_run <- function(reads, ref, guide, read_source, params = NANO_INDEL_PARAMS) {
  read_source <- match.arg(read_source, c("BAM", "fastq"))
  r <- nano_indel_run_multi(reads, list(x = list(ref = ref, guide = guide)), read_source, params)[[1]]
  if (inherits(r, "error")) stop(conditionMessage(r))
  r
}

# ── 接到会话上（2026-11-05，任务书 11.8）──────────────────────────────────

# fastq → data.frame(seq, mean_q)。.fastq / .fq，带不带 .gz 都认。
nano_fastq_reads <- function(paths) {
  qs <- do.call(c, lapply(paths, readQualityScaledDNAStringSet))
  data.frame(seq = as.character(qs),
             mean_q = as.numeric(vapply(as(quality(qs), "IntegerList"), mean, numeric(1))),
             stringsAsFactors = FALSE)
}

# 一个样本目录的读段：有 fastq 用 fastq（更全，任务书 12.17），否则用 BAM；都没有返回 NULL。
nano_indel_sample_reads <- function(sample_dir) {
  fq <- list.files(file.path(sample_dir, NANO_FASTQ_DIR), pattern = "\\.(fastq|fq)(\\.gz)?$",
                   full.names = TRUE, ignore.case = TRUE)
  if (length(fq)) return(list(reads = nano_fastq_reads(fq), source = "fastq"))
  bam <- list.files(file.path(sample_dir, NANO_BAM_DIR), pattern = "\\.bam$", full.names = TRUE)
  if (length(bam)) return(list(reads = do.call(rbind, lapply(bam, nano_bam_reads)), source = "BAM"))
  NULL
}

# 设计参考的**临时**来源（用户 2026-11-05 拍板，任务书 11.8）：
# 用现有链路定窗口的那个锚样本，把它的 consensus 按 guide 方向摆正，截 guide 两侧各 flank nt。
# 注意 锚样本 consensus 若本身带固定 indel，参考也跟着带上。第 3 步「从基因组推导扩增子」上线后换掉。
# 参考序列两条来路（任务书 11.8；Hub docs/editr-amplicon-reference.md）：
#   ① Hub 派发带了 amplicon（guide 库里人采纳过的基因组序列，按 guide 方向摆正）——优先用它，
#      参考不再带锚样本自己的固定 indel；
#   ② 没带就从锚样本 consensus 上截 guide ±flank（此前唯一的做法）。
# 注意 ①也要看锚样本 consensus：基因组上 ±flank 可能超出实际 PCR 产物，而比对要求读段不短于参考，
#    超出去整管读段会被当成「太短」滤光。所以两侧各取 min(flank, 扩增子里有的, consensus 里有的)。
#    锚样本定不出窗口时（例如整批都带编辑、guide 匹配不上），改用 consensus 两端在扩增子上的位置
#    量出产物边界（方法版本 6，见 nano_consensus_span_on_amplicon）；连两端都对不上才只按 flank 截。
#    2026-11-20 以前这里直接按 flank 截：guide 一侧产物不足 flank 时参考伸出产物外，
#    版本 5 的「片段跨度 ≥ 参考 × 0.9」把整管读段滤光，报「过滤后没有读段 / 读不出」。
#    方法版本 9（2026-11-22）：定得出窗口时也改按 consensus 两端在扩增子上量边界，
#    且量边界时不再把端头退掉的几位补回去——consensus 两端的非基因组尾巴曾让参考多伸出约 25 nt。
# 返回 list(sequence, anchored_on, reference_kind = "hub_amplicon" | "anchor_consensus", reference_from)。

# 一条 consensus 在扩增子上覆盖到哪里：返回 list(start0, end)（0 起左闭、右开，扩增子坐标）或 NULL。
# 不靠 guide——guide 处可能已被编辑；靠 consensus 两端的 k-mer 在扩增子上逐字命中。
# 两端各从最外往里退几步试（端头偶有测序错或引物尾巴），命中后再从命中处**逐位往外延**，
# 只延到 consensus 与扩增子还逐字相同的地方为止。
# 方法版本 9（2026-11-22，TASK-184）：此前命中后把退掉的几位原样补回去，默认退掉的是测序错；
# 但厂商 consensus 两端常带约 25 nt 非基因组的引物尾巴 / 接头，补回去等于让参考在扩增子上
# 多伸出约 25 nt 产物外的基因组——读段那段是尾巴（CIGAR 25S…），对不上，
# 跨度只剩参考的 74%，被「跨度 ≥ 参考 × 0.9」整管滤光。端头真是测序错时，逐位延会少几位，
# 参考略短于产物，读段照样盖得住，不影响过滤。
# 正反两个方向都试（扩增子按 guide 方向摆正，consensus 可能是反向交付的）。
nano_consensus_span_on_amplicon <- function(consensus, amplicon, k = 25L, steps = seq(0L, 60L, by = 5L)) {
  consensus <- toupper(consensus %||% "")
  if (nchar(consensus) < k || nchar(amplicon) < k) return(NULL)
  ch <- function(x, i) substr(x, i, i)
  na <- nchar(amplicon)
  for (cons in list(consensus, nano_reverse_complement(consensus))) {
    n <- nchar(cons)
    start0 <- NA_integer_; end <- NA_integer_
    for (s in steps[steps + k <= n]) {
      hit <- regexpr(substr(cons, s + 1L, s + k), amplicon, fixed = TRUE)
      if (hit > 0) {
        h <- as.integer(hit); e <- 0L   # cons 第 s+1 位 <-> 扩增子第 h 位，往左逐位延
        while (s - e >= 1L && h - e - 1L >= 1L && ch(cons, s - e) == ch(amplicon, h - e - 1L)) e <- e + 1L
        start0 <- h - 1L - e
        break
      }
    }
    for (s in steps[steps + k <= n]) {
      hit <- regexpr(substr(cons, n - s - k + 1L, n - s), amplicon, fixed = TRUE)
      if (hit > 0) {
        last <- as.integer(hit) + k - 1L; e <- 0L   # cons 第 n-s 位 <-> 扩增子第 last 位，往右逐位延
        while (n - s + e + 1L <= n && last + e + 1L <= na && ch(cons, n - s + e + 1L) == ch(amplicon, last + e + 1L)) e <- e + 1L
        end <- last + e
        break
      }
    }
    if (!is.na(start0) && !is.na(end) && end > start0) {
      return(list(start0 = max(0L, start0), end = min(nchar(amplicon), end)))
    }
  }
  NULL
}

nano_indel_reference <- function(samples, guide_seq, flank = NANO_INDEL_PARAMS$ref_flank,
                                 amplicon = NULL, amplicon_offset = NULL, amplicon_source = "") {
  guide_seq <- toupper(guide_seq)
  amplicon <- toupper(trimws(as.character(amplicon %||% "")))
  window <- tryCatch(nano_locate_window(samples, list(design_sequence = guide_seq)), error = function(e) e)
  cons_side <- NULL
  if (!inherits(window, "error")) {
    anchor <- Filter(function(s) identical(s$slot, window$anchored_on), samples)[[1]]
    cons <- anchor$consensus
    start0 <- window$start
    if (isTRUE(window$anchor_reversed)) {
      cons <- nano_reverse_complement(cons)
      start0 <- nchar(cons) - window$start - window$length
    }
    cons_side <- list(cons = cons, start0 = start0, len = window$length,
                      left = start0, right = nchar(cons) - start0 - window$length)
  }

  if (nzchar(amplicon)) {
    off <- suppressWarnings(as.integer(amplicon_offset %||% NA))
    glen <- nchar(guide_seq)
    if (is.na(off) || off < 0 || off + glen > nchar(amplicon)) {
      stop("Hub 给的扩增子里 guide 起点越界，去 Hub guide 库重取")
    }
    site <- substr(amplicon, off + 1L, off + glen)
    if (!identical(site, guide_seq)) {
      n_mm <- sum(strsplit(site, "")[[1]] != strsplit(guide_seq, "")[[1]])
      stop(sprintf("Hub 采纳的位点与 guide 差 %d 个碱基，按 guide 定不了缺失统计范围——去 Hub 改采纳 0 错配的位点", n_mm))
    }
    anchored_on <- if (is.null(cons_side)) "" else window$anchored_on
    if (!is.null(cons_side)) {
      # 方法版本 9：定得出窗口也按 consensus 两端在扩增子上量产物边界——consensus 两侧长度里
      # 含非基因组尾巴，直接拿来裁会让参考伸出产物外（见 nano_consensus_span_on_amplicon）。
      # 量不出（两端都对不上）才退回 consensus 两侧长度。
      span <- nano_consensus_span_on_amplicon(cons_side$cons, amplicon)
      if (!is.null(span) && span$start0 <= off && span$end >= off + glen) {
        cons_side$left <- off - span$start0
        cons_side$right <- span$end - off - glen
      }
    } else {
      # 定不出窗口：按样本顺序找第一管 consensus 能在扩增子上量出边界、且盖住 guide 的，用它的产物边界。
      for (s in samples) {
        span <- nano_consensus_span_on_amplicon(s$consensus, amplicon)
        if (!is.null(span) && span$start0 <= off && span$end >= off + glen) {
          cons_side <- list(left = off - span$start0, right = span$end - off - glen)
          anchored_on <- s$slot
          break
        }
      }
    }
    left <- min(flank, off, if (is.null(cons_side)) flank else cons_side$left)
    right <- min(flank, nchar(amplicon) - off - glen, if (is.null(cons_side)) flank else cons_side$right)
    src <- trimws(as.character(amplicon_source %||% ""))
    return(list(sequence = substr(amplicon, off - left + 1L, off + glen + right),
                anchored_on = anchored_on,
                reference_kind = "hub_amplicon",
                # 本地上传页贴的参比也走这条（2026-11-20），来路照实写，不冒充 Hub。
                reference_from = if (identical(src, "本地参比")) src
                                 else paste0("Hub 扩增子", if (nzchar(src)) paste0(" ", src) else "")))
  }

  if (is.null(cons_side)) stop(conditionMessage(window))
  from <- max(1L, cons_side$start0 + 1L - flank)
  to <- min(nchar(cons_side$cons), cons_side$start0 + cons_side$len + flank)
  list(sequence = substr(cons_side$cons, from, to), anchored_on = window$anchored_on,
       reference_kind = "anchor_consensus",
       reference_from = paste0("锚样本 ", window$anchored_on, " 的 consensus"))
}

# 一个样本 → 页面要的那份：汇总比例 + ROI 内逐位缺失中心计数 + 逐长度读段数。
# 数字全是**计数**（分母 reads 单独给），比例由前端算、CSV 也照计数出，免得四舍五入两头对不上。
nano_indel_sample_summary <- function(r) {
  pr <- r$per_read
  roi <- r$roi
  span <- roi[["start"]]:roi[["end"]]
  # 缺失跨 ROI 边界时中心可能落在 ROI 外：夹到边上那一位，保证每条带缺失的读段在色带里都记一次。
  centers <- pmin(pmax(floor(pr$del_center[!is.na(pr$del_center)]), roi[["start"]]), roi[["end"]])
  lens <- pr$del_len[pr$del_len > 0]
  list(
    read_source = r$read_source, caveat = r$caveat,
    reads = nrow(pr),
    filtered_short = unname(r$filtered[["too_short"]]), filtered_low_quality = unname(r$filtered[["low_quality"]]),
    with_deletion = sum(pr$n_del > 0), with_insertion = sum(pr$n_ins > 0),
    no_indel = sum(pr$n_del == 0 & pr$n_ins == 0),
    # 拷贝数口径：reads 就是计入的拷贝数（方法版本 7 起 = 贡献了深度的读段数，每条读段每个扩增子一份）；
    # detected_copies 是取一份之前检出的合格拷贝总数；这几项给 summary 那三列用
    read_copies = as.integer(r$copies$read_copies %||% nrow(pr)),
    detected_copies = as.integer(r$copies$detected_copies %||% r$copies$read_copies %||% nrow(pr)),
    contributing_reads = as.integer(r$copies$contributing_reads %||% nrow(pr)),
    concatemer_reads = as.integer(r$copies$concatemer_reads %||% 0L),
    # ROI 第一位相对 guide 的位次（guide 第 1 位 = 1，前面是 0、-1…），与现有组成图的位次同一套
    first_site = as.integer(roi[["start"]] - roi[["guide_start"]] + 1L),
    guide_sites = as.integer(c(1L, roi[["guide_end"]] - roi[["guide_start"]] + 1L)),
    roi_sequence = r$roi_sequence,
    center_counts = as.integer(table(factor(centers, levels = span))),
    length_counts = as.integer(table(factor(pmin(lens, 41L), levels = 1:41)))   # 第 41 格 = >40 bp
  )
}

# 整个会话按派发行跑**一次读段比对**，同时出 indel 与编辑率要用的逐位计数。分组与 Table_Name 与
# nano_analyze_rows 完全一致。返回
#   list(samples = list(<Table_Name> = indel 那份 | list(error = …)),
#        tables  = list(<Table_Name> = list(table, reference, read_source) | list(error = …, ref_error = TRUE/FALSE)))
# `samples` 进 indel 五列与 indel 工作表；`tables` 交给 nano_analyze_rows 出编辑率（方法版本 4，
# Hub docs/editr-nanopore-unified-reads.md）。`ref_error = TRUE` 表示整组定不出参考（不是这一管的问题）。
#
# 按管并行（2026-11-06）：生产一批 55 管、16.5 万条读段单线程要 6 分 50 秒，服务器 8 核只用 1 核。
# 每管之间没有依赖，按 `cores` 管一轮 fork 出去算（parallel::mclapply，不加新依赖），
# 每轮算完报一次进度。**算出来的数与单线程逐字节相同**——只改了调度，不碰方法口径。
# 核数见 NANO_INDEL_CORES；`cores = 1` 退回原来的逐管顺序算。
nano_indel_rows <- function(root, rows, progress = NULL, cores = NANO_INDEL_CORES) {
  samples <- nano_read_package(root, counts = FALSE)
  slots <- vapply(samples, function(s) s$slot, character(1))
  grouped <- nano_detection_groups(rows, slots)
  # 先逐组定参考（便宜），再把每一管摊平成一个任务。
  tasks <- list()
  for (g in grouped$groups) {
    d <- g$detection
    guide_seq <- toupper(trimws(d[["guide"]] %||% ""))
    # 方法版本 8：一管多簇时按这支 guide 挑对的簇，再定参考（nano_pick_clusters）
    # `[[ ]]` 而不是 `$`：`d$amplicon` 缺时会部分匹配到 amplicon_guide_offset / amplicon_source
    group_samples <- nano_pick_clusters(unname(samples[match(g$slots, slots)]), guide_seq,
                                        d[["amplicon"]], d[["amplicon_guide_offset"]])
    ref <- tryCatch(nano_indel_reference(group_samples, guide_seq,
                                         amplicon = d[["amplicon"]], amplicon_offset = d[["amplicon_guide_offset"]],
                                         amplicon_source = d[["amplicon_source"]]),
                    error = function(e) e)
    for (i in seq_along(g$slots)) {
      tasks[[length(tasks) + 1]] <- list(tn = g$table_names[i], slot = g$slots[i], guide = guide_seq, ref = ref)
    }
  }
  fail <- function(msg, ref_error = FALSE) list(sample = list(error = msg), table = list(error = msg, ref_error = ref_error))
  # 方法版本 5：按**管**比对——同一管的所有检测（扩增子）放进同一个 minimap2 索引，读段只比一次，
  # 每个片段归属到它对上的那条参考（TASK-159）。所以任务按管摊，不再按检测摊。
  task_slots <- vapply(tasks, function(t) t$slot, character(1))
  by_slot <- split(tasks, factor(task_slots, levels = unique(task_slots)))   # 保持派发顺序
  one_slot <- function(ts) {
    res <- list()
    ok <- Filter(function(t) !inherits(t$ref, "error"), ts)
    for (t in ts) if (inherits(t$ref, "error")) res[[t$tn]] <- fail(conditionMessage(t$ref), ref_error = TRUE)
    if (length(ok) == 0) return(res)
    slot <- ok[[1]]$slot
    rd <- tryCatch(nano_indel_sample_reads(file.path(root, slot)), error = function(e) e)
    # 拍板 1（2026-11-06）：没有读段就记为读不出，**不退回频率表旧口径**——同一批混两种口径，管与管又不可比了。
    msg <- if (inherits(rd, "error")) paste("读段读不出：", conditionMessage(rd)) else if (is.null(rd)) NANO_NO_READS_REASON else NULL
    if (!is.null(msg)) { for (t in ok) res[[t$tn]] <- fail(msg); return(res) }
    targets <- setNames(lapply(ok, function(t) list(ref = t$ref$sequence, guide = t$guide)),
                        vapply(ok, function(t) t$tn, character(1)))
    rr <- tryCatch(nano_indel_run_multi(rd$reads, targets, rd$source), error = function(e) e)
    for (t in ok) {
      r <- if (inherits(rr, "error")) rr else rr[[t$tn]]
      if (inherits(r, "error")) { res[[t$tn]] <- fail(conditionMessage(r)); next }
      r$roi_sequence <- substr(t$ref$sequence, r$roi[["start"]], r$roi[["end"]])
      res[[t$tn]] <- list(sample = c(nano_indel_sample_summary(r),
                                     list(reference_kind = t$ref$reference_kind, reference_from = t$ref$reference_from)),
                          table = list(table = r$table, reference = toupper(t$ref$sequence), read_source = rd$source))
    }
    res
  }
  cores <- max(1L, as.integer(cores %||% 1L))
  total <- length(tasks); n_slots <- length(by_slot)
  out <- list(); tables <- list(); done <- 0L
  if (is.function(progress)) progress(0L, total)
  for (chunk in split(seq_len(n_slots), ceiling(seq_len(n_slots) / cores))) {
    res <- if (cores > 1 && length(chunk) > 1) {
      nano_indel_lapply(by_slot[chunk], one_slot, min(cores, length(chunk)))
    } else lapply(by_slot[chunk], one_slot)
    for (k in seq_along(chunk)) {
      x <- res[[k]]
      for (t in by_slot[[chunk[k]]]) {
        # fork 出去的子进程意外死掉时 mclapply 回的是 try-error，不是我们的 list。
        y <- if (inherits(x, "try-error") || is.null(x) || is.null(x[[t$tn]])) fail("这一管的计算进程意外退出，请重新分析") else x[[t$tn]]
        out[[t$tn]] <- y$sample
        tables[[t$tn]] <- y$table
        done <- done + 1L
      }
    }
    if (is.function(progress)) progress(done, total)
  }
  for (e in grouped$errors) out[[e$file]] <- list(error = e$error)
  list(samples = out, tables = tables)
}

# lab-workspace 专用（2026-11-18）：按管并行的调度。R/nanopore_worker.R 建好 PSOCK 集群（Windows 可用）
# 并放进全局 .nano_cluster 时走集群；否则 Linux/macOS 照上游 fork，Windows 逐管算。算出的数与上游逐字节相同。
nano_indel_lapply <- function(x, fun, cores) {
  cl <- get0(".nano_cluster", envir = globalenv(), inherits = FALSE)
  if (!is.null(cl)) {
    safe <- function(t) tryCatch(fun(t), error = function(e) structure(conditionMessage(e), class = "try-error"))
    return(tryCatch(parallel::parLapply(cl, x, safe),
                    error = function(e) rep(list(structure(conditionMessage(e), class = "try-error")), length(x))))
  }
  if (.Platform$OS.type == "unix") {
    return(parallel::mclapply(x, fun, mc.cores = cores, mc.preschedule = FALSE))
  }
  lapply(x, fun)
}

NANO_NO_READS_REASON <- "这个样本没有读段文件（fastq / BAM），算不了编辑率与 indel"

# 一个 indel 后台任务最多同时算几管。
# 生产机 8 核，单批任务占 7 核（留 1 核给系统/Plumber/前端响应）。环境变量 EDITR_INDEL_CORES 可覆盖。
NANO_INDEL_CORES <- max(1L, suppressWarnings(as.integer(Sys.getenv("EDITR_INDEL_CORES", "7"))), na.rm = TRUE)


# ---- 后台任务（第 2 步，2026-11-05）---------------------------------------------
# plumber 是单线程：56 管 × 3500 条读段要算 2–3 分钟，同步算会让这段时间里
# 所有人的请求（Sanger 分析、上传、健康检查）都排队。所以 POST 只 fork 一个子进程
# 就返回，页面再用 GET 轮询进度。
#
# 用 base R 的 parallel::mcparallel（fork），不加新依赖（服务器 editr2 环境没有 callr）。
# fork 出来的子进程继承已加载的包与函数，没有启动开销；只在 Linux / macOS 上有效。
# 结果只放在 API 进程内存里——API 一重启任务就没了，页面会提示重算，不落盘、不进归档。
#
# 每个会话同时只留一个任务：同一会话再提交会先结束旧的子进程。
# 全局同时最多 NANO_INDEL_MAX_JOBS 个在跑。设为 1，确保单批占满 7 核时不会有两批并发竞争 CPU，
# 其它批次返回 busy 由前端自动排队重试等待。

NANO_INDEL_MAX_JOBS <- 1L
NANO_INDEL_KEEP_SECONDS <- 3600  # 算完的结果在内存里留多久
.nano_indel_jobs <- new.env(parent = emptyenv())

nano_indel_progress_file <- function(key) file.path(tempdir(), paste0("nano_indel_", key, ".progress"))

# 收回已经结束的子进程（防僵尸），并清掉过期结果。每次 POST / GET 都先调一次。
nano_indel_jobs_reap <- function(now = Sys.time()) {
  for (key in ls(.nano_indel_jobs)) {
    j <- .nano_indel_jobs[[key]]
    if (identical(j$status, "running")) {
      got <- parallel::mccollect(j$job, wait = FALSE, timeout = 0)
      if (!is.null(got)) {
        v <- got[[1]]
        j$finished <- now
        if (is.null(v)) {
          j$status <- "error"; j$error <- "后台计算进程意外退出"
        } else if (inherits(v, "try-error")) {
          cond <- attr(v, "condition")
          j$status <- "error"
          j$error <- paste("indel 计算失败：", if (is.null(cond)) trimws(as.character(v)) else conditionMessage(cond))
        } else {
          j$status <- "done"; j$samples <- v$samples; j$result <- v
        }
        unlink(nano_indel_progress_file(key))
        .nano_indel_jobs[[key]] <- j
      }
    } else if (!is.null(j$finished) &&
               as.numeric(difftime(now, j$finished, units = "secs")) > NANO_INDEL_KEEP_SECONDS) {
      rm(list = key, envir = .nano_indel_jobs)
    }
  }
  invisible(NULL)
}

nano_indel_jobs_running <- function() {
  sum(vapply(ls(.nano_indel_jobs), function(k) identical(.nano_indel_jobs[[k]]$status, "running"), logical(1)))
}

# 提交一个会话的 indel 计算。返回 list(ok, status, total) 或 list(ok = FALSE, busy = TRUE, error)。
# `meta` 原样存在任务上（主分析要的 template_name 等），算完收尾时取用。
nano_indel_job_start <- function(key, root, rows, meta = list()) {
  nano_indel_jobs_reap()
  old <- .nano_indel_jobs[[key]]
  if (!is.null(old) && identical(old$status, "running")) {
    tools::pskill(old$job$pid)
    parallel::mccollect(old$job, wait = TRUE, timeout = 5)
    rm(list = key, envir = .nano_indel_jobs)
  }
  if (nano_indel_jobs_running() >= NANO_INDEL_MAX_JOBS) {
    return(list(ok = FALSE, busy = TRUE,
                error = "服务器上已有其他批次在分析，前端正在排队等待…"))
  }
  pf <- nano_indel_progress_file(key)
  unlink(pf)
  job <- parallel::mcparallel({
    nano_indel_rows(root, rows, progress = function(done, total) {
      writeLines(sprintf("%d %d", done, total), pf)
    })
  }, silent = TRUE)
  .nano_indel_jobs[[key]] <- list(job = job, status = "running", started = Sys.time(),
                                  root = root, rows = rows, meta = meta)
  list(ok = TRUE, status = "running")
}

# 取一个会话的任务状态：NULL = 没有任务（从没提交过，或 API 重启 / 已过期）。
nano_indel_job_status <- function(key) {
  nano_indel_jobs_reap()
  j <- .nano_indel_jobs[[key]]
  if (is.null(j)) return(NULL)
  out <- list(status = j$status,
              elapsed_seconds = round(as.numeric(difftime(j$finished %||% Sys.time(), j$started, units = "secs")), 1))
  if (identical(j$status, "running")) {
    pf <- nano_indel_progress_file(key)
    p <- if (file.exists(pf)) suppressWarnings(as.integer(strsplit(readLines(pf, warn = FALSE)[1] %||% "", " ")[[1]])) else integer(0)
    out$done <- if (length(p) == 2 && !anyNA(p)) p[1] else 0L
    out$total <- if (length(p) == 2 && !anyNA(p)) p[2] else NA_integer_
  } else if (identical(j$status, "done")) {
    out$samples <- j$samples
  } else {
    out$error <- j$error
  }
  out
}

# ---- 进结果：summary 五列 + indel 工作表（第 3 步，2026-11-05）---------------------------
# 两仓约定见 Hub docs/editr-nanopore-indel.md（列名、单位、空值整键省略）与
# docs/editr-amplicon-reference.md（参考序列来路）。

# indel 长表：一行一个数。页面「下载 indel CSV」与结果包 `indel` 工作表**都从这里出**，
# 只此一份生成逻辑（Hub 文档第七节第 5 步）。
#   Section = summary（Key = reads / with_deletion / … / reference）
#           | deletion_center（Key = 相对 guide 的位次）| deletion_length（Key = bp，`>40` 一行）
#           | error（算不出的样品只有这一行，原因在 Note）
#   Fraction = Count / Reads，6 位小数；Count 为空的行（reference）Fraction 也空。
nano_indel_long_df <- function(samples, order = NULL) {
  nm <- names(samples)
  if (length(nm) == 0) return(NULL)
  natural <- if (exists("sort_natural", mode = "function")) sort_natural(nm) else sort(nm)
  nm <- c(intersect(order %||% character(0), nm), setdiff(natural, order %||% character(0)))
  frac <- function(count, reads) if (is.na(count) || reads <= 0) NA_real_ else round(count / reads, 6)
  rows <- list()
  add <- function(tn, src, section, key, count, reads, note = "") {
    rows[[length(rows) + 1L]] <<- list(Table_Name = tn, Read_Source = src, Section = section, Key = as.character(key),
                                       Count = count, Reads = reads, Fraction = frac(count, reads), Note = note)
  }
  for (tn in nm) {
    s <- samples[[tn]]
    if (!is.null(s$error)) {
      rows[[length(rows) + 1L]] <- list(Table_Name = tn, Read_Source = "", Section = "error", Key = "",
                                        Count = NA_integer_, Reads = NA_integer_, Fraction = NA_real_, Note = s$error)
      next
    }
    n <- s$reads
    add(tn, s$read_source, "summary", "reads", n, n, s$caveat %||% "")
    add(tn, s$read_source, "summary", "with_deletion", s$with_deletion, n)
    add(tn, s$read_source, "summary", "with_insertion", s$with_insertion, n)
    add(tn, s$read_source, "summary", "no_indel", s$no_indel, n)
    add(tn, s$read_source, "summary", "filtered_too_short", s$filtered_short, n)
    add(tn, s$read_source, "summary", "filtered_low_quality", s$filtered_low_quality, n)
    add(tn, s$read_source, "summary", "reference", NA_integer_, n, s$reference_from %||% "")
    for (i in seq_along(s$center_counts)) add(tn, s$read_source, "deletion_center", s$first_site + i - 1L, s$center_counts[i], n)
    for (i in seq_along(s$length_counts)) add(tn, s$read_source, "deletion_length", if (i <= 40) i else ">40", s$length_counts[i], n)
  }
  df <- do.call(rbind.data.frame, c(rows, stringsAsFactors = FALSE))
  rownames(df) <- NULL
  df
}

# summary 五列（Hub 文档第七节第 3、4 步）+ 方法版本 5 的两列拷贝数：比例是百分数（0–100）、两位小数，与 Target_Deletion_Rate 同；
# 算不出的那一管五列都是 NA（推送时整键省略）；fastq 来源的 Indel_Caveat 是 NA（不发）。
nano_indel_summary_cols <- function(summary_df, samples) {
  if (is.null(summary_df) || nrow(summary_df) == 0) return(summary_df)
  pick <- function(tn, f) {
    s <- samples[[tn]]
    if (is.null(s) || !is.null(s$error) || is.null(s$reads) || s$reads <= 0) return(NULL)
    f(s)
  }
  tns <- as.character(summary_df$Table_Name)
  col <- function(f, na) vapply(tns, function(tn) { v <- pick(tn, f); if (is.null(v)) na else v }, na, USE.NAMES = FALSE)
  summary_df$Indel_Read_Source <- col(function(s) s$read_source, NA_character_)
  summary_df$Indel_Reads <- col(function(s) as.integer(s$reads), NA_integer_)
  summary_df$Indel_Deletion_Read_Rate <- col(function(s) round(s$with_deletion / s$reads * 100, 2), NA_real_)
  summary_df$Indel_Insertion_Read_Rate <- col(function(s) round(s$with_insertion / s$reads * 100, 2), NA_real_)
  summary_df$Indel_Caveat <- col(function(s) if (nzchar(s$caveat %||% "")) s$caveat else NA_character_, NA_character_)
  # 方法版本 5（TASK-159）：串联读段按拷贝计。
  #   Read_Copies          —— 这一行（这一扩增子）计入深度的拷贝数；方法版本 7 起每条读段只算一份，所以 = 贡献了深度的读段数
  #                           （版本 5、6 里 bc-A+A 给 A 算 2 份）；
  #   Detected_Copies      —— 方法版本 7 新增：取一份**之前**检出的合格拷贝总数（A+A 给 A 记 2 份），与 Read_Copies 之差 = 串联多出的拷贝；
  #   Concatemer_Read_Rate —— 给这一行贡献了拷贝的读段里，整条读段含 ≥2 份合格拷贝（任意扩增子，A+A 或 A+B）的占比，百分数两位小数。
  summary_df$Read_Copies <- col(function(s) as.integer(s$read_copies %||% s$reads), NA_integer_)
  summary_df$Detected_Copies <- col(function(s) as.integer(s$detected_copies %||% s$read_copies %||% s$reads), NA_integer_)
  summary_df$Concatemer_Read_Rate <- col(function(s) {
    n <- s$contributing_reads %||% s$reads
    if (is.null(n) || n <= 0) NA_real_ else round((s$concatemer_reads %||% 0) / n * 100, 2)
  }, NA_real_)
  summary_df
}

# 主分析结果补上 indel：summary 加五列、挂 indel 长表（结果包 `indel` 工作表与页面 CSV 同一份）。
nano_finalize_analysis <- function(analysis) {
  if (is.null(analysis$summary_df) || nrow(analysis$summary_df) == 0) return(analysis)
  base <- analysis$summary_df[, setdiff(names(analysis$summary_df), NANO_INDEL_SUMMARY_COLUMNS), drop = FALSE]
  analysis$summary_df <- nano_indel_summary_cols(base, analysis$indel %||% list())
  analysis$indel_df <- nano_indel_long_df(analysis$indel %||% list(), as.character(base$Table_Name))
  analysis
}

# 后台任务算完 → 出主分析（编辑率 + indel 一次出全，方法版本 4）并写进会话缓存。
# 幂等：同一份任务结果只收尾一次（按任务开始时间认）。
# 返回 "finished" | "already" | "running" | "empty"（全部读不出，errors 挂在属性上）| "error" | "none"（没有任务）。
# 注意 `store` 必须由调用方传，**不给默认值**（2026-11-06 生产 500 的根因）：本文件由 api.R 用
# 普通 source() 读进全局环境，而 session_results 定义在 plumber 跑 api.R 的那个环境里，
# 默认值 `store = session_results` 在全局环境里找不到它——每批算完一收尾就 500、结果白算。
nano_session_finish <- function(session_id, store) {
  st <- nano_indel_job_status(session_id)
  if (is.null(st)) return("none")
  if (identical(st$status, "running")) return("running")
  if (!identical(st$status, "done")) return("error")
  job <- .nano_indel_jobs[[session_id]]
  stamp <- format(job$started, "%Y-%m-%d %H:%M:%OS6")
  cached <- store[[session_id]]
  if (!is.null(cached) && identical(cached$indel_stamp, stamp)) return("already")
  analysis <- nano_finalize_analysis(nano_analyze_rows(job$root, job$rows, reads = job$result))
  if (nrow(analysis$summary_df) == 0) return(structure("empty", errors = analysis$errors))
  store[[session_id]] <- list(
    analysis = analysis, kind = "nanopore", nanopore_rows = job$rows, rename_config = list(),
    template_name = job$meta$template_name %||% "nanopore", guide_overrides = list(),
    ref_sequence = NULL, zip_path = NULL, cache_sig = "", indel_stamp = stamp)
  "finished"
}

NANO_INDEL_SUMMARY_COLUMNS <- c("Indel_Read_Source", "Indel_Reads", "Indel_Deletion_Read_Rate",
                                "Indel_Insertion_Read_Rate", "Indel_Caveat", "Read_Copies", "Detected_Copies", "Concatemer_Read_Rate")
