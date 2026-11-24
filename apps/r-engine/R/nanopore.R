# R/nanopore.R
# 纳米孔测序交付包的解析：拆包 → 归一方向 → 取 guide 窗口里每一位的读值。
#
# 2026-09-20 从 Hub（daily-workflow）的 `nanopore_package.py` 逐条搬过来。
# 理由是「Hub 是承接方」：拆包、定窗口、逐位点读值是加工，属于分析侧；
# Hub 只负责派发、存表、看得见归属。
#
# ## 这一层只做解析，不碰会话、不碰数据库
#
# 给它一个解开的交付包目录和一支 guide 的位点声明，它返回结构化的结果。
# 出 summary / heatmap / raw 三张表的整形在本文件末尾，落盘与推送在别处。
#
# ## 要的是什么（用户 2026-09-19）
#
# 纳米孔回来的结果，关注的是**在 guide 序列上**、尤其是 **target**、以及
# **bystander / candidate 那一块**的 `edit from → edit to` 的数据。
# 所以产出就两样：每个样本一行摘要；guide 窗口里逐位点一行。
#
# 注意 一致性序列头里的 `ratio` / `complete` / `sus` / `num` / `len` **一个都不收**。
# 那是测序厂商的质控元数据，不是用户要记录的数据。读到不等于要存。
#
# ## 注意 三个坑，三步各用各的依据，一个都不能省
#
# | 步 | 用什么 | 省了会怎样 |
# |---|---|---|
# | ① 定窗口坐标 | 在**任意一个匹配得上的样本**上定**一次** | 逐样本精确匹配会在编辑最彻底的样本上失败 |
# | ② 定每个样本的方向 | **整条一致性序列**正反各比一次 | 只比那 20 位，样本量太小且其中一位会变 |
# | ③ 取频率表那一行 | 反向交付的要**镜像行号**，碱基身份跟着翻 | 取到一个完全无关的位置，**而且不报错** |
#
# ① 2026-09-19 在真包上实测：拿 guide 那 20 nt 去每个样本里精确匹配，19 个里 8 个
#   找不到——目标位就在那 20 个碱基里，编辑到 100% 的样本那一位已经从 C 变成 T。
#   「找不到窗口」和「编辑率 100%」在结果里长得一模一样。同一订单扩增子是同一条，
#   坐标是常数，所以定一次、所有样本共用。
# ③ 同一个物理位点上的 C→T，在反向互补交付的样本里表现为 G→A。只镜像行号、
#   不翻碱基，会去读一个恒为 0 的计数列——看起来就是「这个样本没编辑」。
#   注意 2026-09-21 补：这两件事**判据不同**。行号镜像按「相对锚样本」，碱基翻身按
#   「相对设计序列」。锚自己反向交付时两者不相等，合成一个用会整批读到互补碱基。
#   见 `nano_read_site` 与 `docs/nanopore-strand-fix.md`。
#
# ## 多扩增子（波 2 那道闸门要堵的事）
#
# 一管里测两个目标 = 同一个样本目录按两支 guide **各跑一遍**，各自定窗口。
# Hub 侧此前整包只定一次窗口，第二个扩增子长度碰巧相同时会静默算错；
# 这里按「检测」分组跑，那个坑就不存在了。见 `nano_analyze_rows`。

`%||%` <- function(x, y) if (is.null(x) || length(x) == 0) y else x

#: 一个样本目录下，解析要用到的子目录。其余（fastq / QC / ab1）是附件。
#: 2026-10-13 起 `Bam/` 是逐位点读值的主源，频率表降为校验与兜底，见 `docs/nanopore-data-source.md`。
NANO_SEQ_DIR <- "Sequences"
NANO_FREQ_DIR <- "Frequency_tables"
NANO_SUS_DIR <- "Suspious_sites"   # 注意 上游拼错了（少个 i），照抄，别「顺手修正」
NANO_BAM_DIR <- "Bam"

#: indel 超过这个比例就**浮现**出来让人看一眼。
#: 注意 这不是「这是真实 indel」的判据（用户 2026-09-19）。判定由人做：碱基编辑里
#: indel 是副产物、本来就低；传统 Cas9 一般要到 80% 以上。同一个 3% 含义正好相反。
NANO_INDEL_SURFACE_THRESHOLD <- 0.05

nano_reverse_complement <- function(sequence) {
  sequence <- as.character(sequence %||% "")
  if (!nzchar(sequence)) return("")
  chars <- strsplit(sequence, "", fixed = TRUE)[[1]]
  paste(rev(chartr("ACGTNacgtn", "TGCANtgcan", chars)), collapse = "")
}

# ── 位点声明 ─────────────────────────────────────────────────────────────

# 从一支 guide 料上取来的位点声明。**位点模型就是这两格**（用户 2026-09-19 拍板不扩）：
# 目标位是人设计时定的，旁观位可有可无。窗口里其余每一位不需要声明——它们是测出来的。
#
# ## 扫描模式（2026-11-22，OT 脱靶位点全窗口扫描，Hub docs/editr-spacer-scan.md 5.4）
#
# `window_mode = "scan"` 时这条检测**没有目标位、没有产物**：`design_sequence` 是位点在基因组上的连续序列，
# `edit_from` 是人选的参考碱基，窗口里**每一个**等于它的位置都要测。此时 `target_site` / `edit_to` /
# `bystander_site` 一律不看（给了也不用），返回的 spec 带 `scan = TRUE`、`target_site = NA`、`edit_to = ""`。
# 不带 `window_mode`（NULL）的行为与此前逐字相同——缺目标位仍报「位点声明不合法」。
# 注意 `window_mode` 只认 "scan"：别的值（含空串、拼错）一律报错，不退回目标位模式——静默变成另一种模式是反目标。
nano_guide_spec <- function(design_sequence, target_site, edit_from, edit_to,
                            bystander_site = NULL, window_mode = NULL) {
  design <- toupper(trimws(as.character(design_sequence %||% "")))
  if (!is.null(window_mode)) {
    if (!identical(as.character(window_mode), "scan")) {
      stop(sprintf("window_mode 只认 \"scan\"，收到「%s」。不带这个键才是目标位模式。",
                   paste(as.character(window_mode), collapse = ",")))
    }
    if (!nzchar(design)) stop("扫描检测没有 guide（位点的基因组连续序列），定不出窗口在哪。")
    if (!grepl("^[ACGT]+$", design)) stop("扫描检测的 guide 含 ACGT 以外的字符（比对串的 - 要先去掉）。")
    base <- toupper(trimws(as.character(edit_from %||% "")))
    if (length(base) != 1 || !(base %in% c("A", "C", "G", "T"))) {
      stop("扫描检测没有参考碱基（target_base 要是 A / C / G / T 之一），不知道测哪些位。")
    }
    if (!grepl(base, design, fixed = TRUE)) {
      stop(sprintf("窗口里没有「%s」位点，扫描测不了任何位置（检查人选的参考碱基是否选对）。", base))
    }
    return(list(design_sequence = design, target_site = NA_integer_, edit_from = base, edit_to = "",
                bystander_site = NULL, scan = TRUE))
  }
  if (!nzchar(design)) stop("这支料没有设计序列，定不出 guide 窗口在哪。")
  site <- suppressWarnings(as.integer(target_site))
  if (length(site) != 1 || is.na(site) || site < 1 || site > nchar(design)) {
    stop(sprintf("目标位第 %s 位落在设计序列之外（长 %d nt）。",
                 as.character(target_site %||% "?"), nchar(design)))
  }
  bys <- NULL
  if (!is.null(bystander_site) && nzchar(as.character(bystander_site))) {
    bys <- suppressWarnings(as.integer(bystander_site))
    if (is.na(bys)) bys <- NULL
    else if (bys < 1 || bys > nchar(design)) stop(sprintf("旁观位第 %d 位落在设计序列之外。", bys))
  }
  from <- toupper(trimws(as.character(edit_from %||% "")))
  to <- toupper(trimws(as.character(edit_to %||% "")))
  if (!nzchar(from) || !nzchar(to)) stop("这支料没写编辑方向（edit_from / edit_to），算不出编辑率。")
  list(design_sequence = design, target_site = site, edit_from = from, edit_to = to,
       bystander_site = bys)
}

# 一条派发检测 → 位点声明。**所有按检测取 spec 的地方都走这一个入口**，扫描与目标位两种模式的分流只写在这里。
#
# 扫描检测（`window_mode == "scan"`）必带四个键：`guide`（窗口序列）、`target_base`（参考碱基）、
# `amplicon` 与 `amplicon_guide_offset`（窗口在扩增子里的 0 起位置，Hub 已定位好、送的是正向）。
# `amplicon_source` 只给人看，缺了不拦。缺任何一个必填键都**当场报错**，不退回目标位模式、也不猜。
# 扫描检测给了 `target_position` / `edited_base` 也一律不用（契约里本来就不送）。
nano_detection_spec <- function(d) {
  # 注意 取检测的字段一律用 `[[ ]]`（精确匹配），不用 `$`：`$` 会部分匹配——扫描检测没有 target_position，
  # 缺 `target` 时 `d$target` 会唯一匹配到 `target_base`；缺 `amplicon` 时会匹配到 `amplicon_guide_offset`。
  if (is.null(d[["window_mode"]])) {
    return(nano_guide_spec(d[["guide"]], d[["target_position"]], d[["target_base"]], d[["edited_base"]],
                           d[["bystander_position"]]))
  }
  spec <- nano_guide_spec(d[["guide"]], NULL, d[["target_base"]], NULL, NULL, window_mode = d[["window_mode"]])
  amplicon <- toupper(trimws(as.character(d[["amplicon"]] %||% "")))
  offset <- suppressWarnings(as.integer(d[["amplicon_guide_offset"]] %||% NA))
  if (!nzchar(amplicon) || length(offset) != 1 || is.na(offset)) {
    stop("扫描检测缺扩增子（amplicon / amplicon_guide_offset）：窗口里的位点序列定不了参考位置，不猜。")
  }
  glen <- nchar(spec$design_sequence)
  if (offset < 0 || offset + glen > nchar(amplicon) ||
      !identical(substr(amplicon, offset + 1L, offset + glen), spec$design_sequence)) {
    stop("扫描检测的扩增子与 guide 对不上：amplicon_guide_offset 处取出来的不是这条位点序列。")
  }
  spec
}

# ── 读文件 ───────────────────────────────────────────────────────────────

# 一致性序列：一个 fasta 里**每条记录各是一个簇**，返回 list(list(sequence, reads), …)。
# 头一行的字段不收进结果（见文件头）；只读 `num`（这一簇的读段数）在挑簇打平时当次序，用完即丢。
# 注意 方法版本 8 以前这里把多条记录粘成一条：一管多簇交付包里那份「合并文件」被拼成一条
#    假 consensus，页面照样显示成功、每管只剩十几条读段（Hub docs/editr-nanopore-multi-cluster.md）。
nano_read_clusters <- function(path) {
  lines <- trimws(readLines(path, warn = FALSE, encoding = "UTF-8"))
  lines <- lines[nzchar(lines)]
  heads <- which(startsWith(lines, ">"))
  if (length(heads) == 0) {
    return(if (length(lines)) list(list(sequence = toupper(paste(lines, collapse = "")), reads = NA_integer_)) else list())
  }
  ends <- c(heads[-1] - 1L, length(lines))
  out <- list()
  for (k in seq_along(heads)) {
    body <- if (ends[k] > heads[k]) lines[(heads[k] + 1L):ends[k]] else character(0)
    num <- regmatches(lines[heads[k]], regexpr("num:[0-9]+", lines[heads[k]]))
    out[[length(out) + 1L]] <- list(sequence = toupper(paste(body, collapse = "")),
                                    reads = if (length(num)) as.integer(sub("num:", "", num)) else NA_integer_)
  }
  Filter(function(c) nzchar(c$sequence), out)
}

# 一管 Sequences/ 下所有 fasta 的所有记录，按序列去重（合并文件与单簇文件重复的那份只留一次）。
nano_sample_clusters <- function(directory) {
  out <- list()
  for (f in nano_all_files(directory, ".fasta")) {
    for (c in nano_read_clusters(f)) {
      seen <- vapply(out, function(o) identical(o$sequence, c$sequence), logical(1))
      if (!any(seen)) out[[length(out) + 1L]] <- c
    }
  }
  out
}

# 频率表 / 可疑位点表 → data.frame（全字符列）。空文件 → 0 行。
#
# 注意 **按表头判分隔符，不按扩展名。** 同一个包里两种混用——真包实测 19 个样本里
# 10 个是制表符、9 个是逗号，而扩展名全是 `.csv`。
# 注意 表头第一列是 `#Clust`，那个 `#` 要去掉，否则列名对不上。
#
# 注意 文件不以换行结尾 = 最后一行是半行（厂商打包截断过，2026-10-13 实测断在 4 KiB 边界），
# 那半行的计数不可信，丢掉。
nano_read_table <- function(path) {
  raw <- readLines(path, warn = FALSE, encoding = "UTF-8")
  size <- file.info(path)$size
  if (length(raw) > 0 && !is.na(size) && size > 0) {
    con <- file(path, "rb")
    seek(con, size - 1)
    last <- readBin(con, "raw", 1)
    close(con)
    if (!identical(last, as.raw(0x0a))) raw <- raw[-length(raw)]
  }
  raw <- raw[nzchar(trimws(raw))]
  if (length(raw) == 0) return(data.frame())
  delimiter <- if (grepl("\t", raw[1], fixed = TRUE)) "\t" else ","
  df <- utils::read.table(text = raw, sep = delimiter, header = TRUE, quote = "\"",
                          comment.char = "", colClasses = "character",
                          check.names = FALSE, stringsAsFactors = FALSE,
                          fill = TRUE, na.strings = character(0))
  names(df) <- trimws(sub("^#", "", names(df)))
  df
}

# 注意 排序一律 radix（按字节，与服务器语言设置无关）。方法版本 8 以前用默认 sort()：
#    zh_CN 与 C 两种语言设置下 `_1.fasta` 与 `.fasta` 谁在前不一样，同一个包两台机器取到的文件不同。
nano_all_files <- function(directory, suffix) {
  if (!dir.exists(directory)) return(character(0))
  hits <- sort(list.files(directory, pattern = paste0("\\", suffix, "$"), full.names = TRUE), method = "radix")
  hits[file.exists(hits) & !dir.exists(hits)]
}

nano_only_file <- function(directory, suffix) {
  hits <- nano_all_files(directory, suffix)
  if (length(hits) == 0) NULL else hits[1]
}

# ── BAM：逐位点读值的主源 ─────────────────────────────────────────────────
#
# 厂商已经把每管的读比对回这管自己的一致性序列（minimap2），所以 BAM 的 1-based 位置
# = fasta / 频率表的行号，后面的定窗口、镜像行号、翻碱基一行不用改。
# 2026-10-13 真包实测 56/56 管：按下面的口径逐位点累计，与频率表 Depth / A~T / Del / Ins
# **逐格相等**；频率表被截断的 4 管 BAM 照样完整。
#
# 纯 R、零依赖：BGZF 就是多段 gzip 拼接，`gzfile()` 会顺着读完所有段。
# 注意 不能用 `memDecompress(type = "gzip")`——它只解第一段（实测 400 KB 的 BAM 只读出 1 KB）。
# 注意 `.bai` 不用：厂商给的是极简索引，按坐标随机查不可靠；整份顺序读也就几百 KB。
#
# 计数口径（与频率表一致，实测对过）：
#   M / = / X 记碱基（非 ACGT 的碱基只进深度）；D / N 记缺失；
#   I 记在插入**之后**那一位（记在之前那一位，每管有 10%–25% 的位点对不上）；S / H 只推进读段。
#   深度 = A + C + G + T + 缺失（+ 非 ACGT），插入不进深度。
#   跳过 flag & 0x904（未比对 / secondary / supplementary）。

nano_bam_le <- function(bytes, offset, n = 1L) {
  readBin(bytes[offset + seq_len(4L * n)], "integer", n = n, size = 4L, endian = "little")
}

# 读一份 BAM，返回与频率表同形的 data.frame（一行一位）：Depth / A_num … Ins_num。
# 解析不了、或参考不止一条时 stop()，调用方据此回退到频率表。
nano_read_bam <- function(path) {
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
  o <- 4L
  l_text <- nano_bam_le(b, o); o <- o + 4L + l_text
  n_ref <- nano_bam_le(b, o); o <- o + 4L
  if (n_ref != 1L) stop(sprintf("BAM 里有 %d 条参考序列，预期 1 条", n_ref))
  l_name <- nano_bam_le(b, o); o <- o + 4L + l_name
  ref_len <- nano_bam_le(b, o); o <- o + 4L
  if (is.na(ref_len) || ref_len <= 0) stop("BAM 头里的参考长度不对")

  # 全部读段的落点先攒起来，最后一次性计数。
  base_pos <- list(); base_code <- list(); del_pos <- list(); ins_pos <- list()
  nibble <- c(NA, 1L, 2L, NA, 3L, NA, NA, NA, 4L, NA, NA, NA, NA, NA, NA, NA)  # =ACMGRSVTWYHKDBN → A1 C2 G3 T4
  total <- length(b)
  while (o + 4L <= total) {
    block <- nano_bam_le(b, o)
    if (is.na(block) || block < 32L || o + 4L + block > total) stop("BAM 记录不完整")
    fixed <- nano_bam_le(b, o + 4L, 8L)
    ref_id <- fixed[1]; pos <- fixed[2]
    l_read_name <- as.integer(b[o + 4L + 9L])
    n_cigar <- readBin(b[o + 4L + 13:14], "integer", size = 2L, signed = FALSE, endian = "little")
    flag <- readBin(b[o + 4L + 15:16], "integer", size = 2L, signed = FALSE, endian = "little")
    l_seq <- fixed[5]
    q <- o + 4L + 32L + l_read_name
    next_o <- o + 4L + block
    o <- next_o
    if (ref_id != 0L || bitwAnd(flag, 0x904L) != 0L || n_cigar == 0L) next
    cigar <- nano_bam_le(b, q, n_cigar); q <- q + 4L * n_cigar
    ops <- bitwAnd(cigar, 15L)
    lens <- bitwShiftR(cigar, 4L)
    packed <- as.integer(b[q + seq_len((l_seq + 1L) %/% 2L)])
    codes <- nibble[as.vector(rbind(bitwShiftR(packed, 4L), bitwAnd(packed, 15L)))[seq_len(l_seq)] + 1L]
    codes[is.na(codes)] <- 5L
    ref_step <- ifelse(ops %in% c(0L, 2L, 3L, 7L, 8L), lens, 0L)
    qry_step <- ifelse(ops %in% c(0L, 1L, 4L, 7L, 8L), lens, 0L)
    ref_at <- pos + c(0L, cumsum(ref_step))[seq_along(ops)]   # 0-based
    qry_at <- c(0L, cumsum(qry_step))[seq_along(ops)]
    m <- ops %in% c(0L, 7L, 8L)
    if (any(m)) {
      base_pos[[length(base_pos) + 1L]] <- sequence(lens[m], from = ref_at[m] + 1L)
      base_code[[length(base_code) + 1L]] <- codes[sequence(lens[m], from = qry_at[m] + 1L)]
    }
    d <- ops %in% c(2L, 3L)
    if (any(d)) del_pos[[length(del_pos) + 1L]] <- sequence(lens[d], from = ref_at[d] + 1L)
    ins <- ops == 1L
    if (any(ins)) ins_pos[[length(ins_pos) + 1L]] <- ref_at[ins] + 1L
  }
  bp <- c(integer(0), unlist(base_pos)); bc <- c(integer(0), unlist(base_code))
  keep <- bp >= 1L & bp <= ref_len
  bases <- matrix(tabulate((bc[keep] - 1L) * ref_len + bp[keep], nbins = 5L * ref_len), ncol = 5L)
  in_range <- function(p) { p <- c(integer(0), unlist(p)); p[p >= 1L & p <= ref_len] }
  del <- tabulate(in_range(del_pos), nbins = ref_len)
  data.frame(
    Position = seq_len(ref_len),
    Depth = rowSums(bases) + del,
    A_num = bases[, 1], C_num = bases[, 2], G_num = bases[, 3], T_num = bases[, 4],
    Del_num = del, Ins_num = tabulate(in_range(ins_pos), nbins = ref_len)
  )
}

# 频率表相对 BAM（或相对一致性序列长度）有什么毛病。没毛病返回 ""。
# 这是**数据瑕疵**（厂商派生文件坏了，可要求重发），不是样本问题。
nano_frequency_defect <- function(frequency, amplicon_length, bam = NULL) {
  if (is.null(frequency) || nrow(frequency) == 0) return("厂商交付的频率表是空文件")
  if (nrow(frequency) < amplicon_length) {
    return(sprintf("厂商交付的频率表疑似截断（只有 %d 行 / 共 %d 行）", nrow(frequency), amplicon_length))
  }
  if (is.null(bam)) return("")
  rows <- seq_len(min(nrow(frequency), nrow(bam)))
  cols <- c("Depth", "A_num", "C_num", "G_num", "T_num", "Del_num", "Ins_num")
  if (!all(cols %in% names(frequency))) return("厂商交付的频率表缺列，无法与 BAM 核对")
  differ <- vapply(rows, function(i) {
    any(suppressWarnings(as.integer(unlist(frequency[i, cols]))) != unlist(bam[i, cols]), na.rm = TRUE)
  }, logical(1))
  if (any(differ)) sprintf("厂商交付的频率表与 BAM 计数不一致（%d 个位点）", sum(differ)) else ""
}

# 槽位号排序：数字的按数值、其余按字面。`"9"` 要排在 `"27"` 前面，按字符串排会反。
nano_sort_slots <- function(slots) {
  numeric <- grepl("^[0-9]+$", slots)
  c(slots[numeric][order(as.integer(slots[numeric]))], sort(slots[!numeric]))
}

# 把解开的交付包读成一串样本。`root` 是**订单目录**（里面一个样本一个子目录）。
# 每个样本：list(slot, consensus, frequency = data.frame, suspicious = data.frame,
#               source = "BAM" | "频率表", data_note)。
# `frequency` 是逐位点读值：有可用的 BAM 就是 BAM 算出来的那份，否则是频率表原样。
# `data_note` 记频率表的瑕疵（截断 / 空文件 / 与 BAM 不符）或 BAM 用不上的原因，不影响能不能读。
#
# 注意 包里没有任何订单级的清单（无 README、无样品对照表），样本身份只能从目录名解析。
# `counts = FALSE`（方法版本 4 那条路用）：不读频率表、不解析 BAM 逐位计数——编辑率改从读段比对出，
# 那两样用不上，而 55 管的 BAM 逐位解析要几十秒，收尾时在 API 主进程里算会挡住所有请求。
nano_read_package <- function(root, counts = TRUE) {
  if (!dir.exists(root)) stop(sprintf("找不到交付包目录：%s", root))
  dirs <- list.dirs(root, recursive = FALSE, full.names = FALSE)
  samples <- list()
  for (slot in nano_sort_slots(dirs)) {
    directory <- file.path(root, slot)
    if (is.null(nano_only_file(file.path(directory, NANO_SEQ_DIR), ".fasta"))) next
    freq_file <- nano_only_file(file.path(directory, NANO_FREQ_DIR), ".csv")
    sus_file <- nano_only_file(file.path(directory, NANO_SUS_DIR), ".csv")
    bam_file <- nano_only_file(file.path(directory, NANO_BAM_DIR), ".bam")
    # 方法版本 8：每管读出全部簇；`consensus` 先放第一个簇，按 guide 挑簇在分组之后做（nano_pick_clusters）。
    clusters <- nano_sample_clusters(file.path(directory, NANO_SEQ_DIR))
    consensus <- if (length(clusters)) clusters[[1]]$sequence else ""
    if (!counts) {
      samples[[length(samples) + 1]] <- list(
        slot = slot, consensus = consensus, clusters = clusters, frequency = data.frame(),
        suspicious = if (is.null(sus_file)) data.frame() else nano_read_table(sus_file),
        source = "", data_note = "")
      next
    }
    frequency <- if (is.null(freq_file)) data.frame() else nano_read_table(freq_file)
    bam <- NULL
    bam_note <- ""
    if (!is.null(bam_file)) {
      bam <- tryCatch(nano_read_bam(bam_file), error = function(e) e)
      if (inherits(bam, "error")) {
        bam_note <- sprintf("BAM 解析失败（%s），改用频率表", conditionMessage(bam))
        bam <- NULL
      } else if (nrow(bam) != nchar(consensus)) {
        bam_note <- sprintf("BAM 参考长 %d nt，与一致性序列 %d nt 不符，改用频率表", nrow(bam), nchar(consensus))
        bam <- NULL
      }
    }
    notes <- c(bam_note, nano_frequency_defect(frequency, nchar(consensus), bam))
    samples[[length(samples) + 1]] <- list(
      slot = slot,
      consensus = consensus,
      clusters = clusters,
      frequency = if (is.null(bam)) frequency else bam,
      suspicious = if (is.null(sus_file)) data.frame() else nano_read_table(sus_file),
      source = if (is.null(bam)) "频率表" else "BAM",
      data_note = paste(notes[nzchar(notes)], collapse = "；")
    )
  }
  if (length(samples) == 0) {
    stop(sprintf("%s 底下没有认得出的样本目录（每个样本要有 %s/*.fasta）。", root, NANO_SEQ_DIR))
  }
  samples
}

# 交付包解开之后订单目录在哪。有的包最外层多套一层 `order_XXX/`，有的直接就是样本目录。
nano_package_root <- function(extracted) {
  looks_like_order <- function(d) {
    subs <- list.dirs(d, recursive = FALSE, full.names = TRUE)
    any(vapply(subs, function(s) dir.exists(file.path(s, NANO_SEQ_DIR)), logical(1)))
  }
  if (looks_like_order(extracted)) return(extracted)
  for (d in list.dirs(extracted, recursive = FALSE, full.names = TRUE)) {
    if (looks_like_order(d)) return(d)
  }
  extracted
}

# ── (0) 挑簇：一管多个扩增子时，按这支 guide 挑对的那条一致性序列（方法版本 8）──────────
#
# 有的交付包一管混了几个扩增子，Sequences/ 下每簇一个 fasta、另有一个多记录的合并文件。
# 版本 8 以前每管只取排序第一个文件，挑到别的扩增子就整批「定不出窗口」。
# 规则（Hub docs/editr-nanopore-multi-cluster.md 拍板）——**不要求 guide 原样出现**，高效率时 guide 会整段突变：
#   · 有参比（Hub 扩增子或本地贴的参比）：每个簇与参比按共有 15 碱基短序列计分，命中的短序列须盖住参比上
#     guide 的位置；取最高分，并列取读段数多的。不需要锚样本。
#   · 没参比：先按 guide 错配数（只算替换，正反链都试）最少的簇定锚；其余样本的簇与锚簇 guide 两侧序列按
#     共有短序列打分。整批 guide 都大缺失时挑不出锚，交给 nano_locate_window 报「定不出窗口」并提示贴参比。
# 一管只有一个簇时什么都不变。挑不出（分数全为 0）时保留原来那条，让后面照旧报错，不猜。
NANO_PICK_K <- 15L
# 锚簇 guide 最多错几位（替换）。注意 这不是「对上了」的判据：一管十来个簇、正反两条链上几千个窗口，
# 毫不相干的 guide 也能碰到错 3–4 位的（2026-11-20 拿 37 条 guide 库对一个真包量过）。
# 真正的闸门在后面的 nano_locate_window——它要有样本逐字匹配上 guide 才定得了窗口；有逐字匹配的簇时它错 0 位、
# 必然当锚。所以这个阈值只决定「没有逐字匹配时挑哪个簇」，那种情况没参比本来就报定不出窗口。
NANO_PICK_GUIDE_MAX_MISMATCH <- 6L
NANO_PICK_FLANK <- 100L              # 没参比时取锚簇 guide 两侧各多少 nt 打分

nano_kmers <- function(s, k = NANO_PICK_K) {
  n <- nchar(s)
  if (n < k) character(0) else unique(substring(s, seq_len(n - k + 1L), seq_len(n - k + 1L) + k - 1L))
}

# guide 在一条序列上最少错几位（只算替换），返回 list(mismatch, start0, reversed)；序列比 guide 短返回 NULL。
# start0 是在「按 guide 方向摆正后的序列」上的 0 起位置。
nano_guide_best_hit <- function(sequence, guide) {
  g <- nchar(guide); n <- nchar(sequence)
  if (n < g) return(NULL)
  gb <- strsplit(guide, "", fixed = TRUE)[[1]]
  idx <- outer(seq_len(n - g + 1L), seq_len(g) - 1L, "+")
  best <- NULL
  for (rev in c(FALSE, TRUE)) {
    sb <- strsplit(if (rev) nano_reverse_complement(sequence) else sequence, "", fixed = TRUE)[[1]]
    mm <- rowSums(matrix(sb[idx], nrow = nrow(idx)) != matrix(gb, nrow = nrow(idx), ncol = g, byrow = TRUE))
    i <- which.min(mm)
    if (is.null(best) || mm[i] < best$mismatch) best <- list(mismatch = mm[i], start0 = i - 1L, reversed = rev)
  }
  best
}

# 分数最高的簇；并列取读段数多的，再并列按文件里的先后。全为 0 返回 NULL。
nano_best_cluster <- function(clusters, scores) {
  if (!length(clusters) || max(scores) <= 0) return(NULL)
  reads <- vapply(clusters, function(c) if (is.na(c$reads %||% NA)) -1L else as.integer(c$reads), integer(1))
  clusters[[order(-scores, -reads, seq_along(scores))[1]]]
}

# 与参比的共有短序列数；命中的短序列在参比上须盖住 guide（1 起闭区间 [gs, ge]），否则记 0。正反链取高。
nano_cluster_ref_score <- function(sequence, ref_kmers, gs, ge, k = NANO_PICK_K) {
  best <- 0L
  for (s in c(sequence, nano_reverse_complement(sequence))) {
    pos <- match(nano_kmers(s, k), ref_kmers)
    pos <- pos[!is.na(pos)]
    if (length(pos) && min(pos) <= gs && max(pos) + k - 1L >= ge) best <- max(best, length(pos))
  }
  best
}

nano_flank_score <- function(sequence, flank_kmers) {
  max(sum(nano_kmers(sequence) %in% flank_kmers),
      sum(nano_kmers(nano_reverse_complement(sequence)) %in% flank_kmers))
}

# 返回同样的 samples，每管 `consensus` 换成挑中的簇。`amplicon` / `amplicon_offset` 与派发行同义
# （本地贴的参比也走这两个键）；给得不合法就当没参比，nano_indel_reference 会照旧报越界。
nano_pick_clusters <- function(samples, guide_seq, amplicon = NULL, amplicon_offset = NULL) {
  guide_seq <- toupper(trimws(guide_seq %||% ""))
  multi <- vapply(samples, function(s) length(s$clusters %||% list()) > 1, logical(1))
  if (!any(multi) || !nzchar(guide_seq)) return(samples)
  amplicon <- toupper(trimws(as.character(amplicon %||% "")))
  off <- suppressWarnings(as.integer(amplicon_offset %||% NA))
  glen <- nchar(guide_seq)
  use <- function(s, picked) { if (!is.null(picked)) s$consensus <- picked$sequence; s }

  if (nzchar(amplicon) && !is.na(off) && off >= 0 && off + glen <= nchar(amplicon)) {
    # 要的是短序列在参比上的位置，所以不去重（match 取第一次出现）
    n <- nchar(amplicon)
    rk <- substring(amplicon, seq_len(n - NANO_PICK_K + 1L), seq_len(n - NANO_PICK_K + 1L) + NANO_PICK_K - 1L)
    return(lapply(samples, function(s) {
      cl <- s$clusters %||% list()
      if (length(cl) < 2) return(s)
      use(s, nano_best_cluster(cl, vapply(cl, function(c) nano_cluster_ref_score(c$sequence, rk, off + 1L, off + glen), integer(1))))
    }))
  }

  # 没参比：全批所有簇里 guide 错配最少的那个当锚
  anchor <- NULL
  for (i in seq_along(samples)) for (c in samples[[i]]$clusters %||% list()) {
    h <- nano_guide_best_hit(c$sequence, guide_seq)
    if (is.null(h) || h$mismatch > NANO_PICK_GUIDE_MAX_MISMATCH) next
    better <- is.null(anchor) || h$mismatch < anchor$hit$mismatch ||
      (h$mismatch == anchor$hit$mismatch && (c$reads %||% -1L) > (anchor$cluster$reads %||% -1L))
    if (isTRUE(better)) anchor <- list(sample = i, cluster = c, hit = h)
  }
  if (is.null(anchor)) return(samples)
  a <- anchor$cluster$sequence
  if (anchor$hit$reversed) a <- nano_reverse_complement(a)
  s0 <- anchor$hit$start0
  flank_kmers <- c(nano_kmers(substr(a, max(1L, s0 - NANO_PICK_FLANK + 1L), s0)),
                   nano_kmers(substr(a, s0 + glen + 1L, min(nchar(a), s0 + glen + NANO_PICK_FLANK))))
  lapply(seq_along(samples), function(i) {
    s <- samples[[i]]
    cl <- s$clusters %||% list()
    if (i == anchor$sample) return(use(s, anchor$cluster))
    if (length(cl) < 2) return(s)
    use(s, nano_best_cluster(cl, vapply(cl, function(c) nano_flank_score(c$sequence, flank_kmers), integer(1))))
  })
}

# ── ① 定窗口：整包一次 ───────────────────────────────────────────────────

# 在**匹配得上的样本**上把 guide 窗口的坐标定下来。
# 返回 list(start = 0-based, length, amplicon_length, anchored_on, anchor_reversed)。
# 一个都匹配不上，说明这批包与这支料对不上——**当场报错，不要猜**。
#
# 锚取「逐字匹配得上的样本里，一致性序列最常见的那一条」（并列取先出现的），2026-11-06 起
# （Hub docs/editr-nanopore-unified-reads.md 拍板 2）。此前取第一个匹配上的：那一管若在 guide **外面**
# 带着占多数的缺失，没有 Hub 扩增子时截出来的参考就带上它。guide 里面不会有这个问题——
# 编辑过的管 guide 那 20 位与设计序列对不上，本来就当不了锚。
nano_locate_window <- function(samples, guide) {
  design <- guide$design_sequence
  design_rc <- nano_reverse_complement(design)
  hits <- list()
  for (sample in samples) {
    if (!nzchar(sample$consensus)) next
    hit <- regexpr(design, sample$consensus, fixed = TRUE)
    rev <- FALSE
    if (hit <= 0) { hit <- regexpr(design_rc, sample$consensus, fixed = TRUE); rev <- TRUE }
    if (hit > 0) hits[[length(hits) + 1]] <- list(sample = sample, hit = hit, rev = rev,
                                                    key = if (rev) nano_reverse_complement(sample$consensus) else sample$consensus)
  }
  if (length(hits) == 0) {
    stop("这批交付包里没有任何一个样本能匹配上这支料的设计序列——多半是挑错了料，",
         "或者这个包不是这段扩增子的。先人工核对，不要往下算。",
         "如果整批在 guide 处都被编辑过（例如大缺失），没有参比就定不出窗口：本地上传请贴参比序列，",
         "Hub 派发请先在 guide 库采纳扩增子。")
  }
  keys <- vapply(hits, function(h) h$key, character(1))
  counts <- table(keys)[unique(keys)]                 # 按先出现的顺序，which.max 并列取第一个
  h <- hits[[match(names(counts)[which.max(counts)], keys)]]
  list(start = h$hit - 1L, length = nchar(design), amplicon_length = nchar(h$sample$consensus),
       anchored_on = h$sample$slot, anchor_reversed = h$rev)
}

# 设计序列上的第 `site` 位（1-based）在扩增子上的 0-based 下标。
# 注意 锚样本本身是反向交付时，窗口内的第 N 位在扩增子坐标上是**从窗口末尾往回数**。
nano_site_index <- function(window, site) {
  if (isTRUE(window$anchor_reversed)) window$start + (window$length - site)
  else window$start + site - 1L
}

# ── ② 定方向：整条序列比 ─────────────────────────────────────────────────

# 这条一致性序列是不是相对参比反向互补交付的。**拿整条比**，不要拿 guide 那 20 位比。
nano_is_reversed <- function(consensus, reference) {
  if (!nzchar(consensus %||% "") || !nzchar(reference %||% "") ||
      nchar(consensus) != nchar(reference)) return(FALSE)
  a <- strsplit(consensus, "", fixed = TRUE)[[1]]
  b <- strsplit(reference, "", fixed = TRUE)[[1]]
  flipped <- strsplit(nano_reverse_complement(consensus), "", fixed = TRUE)[[1]]
  sum(flipped == b) > sum(a == b)
}

# ── ③ 取一行：反向要镜像行号 + 翻碱基身份 ─────────────────────────────────

# 深度为 0 时返回 NA，**不是 0**——读不出和没编辑是两回事。
nano_fraction <- function(numerator, depth) {
  if (is.na(depth) || depth <= 0) NA_real_ else numerator / depth
}

nano_int <- function(value) {
  v <- suppressWarnings(as.integer(value %||% NA))
  if (length(v) != 1 || is.na(v)) 0L else v
}

# 取这个样本在设计序列第 `site` 位上的读值。频率表读不出时返回 NULL。
nano_read_site <- function(sample, window, guide, site, reversed) {
  freq <- sample$frequency
  if (is.null(freq) || nrow(freq) == 0) return(NULL)
  index <- nano_site_index(window, site)
  # 注意 反向交付的样本，它自己那张频率表也是反着排的，行号要镜像。
  if (isTRUE(reversed)) index <- window$amplicon_length - 1L - index
  if (index < 0 || index >= nrow(freq)) return(NULL)
  row <- freq[index + 1L, , drop = FALSE]
  depth <- nano_int(row[["Depth"]])
  # 注意 **行号镜像与碱基翻身，判据不是同一个，别合成一个 `reversed` 用。**
  # `reversed` 是「相对**锚样本**反向」——行号镜像要的就是它，因为坐标系是锚的。
  # 碱基身份要的是「相对**设计序列**反向」＝ `reversed` 与 `anchor_reversed` 的异或：
  # 锚样本自己就是反向互补交付时，与锚同向的样本 `reversed` 为 FALSE，可它相对
  # 设计序列仍是反的，照 `reversed` 取列会整批读到互补碱基——**而且不报错**。
  # 2026-09-21 真包实测：一个零编辑的样本被报成 98.69% 编辑率（读的是未编辑碱基的占比）。
  # 锚是哪个样本又取决于调用方给的行顺序，所以同一批文件换个顺序提交结果会不一样。
  flip_base <- xor(isTRUE(reversed), isTRUE(window$anchor_reversed))
  count <- function(base) {
    column <- if (flip_base) nano_reverse_complement(base) else base
    nano_int(row[[paste0(column, "_num")]])
  }
  counts <- list(A = count("A"), C = count("C"), G = count("G"), T = count("T"),
                 Del = nano_int(row[["Del_num"]]), Ins = nano_int(row[["Ins_num"]]))
  deleted <- nano_fraction(counts$Del, depth)
  inserted <- nano_fraction(counts$Ins, depth)
  list(
    site = site,
    row_number = index + 1L,
    depth = depth,
    counts = counts,
    # 扫描模式没有产物：这一位的「编辑率」取**总编辑率**＝ 1 - 窗口参考碱基占比（分母是深度、含缺失）。
    # 参考碱基取设计序列在这一位的碱基；可编辑位上它就是 `edit_from`，口径与 nano_site_quality 的
    # total_non_reference 完全一致。热图与 raw 表的 Edit_Rate 因此在扫描里是总编辑率。
    edited_fraction = if (isTRUE(guide$scan)) {
      nano_fraction(depth - count(substr(guide$design_sequence, site, site)), depth)
    } else nano_fraction(count(guide$edit_to), depth),
    deleted_fraction = deleted,
    inserted_fraction = inserted,
    # 要不要把这一位的 indel 摆出来让人看一眼。**不是判定。**
    indel_surfaced = any(c(deleted, inserted) >= NANO_INDEL_SURFACE_THRESHOLD, na.rm = TRUE)
  )
}

# ── 串起来 ───────────────────────────────────────────────────────────────

# 整包按一支 guide 跑完：每个样本的方向、目标位、旁观位、以及窗口里逐位点的读值。
# 每个结果：list(slot, reversed, target, bystander, window = list(...), suspicious_count,
#              skipped_reason)。`readable` = skipped_reason 为空。
#
# 注意 **一个样本读不出不让整包失败**（真包里就有一个频率表是 0 字节）。
# 读不出的那个**留痕说明为什么**，绝不当成「没编辑」。
nano_analyse <- function(samples, guide) {
  window <- nano_locate_window(samples, guide)
  reference <- NULL
  for (s in samples) if (identical(s$slot, window$anchored_on)) reference <- s$consensus
  sites <- guide$target_site
  if (!is.null(guide$bystander_site) && guide$bystander_site != guide$target_site) {
    sites <- c(sites, guide$bystander_site)
  }
  results <- list()
  for (sample in samples) {
    result <- list(
      slot = sample$slot,
      reversed = nano_is_reversed(sample$consensus, reference),
      target = NULL, bystander = NULL, window = list(),
      suspicious_count = if (is.null(sample$suspicious)) 0L else nrow(sample$suspicious),
      source = sample$source %||% "频率表",
      data_note = sample$data_note %||% "",
      skipped_reason = ""
    )
    # 读不出的原因分三类，别混（2026-10-13）：厂商文件坏了（数据瑕疵，可要求重发）/
    # 目标位真的没覆盖（样本问题）/ 坐标对不上（配置问题）。
    if (is.null(sample$frequency) || nrow(sample$frequency) == 0) {
      # 这句文案进 EditR 推 Hub 的金样（tests/fixtures/golden），改字要两仓同步，先别动。
      result$skipped_reason <- "这个样本的频率表是空文件，读不出任何位点"
      results[[length(results) + 1]] <- result
      next
    }
    if (nchar(sample$consensus) != window$amplicon_length) {
      result$skipped_reason <- sprintf("一致性序列长 %d nt，与这批的 %d nt 对不上，坐标没法共用",
                                       nchar(sample$consensus), window$amplicon_length)
      results[[length(results) + 1]] <- result
      next
    }
    readings <- list()
    for (site in seq_len(window$length)) {
      r <- nano_read_site(sample, window, guide, site, result$reversed)
      if (!is.null(r)) readings[[as.character(site)]] <- r
    }
    result$window <- unname(readings)
    if (isTRUE(guide$scan)) {
      # 扫描：没有目标位，**可测位点**（窗口里等于参考碱基的那些）有读段覆盖才算测出来。
      # 全窗口没有一行读值 = 与目标位模式同一句（频率表被截断 / 读不出深度）；有读值但可测位点深度全 0 = 没有读段。
      sites <- nano_editable_sites(guide)
      covered <- vapply(result$window, function(w) w$site %in% sites && !is.na(w$depth) && w$depth > 0, logical(1))
      if (length(result$window) == 0) {
        result$skipped_reason <- if (nrow(sample$frequency) < window$amplicon_length) {
          sprintf("厂商交付的频率表被截断（只有 %d 行 / 共 %d 行），窗口不在其中，且没有可用的 BAM（数据瑕疵，可要求厂商重发）",
                  nrow(sample$frequency), window$amplicon_length)
        } else {
          "窗口那几行读不出深度"
        }
      } else if (!any(covered)) {
        result$skipped_reason <- "窗口里的可测位点没有读段覆盖（深度 0）"
      }
      results[[length(results) + 1]] <- result
      next
    }
    result$target <- readings[[as.character(guide$target_site)]]
    if (!is.null(guide$bystander_site)) {
      result$bystander <- readings[[as.character(guide$bystander_site)]]
    }
    if (is.null(result$target)) {
      result$skipped_reason <- if (nrow(sample$frequency) < window$amplicon_length) {
        sprintf("厂商交付的频率表被截断（只有 %d 行 / 共 %d 行），目标位不在其中，且没有可用的 BAM（数据瑕疵，可要求厂商重发）",
                nrow(sample$frequency), window$amplicon_length)
      } else {
        "目标位那一行读不出深度"
      }
    } else if (result$target$depth <= 0) {
      result$skipped_reason <- "目标位没有读段覆盖（深度 0）"
    }
    results[[length(results) + 1]] <- result
  }
  results
}

# ── 方法版本 4：编辑率从读段比对出（2026-11-06）──────────────────────────────
#
# Hub docs/editr-nanopore-unified-reads.md。此前编辑率读厂商 BAM / 频率表，坐标按**每管自己的
# 一致性序列**：编辑强的管一致性序列在目标位已是编辑后碱基，两可读段被判成「已编辑」，实测高估
# 2.6–7.3 个点；一致性序列长短不一的管（编辑位附近有占多数的缺失）整管跳过。
# 现在每管读段都比对到**同一条参考**（Hub 扩增子，没有就取锚样本一致性序列，见
# nano_indel_reference），逐位计数整理成与频率表同形的表，再交给上面原样不动的 nano_analyse：
# 取数、方向、碱基身份、summary / heatmap / raw 的整形一行没改，换的只是数据来源。
#
# `tables` 是 nano_indel_rows()$tables 里这一组的那几份（按 table_names 取）。
# `reversed`（Orientation 列）仍按**这一管自己的一致性序列相对 guide** 判——那是「交付方向」，
# 与读段比对无关；读段正反都有，按读段多数判会是噪声。

# 这一管的一致性序列相对 guide 是不是反向互补交付的。guide 逐字找不到（编辑过）时，
# 按参考序列上的 12-mer 在正反两条上各命中多少投票。
nano_sample_reversed <- function(consensus, design, reference) {
  if (!nzchar(consensus %||% "")) return(FALSE)
  if (regexpr(design, consensus, fixed = TRUE) > 0) return(FALSE)
  if (regexpr(nano_reverse_complement(design), consensus, fixed = TRUE) > 0) return(TRUE)
  k <- 12L
  if (nchar(reference) < k) return(FALSE)
  kmers <- unique(substring(reference, seq_len(nchar(reference) - k + 1L), seq_len(nchar(reference) - k + 1L) + k - 1L))
  hit <- function(x) sum(vapply(kmers, function(m) grepl(m, x, fixed = TRUE), logical(1)))
  hit(nano_reverse_complement(consensus)) > hit(consensus)
}

nano_analyse_reads <- function(samples, guide, table_names, tables) {
  ok <- list(); idx <- integer(0)
  results <- vector("list", length(samples))
  for (i in seq_along(samples)) {
    s <- samples[[i]]
    t <- tables[[table_names[i]]]
    if (is.null(t) || !is.null(t$error)) {
      results[[i]] <- list(slot = s$slot, reversed = FALSE, target = NULL, bystander = NULL, window = list(),
                           suspicious_count = if (is.null(s$suspicious)) 0L else nrow(s$suspicious),
                           source = "", data_note = "",
                           skipped_reason = if (is.null(t)) NANO_NO_READS_REASON else t$error)
      next
    }
    # 坐标换成参考：一致性序列 = 参考、频率表 = 读段比对计数。nano_analyse 的长度校验、锚、方向因此全部
    # 落在同一条参考上（所有管同向、同长），它的逻辑不用改。
    ok[[length(ok) + 1]] <- list(slot = s$slot, consensus = t$reference, frequency = t$table,
                                 suspicious = s$suspicious, source = t$read_source, data_note = "")
    idx <- c(idx, i)
  }
  if (length(ok)) {
    got <- nano_analyse(ok, guide)
    for (k in seq_along(got)) {
      s <- samples[[idx[k]]]
      got[[k]]$reversed <- nano_sample_reversed(s$consensus, guide$design_sequence, ok[[k]]$consensus)
      results[[idx[k]]] <- got[[k]]
    }
  }
  results
}

nano_readable <- function(result) !nzchar(result$skipped_reason %||% "")

# 窗口里的**可编辑位**：设计序列上碱基等于 edit_from 的那几位（guide 相对 1-based）。
#
# 注意 summary 的 Max / Top 与 heatmap 只看这几位。`edited_fraction` 在别的位上算的是
# 「edit_to 碱基占比」——一个本来就是 T 的位上它恒为 100%，那不是编辑。2026-09-21
# 生产一批 19 管的 Top_Position 全被这种位顶掉；Hub 画热图前有一道「每个位必须是
# 目标碱基」的坐标校验（与 Sanger 那条线同一不变式），全窗口回去它判不出坐标、拒画。
# raw 表照旧回整个窗口：那是逐位点 ACGT 计数，不是编辑率。
nano_editable_sites <- function(guide) {
  bases <- strsplit(guide$design_sequence, "", fixed = TRUE)[[1]]
  which(bases == guide$edit_from)
}

nano_editable_window <- function(result, guide) {
  sites <- nano_editable_sites(guide)
  Filter(function(w) w$site %in% sites, result$window)
}

# ── 整形成 EditR 契约的三张表 ────────────────────────────────────────────
#
# 照 Sanger 那条线的 summary / heatmap / raw 形状出，Hub 那边存表、热图、逐位点表
# 一个字都不用改。比例一律是**百分数**（0–100），读不出是 NA，**不是 0**。

nano_pct <- function(fraction) if (is.null(fraction) || is.na(fraction)) NA_real_ else round(fraction * 100, 2)

# 一位上的**副产物与纯度**。口径与 Sanger 那条线同源，见
# `R/data_processing.R` 的 `calculate_position_quality_metrics()`——那边读的是宽表
# 的 `N<位>_<碱基>` 列，形状不同没法直接复用，所以这里从 `nano_read_site()` 已有的
# counts / depth 重算一遍，**定义一个字不改**。
#
# 为什么要有这三个数（用户 2026-09-21）：CBE 只把 C 脱氨成 U，最终变成 T 要靠修复；
# 修复走别的路时就出 **C→G / C→A**，这是脱氨酶的正常行为，不是异常。
# 只报一个「C→T 编辑率」会让主产物跑到 C→G 的那种批次整个看不出来。
#
# 注意 **与 Sanger 的同名列不可直接横比**：纳米孔每一位 **A+C+G+T+Del = Depth**，
# 所以「总非参比」里**含缺失**，纯度也把缺失算作不纯（它确实是非预期产物）；
# Sanger 那边没有 indel 这回事。
#
# 注意 **但「总非参比」里不含插入**：插入不进深度、也不减参比的计数，见下面
# `nano_base_rates` 那段（实测过）。所以这三个数对插入是**不敏感**的——
# 一条带插入的 read 在这一位照常被当成它读到的那个碱基。
# 要把 indel 拆出来看，用 `Target_Deletion_Rate` 与 `Target_Insertion_Rate` 两列。
#
# 2026-11-05 订正：这里原先写的是「A+C+G+T+Del+Ins = Depth，所以总非参比里含 indel」。
# 那是 2026-09-21 改口径（`3713170` 订正插入与四碱基的关系）时漏改的旧话，
# **与下面 `nano_base_rates` 的实测结论直接冲突**。计算一直是对的，错的只是这段话。
# 一位上的**四碱基占比**（百分数）。Sanger 那条线的同名四列见
# `R/data_processing.R` 的 `read_position_base_rates()`——那边是从宽表的
# `N<位>_<碱基>` 列直接读，这里形状不同，从 counts / depth 算。
#
# 注意 **与 Sanger 的同名列不可直接横比**：这里的分母是测序深度，而**缺失也占着深度**，
# 所以四项之和 = `100 - 缺失率`，不到 100。Sanger 那边没有 indel，四项之和就是 100。
#
# 注意 **插入不在这个减法里**。频率表的一行是一个「比对列」：一条 read 在这一位要么读到
# 某个碱基、要么是缺失，**A/C/G/T/Del 五者互斥**，加起来正好是深度。而插入发生在
# 两位**之间**，同一条 read 可以既在这一位读到 A、又在这一位后面插了东西——它在
# `A_num` 与 `Ins_num` 里**各记一次**。所以 `Target_Insertion_Rate` 与这四格是
# **重叠**的，不是互补的；把六项全加起来会超过 100。
# 注意 这两条 2026-09-21 在真包频率表上**直接数过**，不是推测：两行 `Depth` 都是 1829，
# `A+C+G+T+Del` 都正好是 1829，再加 `Ins` 变成 1830。见 `docs/nanopore-byproducts.md`。
nano_base_rates <- function(reading) {
  out <- c(A = NA_real_, C = NA_real_, G = NA_real_, T = NA_real_)
  if (is.null(reading) || is.na(reading$depth) || reading$depth <= 0) return(out)
  for (base in c("A", "C", "G", "T")) {
    count <- reading$counts[[base]]
    if (!is.null(count) && !is.na(count)) out[[base]] <- count / reading$depth * 100
  }
  out
}

nano_site_quality <- function(reading, guide) {
  out <- list(total_non_reference = NA_real_, unintended_substitution = NA_real_,
              product_purity = NA_real_)
  if (is.null(reading) || is.na(reading$depth) || reading$depth <= 0) return(out)
  reference <- reading$counts[[guide$edit_from]]
  if (is.null(reference)) return(out)
  out$total_non_reference <- 100 - reference / reading$depth * 100
  # 「非预期替换」＝ 既不是参比、也不是想要的那个产物的另外两个碱基之和。
  others <- setdiff(c("A", "C", "G", "T"), c(guide$edit_from, guide$edit_to))
  counts <- vapply(others, function(base) as.numeric(reading$counts[[base]] %||% NA), numeric(1))
  if (!any(is.na(counts))) out$unintended_substitution <- sum(counts) / reading$depth * 100
  # 纯度＝想要的那个产物占「所有非参比」的比例。分母为 0（这一位一点没动）时留 NA，
  # 不写 0 也不写 100——没有非参比读值时，「纯不纯」这个问题不成立。
  if (!is.na(reading$edited_fraction) && out$total_non_reference > 0) {
    out$product_purity <- reading$edited_fraction * 100 / out$total_non_reference * 100
  }
  out
}

# 一位上的**总编辑率**（百分数）：100 - 参考碱基占深度的比例。分母是测序深度、**含缺失**，不分编辑方向、
# 不区分 C→T / C→G。口径与 `nano_site_quality()$total_non_reference` 一字不差（那里要先有 edit_to，这里不要）；
# 与一代测序同名口径**不可横比**。深度 0 / 读不出 → NA，不是 0。
nano_total_edit_rate <- function(reading, reference_base) {
  if (is.null(reading) || is.na(reading$depth) || reading$depth <= 0) return(NA_real_)
  reference <- reading$counts[[reference_base]]
  if (is.null(reference) || is.na(reference)) return(NA_real_)
  100 - reference / reading$depth * 100
}

# 一个检测在窗口里**所有可编辑位**（参考碱基 == target_base 的位）上总编辑率的最大值与所在位点。
# 所有纳米孔结果都出这两个数（2026-11-22，Hub docs/editr-spacer-scan.md 5.4）；扫描检测是它的主指标，
# 目标位检测也出，口径不变。并列取靠前的一位（与 Top_Position 同一规则）。
# 返回 list(rate = 两位小数或 NA, label = "C7" 或 NA, reading = 那一位的读值或 NULL)。
nano_max_total_edit <- function(window, guide) {
  none <- list(rate = NA_real_, label = NA_character_, reading = NULL)
  if (length(window) == 0) return(none)
  rates <- vapply(window, function(w) nano_total_edit_rate(w, guide$edit_from), numeric(1))
  if (all(is.na(rates))) return(none)
  top <- which.max(rates)
  list(rate = round(rates[top], 2), label = paste0(guide$edit_from, window[[top]]$site), reading = window[[top]])
}

# 扫描检测没有目标位，「测序深度」取**最高总编辑位点那一位**的深度（Max_Total_Edit_Rate 的分母，
# 读者拿它判断这个最大值站不站得住）；算不出最高位（可测位点都没读段）时取窗口各位深度的中位数。
#
# **没有读段 → 深度 0，不是 NA**（用户 2026-11-22）：一管混 4–5 个扩增子，台账位点在这一管里常常没有读段，
# 页面要写「深度 0」；两列最高总编辑率仍是 NA（读不出和没编辑是两回事）。「没有读段」指两种情况：
# 这一管没有 fastq / BAM 文件，或读段比对后没有片段对上这条参考（过滤后没有读段）。
# 读段文件读不出、计算进程意外退出这类**不知道有没有读段**的情形仍是 NA，Skipped_Reason 里写明原因。
nano_scan_depth <- function(result, top) {
  if (!is.null(top$reading)) return(as.integer(top$reading$depth))
  if (length(result$window) == 0) {
    return(if (nano_reason_is_no_reads(result$skipped_reason)) 0L else NA_integer_)
  }
  as.integer(floor(stats::median(vapply(result$window, function(w) as.numeric(w$depth), numeric(1)))))
}

nano_reason_is_no_reads <- function(reason) {
  reason <- as.character(reason %||% "")[1]
  identical(reason, NANO_NO_READS_REASON) || startsWith(reason, "过滤后没有读段")
}

# summary：一个 (样本, 检测) 一行。读不出的样本照样占一行，不静默消失。
nano_summary_df <- function(results, table_names, guide, analysis_guide = guide$design_sequence) {
  rows <- lapply(seq_along(results), function(i) {
    r <- results[[i]]
    t <- r$target
    b <- r$bystander
    scan <- isTRUE(guide$scan)
    window <- nano_editable_window(r, guide)
    window_rates <- vapply(window, function(w) nano_pct(w$edited_fraction), numeric(1))
    # 扫描没有产物：依赖目标位 / 产物的列都留 NA。注意 「列保留」只在这张数据框（与结果包 Excel）里成立；推送时 NA 整键省略，
    # 全扫描批次每行都没有 Target_Position_Edit_Rate，Hub 靠它认「这是 EditR 结果表」，所以由 build_curate_payload 在 JSON 层补空串。
    top <- if (scan) NA_integer_ else if (length(window_rates) && any(!is.na(window_rates))) which.max(window_rates) else NA_integer_
    mt <- nano_max_total_edit(window, guide)
    # 副产物与纯度：**只剩 Top 位一份**（目标位那三列 2026-09-21 已换成四碱基占比）。
    # 旁观位只取编辑率，也照 Sanger（`R/data_processing.R`：Hub 那边旁观位只要两列）。
    pq <- if (is.na(top)) nano_site_quality(NULL, guide) else nano_site_quality(window[[top]], guide)
    tb <- nano_base_rates(t)
    round2 <- function(v) if (is.na(v)) NA_real_ else round(v, 2)
    data.frame(
      Table_Name = table_names[i],
      Target_Base = guide$edit_from,
      Edited_Base = if (scan) NA_character_ else guide$edit_to,
      Target_Position = if (scan) NA_character_ else paste0(guide$edit_from, guide$target_site),
      Target_Position_Edit_Rate = if (is.null(t)) NA_real_ else nano_pct(t$edited_fraction),
      # 目标位上的四碱基占比（2026-09-21 换进来，替掉「总非参比 / 非预期替换 / 产物纯度」
      # 三列，与 Sanger 那条线同一次改动）。分母是深度，四项之和 = 100 - 缺失率。
      Target_A_Rate = round2(tb[["A"]]),
      Target_C_Rate = round2(tb[["C"]]),
      Target_G_Rate = round2(tb[["G"]]),
      Target_T_Rate = round2(tb[["T"]]),
      Bystander_Position = if (is.null(guide$bystander_site)) NA_character_ else paste0(guide$edit_from, guide$bystander_site),
      Bystander_Position_Edit_Rate = if (is.null(b)) NA_real_ else nano_pct(b$edited_fraction),
      Editable_Sites = length(window),
      Max_Edit_Rate = if (is.na(top)) NA_real_ else window_rates[top],
      Top_Position = if (is.na(top)) NA_character_ else paste0(guide$edit_from, window[[top]]$site),
      Top_Position_Edit_Rate = if (is.na(top)) NA_real_ else window_rates[top],
      # 最高总编辑率与所在位（2026-11-22，OT 全窗口扫描）：窗口里所有可编辑位上 100 - 参考占比的最大值。
      # 所有纳米孔结果都发；扫描检测只有这两个数是主指标。口径见 docs/metrics.md「最高总编辑率」。
      Max_Total_Edit_Rate = mt$rate,
      Top_Total_Edit_Position = mt$label,
      # Sanger 侧这一列 = 100 - 参比占比（`R/analysis.R:371`），与总非参比同值。
      # 原先写死成 NA，现在按同一定义真正填上。
      Non_Target_Edit_Rate_at_Top_Position = round2(pq$total_non_reference),
      Unintended_Substitution_Rate_at_Top_Position = round2(pq$unintended_substitution),
      Edit_Product_Purity_at_Top_Position = round2(pq$product_purity),
      Analysis_Guide = analysis_guide,
      # 纳米孔独有的几列。Hub 存表时列名取并集，多出来的列直接进。
      Orientation = if (isTRUE(r$reversed)) "反向互补" else "正向",
      Depth = if (scan) nano_scan_depth(r, mt) else if (is.null(t)) NA_integer_ else t$depth,
      Target_Deletion_Rate = if (is.null(t)) NA_real_ else nano_pct(t$deleted_fraction),
      Target_Insertion_Rate = if (is.null(t)) NA_real_ else nano_pct(t$inserted_fraction),
      Suspicious_Sites = r$suspicious_count,
      Skipped_Reason = r$skipped_reason %||% "",
      stringsAsFactors = FALSE
    )
  })
  if (length(rows) == 0) return(data.frame())
  do.call(rbind, rows)
}

# heatmap：一个 (样本, 窗口里的**可编辑位**) 一行。`Position` 是 guide 相对 1-based。
# 只出目标碱基所在的位（`nano_editable_sites`），与 Sanger 那条线的 heatmap 同一口径。
nano_heatmap_df <- function(results, table_names, guide) {
  rows <- list()
  for (i in seq_along(results)) {
    for (w in nano_editable_window(results[[i]], guide)) {
      rate <- nano_pct(w$edited_fraction)
      if (is.na(rate)) next
      rows[[length(rows) + 1]] <- data.frame(
        Table_Name = table_names[i], Position = w$site,
        Position_Label = paste0(guide$edit_from, w$site), Edit_Rate = rate,
        stringsAsFactors = FALSE)
    }
  }
  if (length(rows) == 0) {
    return(data.frame(Table_Name = character(), Position = integer(),
                      Position_Label = character(), Edit_Rate = numeric(),
                      stringsAsFactors = FALSE))
  }
  do.call(rbind, rows)
}

# raw：逐位点**长表**，一行一位。注意 不转宽表——594 个位点转过去就是上千列。
nano_raw_df <- function(results, table_names) {
  rows <- list()
  for (i in seq_along(results)) {
    for (w in results[[i]]$window) {
      rows[[length(rows) + 1]] <- data.frame(
        Table_Name = table_names[i], Guide_Position = w$site, Table_Row = w$row_number,
        Depth = w$depth, A = w$counts$A, C = w$counts$C, G = w$counts$G, T = w$counts$T,
        Del = w$counts$Del, Ins = w$counts$Ins,
        Edit_Rate = nano_pct(w$edited_fraction),
        # 注意 这一列是**提示**不是判定：5% 只决定要不要摆出来让人看一眼。
        Indel_Flag = if (isTRUE(w$indel_surfaced)) "看一眼" else "",
        stringsAsFactors = FALSE)
    }
  }
  if (length(rows) == 0) return(data.frame())
  do.call(rbind, rows)
}

# ── 按「检测」分组跑整个会话 ───────────────────────────────────────────────
#
# `rows` 是 Hub 派发参数（人核对后）的那份：
#   list(list(file = "<样本目录号>", detections = list(list(target = "GENE_A", guide = "ACGT…",
#        target_position = 6, bystander_position = 8, target_base = "C", edited_base = "T"), …)), …)
# 同一支 guide（序列 + 位点 + 碱基都相同）的样本合成一组定一次窗口；
# 一个样本目录有几条检测就出几行，Table_Name = 目录号（一条）或 `目录号#目标名`（多条）。
nano_detection_key <- function(d) {
  key <- paste(toupper(trimws(d$guide %||% "")), d$target_position %||% "", d$bystander_position %||% "",
               toupper(d$target_base %||% ""), toupper(d$edited_base %||% ""), sep = "|")
  # 2026-11-22：带 window_mode 的检测（扫描）与不带的**即使序列相同也不合并**——两者对读值的取法不同。
  # 扫描检测的扩增子是台账快照里**逐检测**冻结的（同一个位点用不同引物对测，扩增子就不同），
  # 所以扩增子与起点也进 key；否则第二个检测会静默拿第一个的扩增子当参考。
  # 不带 window_mode 时 key 与此前逐字相同，既有分组与结果不变。
  # 注意 扫描分支的字段用 `[[ ]]`（精确匹配）：`d$amplicon` 缺时会部分匹配到 `amplicon_guide_offset`。
  if (!is.null(d[["window_mode"]])) {
    key <- paste0(key, "|window_mode=", paste(as.character(d[["window_mode"]]), collapse = ","),
                  "|", toupper(trimws(as.character(d[["amplicon"]] %||% ""))), "@", as.character(d[["amplicon_guide_offset"]] %||% ""))
  }
  key
}

# 把派发行归一、按检测分组。返回 list(groups, errors)；每组 list(detection, slots, table_names)。
# 2026-11-05 从 nano_analyze_rows 里抽出来，indel 那条（R/nanopore_indel.R）用同一套分组与 Table_Name，
# 页面才能把两边的结果按名字对上。
nano_detection_groups <- function(rows, slots) {
  errors <- list()

  # 归一：每行至少一条检测；没写 detections 的行按顶层字段当一条。
  norm_rows <- list()
  for (r in rows) {
    slot <- as.character(r$file %||% "")
    if (!nzchar(slot)) next
    dets <- r$detections %||% list()
    if (length(dets) == 0) {
      dets <- list(list(target = r[["target"]] %||% "", guide = r[["guide"]] %||% "",
                        target_position = r$target_position, bystander_position = r$bystander_position,
                        target_base = r$target_base, edited_base = r$edited_base))
    }
    norm_rows[[length(norm_rows) + 1]] <- list(slot = slot, detections = dets)
  }

  # 按检测分组
  groups <- list()
  for (r in norm_rows) {
    multi <- length(r$detections) > 1
    for (d in r$detections) {
      if (!(r$slot %in% slots)) {
        errors[[length(errors) + 1]] <- list(file = r$slot, error = "交付包里没有这个样本目录",
                                             error_code = "missing_sample", error_label = "缺样本")
        next
      }
      key <- nano_detection_key(d)
      # `[["target"]]` 不是 `$target`：`$` 会部分匹配，没有 target 的检测会取到 target_base（表名变成「管号#C」）
      table_name <- if (multi) paste0(r$slot, "#", d[["target"]] %||% "") else r$slot
      g <- groups[[key]] %||% list(detection = d, slots = character(0), table_names = character(0))
      g$slots <- c(g$slots, r$slot)
      g$table_names <- c(g$table_names, table_name)
      groups[[key]] <- g
    }
  }
  list(groups = groups, errors = errors)
}

# `reads` = nano_indel_rows(root, rows) 的结果（后台任务算好的那份）；不给就当场同步算一遍。
# 返回值多一项 `indel`（= reads$samples），调用方据此并 indel 五列与 indel 工作表。
nano_analyze_rows <- function(root, rows, reads = NULL, cores = 1L) {
  started <- Sys.time()
  if (is.null(reads)) reads <- nano_indel_rows(root, rows, cores = cores)
  samples <- nano_read_package(root, counts = FALSE)
  by_slot <- setNames(samples, vapply(samples, function(s) s$slot, character(1)))
  summary_parts <- list(); heatmap_parts <- list(); raw_parts <- list()
  name_map <- list()
  # Table_Name → 读值来源与数据瑕疵。不进 summary（那是对外契约的列），由调用方决定怎么摆。
  sources <- list()
  grouped <- nano_detection_groups(rows, names(by_slot))
  groups <- grouped$groups
  errors <- grouped$errors

  for (key in names(groups)) {
    g <- groups[[key]]
    d <- g$detection
    guide <- tryCatch(nano_detection_spec(d), error = function(e) e)
    if (inherits(guide, "error")) {
      for (i in seq_along(g$slots)) {
        errors[[length(errors) + 1]] <- list(file = g$table_names[i], error = conditionMessage(guide),
                                             error_code = "bad_guide", error_label = "位点声明不合法")
      }
      next
    }
    # 与 nano_indel_rows 挑同一个簇（方法版本 8），方向判断才用得上对的那条一致性序列
    group_samples <- nano_pick_clusters(unname(by_slot[g$slots]), d[["guide"]], d[["amplicon"]], d[["amplicon_guide_offset"]])
    gt <- reads$tables[g$table_names]
    ref_errors <- Filter(function(t) !is.null(t) && isTRUE(t$ref_error), gt)
    results <- if (length(ref_errors) && length(ref_errors) == length(g$table_names)) {
      simpleError(ref_errors[[1]]$error)                # 整组定不出参考 = 以前的「定不出窗口」
    } else tryCatch(nano_analyse_reads(group_samples, guide, g$table_names, gt), error = function(e) e)
    if (inherits(results, "error")) {
      for (i in seq_along(g$slots)) {
        errors[[length(errors) + 1]] <- list(file = g$table_names[i], error = conditionMessage(results),
                                             error_code = "no_window", error_label = "定不出窗口")
      }
      next
    }
    summary_parts[[length(summary_parts) + 1]] <- nano_summary_df(results, g$table_names, guide)
    heatmap_parts[[length(heatmap_parts) + 1]] <- nano_heatmap_df(results, g$table_names, guide)
    raw_parts[[length(raw_parts) + 1]] <- nano_raw_df(results, g$table_names)
    for (i in seq_along(results)) {
      name_map[[g$table_names[i]]] <- g$slots[i]
      sources[[g$table_names[i]]] <- list(source = results[[i]]$source, data_note = results[[i]]$data_note)
      if (!nano_readable(results[[i]])) {
        errors[[length(errors) + 1]] <- list(file = g$table_names[i], error = results[[i]]$skipped_reason,
                                             error_code = "unreadable", error_label = "读不出")
      }
    }
  }

  bind <- function(parts) {
    parts <- parts[vapply(parts, function(p) !is.null(p) && nrow(p) > 0, logical(1))]
    if (length(parts) == 0) data.frame() else do.call(rbind, parts)
  }
  summary_df <- bind(summary_parts)
  n_rows <- if (nrow(summary_df)) nrow(summary_df) else 0L
  n_success <- if (n_rows) sum(!nzchar(summary_df$Skipped_Reason)) else 0L
  list(
    summary_df = summary_df,
    heatmap_df = bind(heatmap_parts),
    raw_df = bind(raw_parts),
    errors = errors,
    # Table_Name → 样本目录号。Hub 的 file_map 按目录号建，回传时靠它对回去。
    name_map = name_map,
    sources = sources,
    n_files = length(samples),
    n_success = n_success,
    indel = reads$samples,
    processing_mode = "nanopore",
    elapsed_seconds = round(as.numeric(difftime(Sys.time(), started, units = "secs")), 2)
  )
}
