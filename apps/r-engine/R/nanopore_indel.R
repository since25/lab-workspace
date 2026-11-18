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
# 三个必须照做、实测踩过的坑：
#   ① 读段正反两个方向都有（真包约一半是反向），**每条都要正反各比一次取高分**。
#      只按正向比，反向那半会被比对器用一堆假空位硬凑（任务书 12.8）。
#   ② 质量过滤阈值会把「无缺失读段」比例整体挪约 8 个百分点，比空位罚分敏感得多，
#      所以它和罚分一起进 `NANO_INDEL_PARAMS`，改了就是改口径。
#   ③ 读段只跳过 secondary / supplementary（flag 0x900）；**BAM 里有几条参考都收**——
#      `nano_read_bam()` 遇到多条参考直接 stop()，这里不能复用它（任务书 12.15）。

library(Biostrings)

# 方法口径。改任何一项都会让同样的输入算出不同的数。
NANO_INDEL_PARAMS <- list(
  min_mean_q   = 35,  # 读段平均质量下限（Phred）
  match        = 2,
  mismatch     = -3,
  gap_opening  = 20,
  gap_extension = 1,
  roi_flank    = 10,  # ROI = guide 两侧各加这么多 nt
  ref_flank    = 100  # 从锚样本 consensus 上截参考时，guide 两侧各取这么多 nt（任务书 11.8）
)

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

# ── 主流程 ────────────────────────────────────────────────────────────────
#
# reads：data.frame(seq, mean_q)（来自 nano_bam_reads，或测试里直接造）。
# 返回 list：
#   per_read  —— 一行一条**过滤后**的读段：是否翻转、ROI 内缺失 / 插入的事件数与总长、缺失中心
#   position  —— ROI 每一位的 A/C/G/T/Del 计数与深度（深度 = 四碱基 + 缺失，插入不进深度，
#                与 `R/nanopore.R` 的逐位口径同形，见任务书 11.2）
#   summary   —— 分母 = 过滤后全部读段（含带 indel 的那群，任务书 11.1）
#   filtered  —— 被过滤掉的条数（太短 / 质量低）
#   params    —— 这次用的口径，进版本戳
#   read_source / caveat —— 读段来自 BAM 还是 fastq；来自 BAM 时 caveat 是固定提示，否则 ""
#
# 注意 read_source 没有默认值，调用方必须说清楚读段是哪来的（任务书 11.7：
# Hub 派发只有 BAM，用户拍板接受缺口、但结果上必须标明）。
#
# 计数口径：
#   - 与 ROI 有任何重叠的缺失按**全长**计入（一段 26 bp 的缺失只露出一半也记 26）；
#   - 插入记在它**之后**那一位参考上，落在 ROI 内才计；
#   - 长度谱按**每条 read 的缺失总长**，不是单个空位长度——噪声会把一段真缺失切成两段
#     （任务书 12.8 实测 16 + 9 = 25）。
nano_indel_run <- function(reads, ref, guide, read_source, params = NANO_INDEL_PARAMS) {
  read_source <- match.arg(read_source, c("BAM", "fastq"))
  ref_s <- DNAString(toupper(ref))
  roi <- nano_indel_roi(ref, guide, params$roi_flank)
  keep <- nchar(reads$seq) >= length(ref_s) & !is.na(reads$mean_q) & reads$mean_q >= params$min_mean_q
  filtered <- c(too_short = sum(nchar(reads$seq) < length(ref_s)),
                low_quality = sum(nchar(reads$seq) >= length(ref_s) & (is.na(reads$mean_q) | reads$mean_q < params$min_mean_q)))
  r <- DNAStringSet(reads$seq[keep])
  if (length(r) == 0) stop("过滤后没有读段")

  mat <- pwalign::nucleotideSubstitutionMatrix(match = params$match, mismatch = params$mismatch, baseOnly = FALSE)
  align <- function(x, score_only = FALSE) pwalign::pairwiseAlignment(
    pattern = x, subject = ref_s, type = "local-global", substitutionMatrix = mat,
    gapOpening = params$gap_opening, gapExtension = params$gap_extension, scoreOnly = score_only)
  rc <- reverseComplement(r)
  flipped <- align(rc, TRUE) > align(r, TRUE)          # 坑 ①：正反各比一次
  oriented <- r; oriented[flipped] <- rc[flipped]
  aln <- align(oriented)

  # 逐 read 的缺失 / 插入事件。
  # 注意 `deletion()` / `insertion()` 的坐标**两个不一样**（2026-11-05 实测，任务书 13.3 原稿写
  # 「缺失范围在参考坐标下」是错的）：
  #   deletion()  —— **读段**坐标（从比对起点数，只被前面的缺失推后）；
  #   insertion() —— **参考**坐标（从比对起点数，只被前面的插入推后）。
  # 先各自加回同类前面的宽度换成比对列号，再统一换算：
  # 第 c 列之前走过的参考位 = (c - 1) - 之前的插入列数。
  # 不用 alignedPattern() 逐条拼串：真包一管 3500 条读段它要 20 多秒，这样做不到 1 秒。
  to_cols <- function(rl) {
    read <- rep(seq_along(rl), lengths(rl)); w <- unlist(width(rl))
    list(read = read, col = unlist(start(rl)) + ave(w, read, FUN = cumsum) - w, width = w)
  }
  dl <- to_cols(pwalign::deletion(aln)); il <- to_cols(pwalign::insertion(aln))
  ev <- data.frame(read = c(dl$read, il$read), col = c(dl$col, il$col), width = c(dl$width, il$width),
                   is_ins = c(rep(FALSE, length(dl$read)), rep(TRUE, length(il$read))))
  ev <- ev[order(ev$read, ev$col), ]
  ins_w <- ev$width * ev$is_ins
  ins_before <- ave(ins_w, ev$read, FUN = cumsum) - ins_w
  ref_before <- start(pwalign::subject(aln))[ev$read] - 1L + ev$col - 1L - ins_before
  ev$ref_start <- ref_before + 1L                      # 缺失的第一位；插入记在之后那一位
  ev$ref_end <- ifelse(ev$is_ins, ev$ref_start, ref_before + ev$width)
  # 全长逐位插入计数（方法版本 4 起编辑率也从这份表读，见下面 `table`）：一个插入事件记一次，
  # 记在它之后那一位参考上——与厂商 BAM 逐位计数（`nano_read_bam` 的 Ins_num）同一约定。
  ins_at <- tabulate(ev$ref_start[ev$is_ins & ev$ref_start >= 1L & ev$ref_start <= length(ref_s)],
                     nbins = length(ref_s))
  ev <- ev[ifelse(ev$is_ins, ev$ref_start >= roi[["start"]] & ev$ref_start <= roi[["end"]],
                  ev$ref_start <= roi[["end"]] & ev$ref_end >= roi[["start"]]), ]
  n <- length(r)
  tally <- function(x, idx) { out <- numeric(n); if (any(idx)) { s <- rowsum(x[idx], ev$read[idx]); out[as.integer(rownames(s))] <- s }; out }
  d <- !ev$is_ins
  lo <- rep(NA_real_, n); hi <- rep(NA_real_, n)
  if (any(d)) {
    lo[sort(unique(ev$read[d]))] <- tapply(ev$ref_start[d], ev$read[d], min)
    hi[sort(unique(ev$read[d]))] <- tapply(ev$ref_end[d], ev$read[d], max)
  }
  per_read <- data.frame(
    flipped = flipped,
    n_del = as.integer(tally(rep(1, nrow(ev)), d)),
    del_len = as.integer(tally(ev$width, d)),
    del_center = (lo + hi) / 2,
    n_ins = as.integer(tally(rep(1, nrow(ev)), ev$is_ins)),
    ins_len = as.integer(tally(ev$width, ev$is_ins))
  )

  cm <- consensusMatrix(pwalign::aligned(aln))
  pick <- function(code) if (code %in% rownames(cm)) cm[code, ] else integer(ncol(cm))
  span <- roi[["start"]]:roi[["end"]]
  position <- data.frame(Position = span, A = pick("A")[span], C = pick("C")[span],
                         G = pick("G")[span], T = pick("T")[span], Del = pick("-")[span])
  position$Depth <- position$A + position$C + position$G + position$T + position$Del
  # 参考全长的逐位计数，**列形与厂商频率表一致**（`nano_read_site` 直接读）。2026-11-06 起纳米孔
  # 编辑率从这份表出（方法版本 4，Hub docs/editr-nanopore-unified-reads.md）：所有管对同一条参考，
  # 不再按每管自己的一致性序列取坐标。深度 = 四碱基 + 缺失，插入不进深度（与频率表同）。
  all_cols <- seq_len(length(ref_s))
  table <- data.frame(Position = all_cols, A_num = pick("A")[all_cols], C_num = pick("C")[all_cols],
                      G_num = pick("G")[all_cols], T_num = pick("T")[all_cols], Del_num = pick("-")[all_cols],
                      Ins_num = ins_at)
  table$Depth <- table$A_num + table$C_num + table$G_num + table$T_num + table$Del_num

  has_del <- per_read$n_del > 0; has_ins <- per_read$n_ins > 0
  n <- nrow(per_read)
  summary <- list(
    reads = n,
    no_indel = sum(!has_del & !has_ins) / n,
    with_deletion = sum(has_del) / n,
    with_insertion = sum(has_ins) / n,
    multi_event = sum(per_read$n_del + per_read$n_ins >= 2) / n,
    frameshift = sum((has_del | has_ins) & (per_read$del_len - per_read$ins_len) %% 3 != 0) / n,
    deletion_share_of_depth = sum(position$Del) / sum(position$Depth)
  )
  # 注意 一条带缺失的读段都没有时 table() 是空表，as.data.frame 只回 1 列，直接改名会炸
  # （2026-11-06 生产一管干净样本整管报错）。空的时候显式给 0 行。
  spectrum <- if (any(has_del)) {
    sp <- as.data.frame(table(length = per_read$del_len[has_del]), stringsAsFactors = FALSE)
    names(sp) <- c("length", "reads")
    sp
  } else data.frame(length = character(0), reads = integer(0), stringsAsFactors = FALSE)
  spectrum$length <- as.integer(spectrum$length)
  spectrum$fraction <- spectrum$reads / n

  list(per_read = per_read, position = position, table = table, summary = summary, spectrum = spectrum,
       roi = roi, filtered = filtered, params = params, read_source = read_source,
       caveat = if (read_source == "BAM") NANO_INDEL_BAM_CAVEAT else "")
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
#    锚样本定不出窗口时（例如整批都带编辑、guide 匹配不上），①退回只按 flank 截。
# 返回 list(sequence, anchored_on, reference_kind = "hub_amplicon" | "anchor_consensus", reference_from)。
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
    left <- min(flank, off, if (is.null(cons_side)) flank else cons_side$left)
    right <- min(flank, nchar(amplicon) - off - glen, if (is.null(cons_side)) flank else cons_side$right)
    src <- trimws(as.character(amplicon_source %||% ""))
    return(list(sequence = substr(amplicon, off - left + 1L, off + glen + right),
                anchored_on = if (is.null(cons_side)) "" else window$anchored_on,
                reference_kind = "hub_amplicon",
                reference_from = paste0("Hub 扩增子", if (nzchar(src)) paste0(" ", src) else "")))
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
    guide_seq <- toupper(trimws(g$detection$guide %||% ""))
    d <- g$detection
    ref <- tryCatch(nano_indel_reference(unname(samples[match(g$slots, slots)]), guide_seq,
                                         amplicon = d$amplicon, amplicon_offset = d$amplicon_guide_offset,
                                         amplicon_source = d$amplicon_source),
                    error = function(e) e)
    for (i in seq_along(g$slots)) {
      tasks[[length(tasks) + 1]] <- list(tn = g$table_names[i], slot = g$slots[i], guide = guide_seq, ref = ref)
    }
  }
  fail <- function(msg, ref_error = FALSE) list(sample = list(error = msg), table = list(error = msg, ref_error = ref_error))
  one <- function(t) {
    if (inherits(t$ref, "error")) return(fail(conditionMessage(t$ref), ref_error = TRUE))
    rd <- tryCatch(nano_indel_sample_reads(file.path(root, t$slot)), error = function(e) e)
    if (inherits(rd, "error")) return(fail(paste("读段读不出：", conditionMessage(rd))))
    # 拍板 1（2026-11-06）：没有读段就记为读不出，**不退回频率表旧口径**——同一批混两种口径，管与管又不可比了。
    if (is.null(rd)) return(fail(NANO_NO_READS_REASON))
    r <- tryCatch(nano_indel_run(rd$reads, t$ref$sequence, t$guide, rd$source), error = function(e) e)
    if (inherits(r, "error")) return(fail(conditionMessage(r)))
    r$roi_sequence <- substr(t$ref$sequence, r$roi[["start"]], r$roi[["end"]])
    list(sample = c(nano_indel_sample_summary(r),
                    list(reference_kind = t$ref$reference_kind, reference_from = t$ref$reference_from)),
         table = list(table = r$table, reference = toupper(t$ref$sequence), read_source = rd$source))
  }
  cores <- max(1L, as.integer(cores %||% 1L))
  total <- length(tasks)
  out <- list(); tables <- list()
  if (is.function(progress)) progress(0L, total)
  for (chunk in split(seq_len(total), ceiling(seq_len(total) / cores))) {
    res <- if (cores > 1 && length(chunk) > 1) {
      # lab-workspace：生产机是 Windows，不能 fork；后台进程里改用 PSOCK 集群，见 R/nanopore_job.R。
      nano_indel_lapply(tasks[chunk], one, min(cores, length(chunk)))
    } else lapply(tasks[chunk], one)
    for (k in seq_along(chunk)) {
      x <- res[[k]]
      # fork 出去的子进程意外死掉时 mclapply 回的是 try-error，不是我们的 list。
      if (inherits(x, "try-error") || is.null(x)) x <- fail("这一管的计算进程意外退出，请重新分析")
      out[[tasks[[chunk[k]]]$tn]] <- x$sample
      tables[[tasks[[chunk[k]]]$tn]] <- x$table
    }
    if (is.function(progress)) progress(max(chunk), total)
  }
  for (e in grouped$errors) out[[e$file]] <- list(error = e$error)
  list(samples = out, tables = tables)
}

# lab-workspace：按管并行的分发。后台进程（R/nanopore_worker.R）建好 PSOCK 集群放在 `.nano_cluster`
# 时用集群（Windows 可用）；没有集群时在 Linux / macOS 上照上游 fork，Windows 上退回逐管顺序算。
# 子进程出错一律记成 try-error，交给上面「这一管的计算进程意外退出」那条处理。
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

# summary 五列（Hub 文档第七节第 3、4 步）：比例是百分数（0–100）、两位小数，与 Target_Deletion_Rate 同；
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
                                "Indel_Insertion_Read_Rate", "Indel_Caveat")
