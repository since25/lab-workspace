# 纳米孔交付包的解析（2026-09-20 从 Hub 搬来，用例逐条对应）。
#
# 守的是三个「有数、看着正常、但是错的」的坑：
#   ① 定位：拿 guide 那 20 nt 逐样本精确匹配，编辑到满的样本上找不到——
#      而「找不到窗口」和「编辑率 100%」长得一模一样；
#   ② 方向：反向互补交付的样本，不镜像行号就会去读一个完全无关的位置；
#   ③ 碱基身份：反向上同一个 C→T 表现为 G→A，只镜像不翻碱基会去读一个恒为 0 的列。
# 三条都用**合成包**造出来测。真包不进仓库。
source("R/nanopore.R")
suppressMessages(source("R/nanopore_indel.R"))

source("tests/fixtures/nanopore_synth.R")
by_slot <- function(xs) setNames(xs, vapply(xs, function(x) x$slot, character(1)))
approx <- function(a, b, tol = 0.01) !is.na(a) && abs(a - b) <= tol
expect_error_like <- function(expr, pattern) {
  msg <- tryCatch({ force(expr); "" }, error = function(e) conditionMessage(e))
  stopifnot(nzchar(msg), grepl(pattern, msg, fixed = TRUE))
}

# 前半段测的是**取数与整形**（nano_analyse 吃频率表）：不配读段，频率表就是频率表。
# 后半段 nano_analyze_rows 走方法版本 4（读段比对），用配了读段的那份包 `root_reads`。
root <- make_package(with_reads = FALSE)
root_reads <- make_package()

# ── 读文件 ───────────────────────────────────────────────────────────────
samples <- by_slot(nano_read_package(root))
stopifnot(nrow(samples[["9"]]$frequency) == nchar(AMPLICON))    # 制表符那份
stopifnot(nrow(samples[["27"]]$frequency) == nchar(AMPLICON))   # 逗号那份
stopifnot(identical(names(nano_read_package(root) |> by_slot())[1:2], c("9", "27")))  # 按数值排
stopifnot(nrow(samples[["55"]]$frequency) == 0, nzchar(samples[["55"]]$consensus))
stopifnot(identical(names(samples[["9"]]$frequency)[1], "Clust"))   # 表头的 # 去掉了
empty <- tempfile("empty_"); dir.create(empty)
expect_error_like(nano_read_package(empty), "认得出的样本目录")

# ── ① 定窗口：整包一次 ───────────────────────────────────────────────────
window <- nano_locate_window(unname(samples), guide_spec())
stopifnot(window$start == nchar(LEFT), window$length == nchar(GUIDE),
          window$amplicon_length == nchar(AMPLICON))
# **这条是坑①本身**：27 号编辑到 100%，guide 那 20 nt 在它身上不存在。
stopifnot(regexpr(GUIDE, samples[["27"]]$consensus, fixed = TRUE) < 0)
stopifnot(regexpr(nano_reverse_complement(GUIDE), samples[["27"]]$consensus, fixed = TRUE) < 0)
results <- by_slot(nano_analyse(unname(samples), guide_spec()))
stopifnot(nano_readable(results[["27"]]), approx(results[["27"]]$target$edited_fraction, 1.0))
other <- nano_guide_spec("TTTTTTTTTTTTTTTTTTTT", 1, "T", "C")
expect_error_like(nano_locate_window(unname(samples), other), "没有任何一个样本能匹配")

# ── ②③ 方向、镜像行号、碱基身份 ─────────────────────────────────────────
stopifnot(isTRUE(nano_is_reversed(nano_reverse_complement(AMPLICON), AMPLICON)))
stopifnot(!nano_is_reversed(AMPLICON, AMPLICON), !nano_is_reversed("ACGT", AMPLICON))
stopifnot(identical(names(results)[vapply(results, function(r) r$reversed, logical(1))], c("44", "45")))
forward_row <- results[["9"]]$target$row_number
reverse_row <- results[["44"]]$target$row_number
stopifnot(forward_row == TARGET_INDEX0 + 1L, reverse_row == nchar(AMPLICON) - TARGET_INDEX0,
          forward_row != reverse_row)
# **坑③**：44 号造的是 60% 编辑，反向上读出来必须还是 60%。
stopifnot(approx(results[["44"]]$target$edited_fraction, 0.60))
stopifnot(approx(results[["45"]]$target$edited_fraction, 1.0))
stopifnot(results[["27"]]$target$edited_fraction == results[["45"]]$target$edited_fraction)

# ── 收什么、不收什么 ─────────────────────────────────────────────────────
stopifnot(length(results[["9"]]$window) == nchar(GUIDE))
stopifnot(identical(vapply(results[["9"]]$window, function(w) w$site, integer(1)), seq_len(nchar(GUIDE))))
stopifnot(all(vapply(results, function(r) is.null(r$bystander), logical(1))))
with_bys <- by_slot(nano_analyse(unname(samples), guide_spec(bystander = 8)))
stopifnot(!is.null(with_bys[["9"]]$bystander), with_bys[["9"]]$bystander$site == 8L)
# 厂商质控元数据一个都不收
for (r in results) stopifnot(!any(c("ratio", "complete", "sus", "num", "len") %in% names(r)))
# 深度为零时编辑率是 NA 不是 0
zero <- file.path(tempfile("zero_"), "order_PROJ-001"); dir.create(zero, recursive = TRUE)
write_sample(zero, "1", AMPLICON, edited_index = TARGET_INDEX0, edited_fraction = 0, depth = 0L)
z <- nano_analyse(nano_read_package(zero), guide_spec())
stopifnot(is.null(z[[1]]$target) || is.na(z[[1]]$target$edited_fraction), !nano_readable(z[[1]]))

# ── 一个坏样本不拖累整包 ─────────────────────────────────────────────────
bad <- results[["55"]]
stopifnot(!nano_readable(bad), grepl("空文件", bad$skipped_reason), is.null(bad$target))
stopifnot(sum(vapply(results, nano_readable, logical(1))) == 4, length(results) == 5)

# ── indel 只浮现不判定 ───────────────────────────────────────────────────
indel <- file.path(tempfile("indel_"), "order_PROJ-001"); dir.create(indel, recursive = TRUE)
write_sample(indel, "1", AMPLICON, edited_index = TARGET_INDEX0, edited_fraction = 0.3,
             depth = 1000L, dels = 120L, ins = 3L)
t <- nano_analyse(nano_read_package(indel), guide_spec())[[1]]$target
stopifnot(approx(t$deleted_fraction, 0.12), isTRUE(t$indel_surfaced), t$counts$Del == 120L, t$counts$Ins == 3L)
stopifnot(all(!vapply(results[["9"]]$window, function(w) isTRUE(w$indel_surfaced), logical(1))))

# ── 位点声明拒绝胡说 ─────────────────────────────────────────────────────
expect_error_like(nano_guide_spec(GUIDE, 99, "C", "T"), "落在设计序列之外")
expect_error_like(nano_guide_spec("", 1, "C", "T"), "定不出 guide 窗口")
expect_error_like(nano_guide_spec(GUIDE, 1, "", ""), "编辑方向")

# ── 整形：summary / heatmap / raw 照 EditR 契约 ──────────────────────────
names_ <- names(results)
sm <- nano_summary_df(unname(results), names_, guide_spec())
stopifnot(nrow(sm) == 5, all(c("Table_Name", "Target_Position_Edit_Rate", "Analysis_Guide",
                              "Orientation", "Depth", "Skipped_Reason") %in% names(sm)))
stopifnot(sm$Target_Position[1] == "C6", approx(sm$Target_Position_Edit_Rate[sm$Table_Name == "44"], 60, 0.5))
stopifnot(is.na(sm$Target_Position_Edit_Rate[sm$Table_Name == "55"]), nzchar(sm$Skipped_Reason[sm$Table_Name == "55"]))
stopifnot(!any(c("ratio", "complete", "sus") %in% tolower(names(sm))))
# summary 的 Top / Max 只看可编辑位：27 号只在第 6 位编辑到 100%，Top 必须是 C6，
# 不能被窗口里本来就是 T 的位（那里 edit_to 占比恒为 100%）顶掉。
editable <- nano_editable_sites(guide_spec())
# 55 号频率表是空的，窗口一位都读不出，Editable_Sites 是 0——只查读得出的那几行
stopifnot(identical(editable, c(6L, 7L, 8L, 14L, 19L)), all(sm$Editable_Sites[!nzchar(sm$Skipped_Reason)] == length(editable)))
stopifnot(sm$Top_Position[sm$Table_Name == "27"] == "C6", approx(sm$Max_Edit_Rate[sm$Table_Name == "27"], 100, 0.5))
hm <- nano_heatmap_df(unname(results), names_, guide_spec())
# heatmap 只出可编辑位（与 Sanger 同口径），不是整个窗口——Hub 的坐标校验靠这条不变式
stopifnot(nrow(hm) == 4 * length(editable), identical(names(hm), c("Table_Name", "Position", "Position_Label", "Edit_Rate")))
stopifnot(all(hm$Position %in% editable), all(hm$Position_Label == paste0("C", hm$Position)))
stopifnot(hm$Position_Label[hm$Table_Name == "9" & hm$Position == 6] == "C6")
rw <- nano_raw_df(unname(results), names_)
stopifnot(nrow(rw) == 4 * nchar(GUIDE), all(c("Guide_Position", "Table_Row", "Depth", "A", "C", "G", "T", "Del", "Ins", "Edit_Rate", "Indel_Flag") %in% names(rw)))

# ── 按检测分组跑整个会话：一管两个目标各自定窗口 ────────────────────────
# 第二支 guide 落在 RIGHT 段（正向样本上），与第一支长度相同——正是 Hub 侧会静默算错的形状。
GUIDE2 <- substr(RIGHT, 1, 20)
rows <- list(
  list(file = "9", detections = list(
    list(target = "GENE_A", guide = GUIDE, target_position = 6, target_base = "C", edited_base = "T"),
    list(target = "GENE_B", guide = GUIDE2, target_position = 9, target_base = "C", edited_base = "T"))),
  list(file = "44", detections = list(
    list(target = "GENE_A", guide = GUIDE, target_position = 6, target_base = "C", edited_base = "T"))),
  list(file = "404", detections = list(
    list(target = "GENE_A", guide = GUIDE, target_position = 6, target_base = "C", edited_base = "T")))
)
out <- nano_analyze_rows(root_reads, rows)
stopifnot(identical(sort(out$summary_df$Table_Name), sort(c("9#GENE_A", "9#GENE_B", "44"))))
stopifnot(identical(out$name_map[["9#GENE_B"]], "9"), identical(out$name_map[["44"]], "44"))
# 第二支 guide 的窗口是自己定的（RIGHT 段第 9 位是 C，没编辑 → 0%），不是套第一支的坐标
b <- out$summary_df[out$summary_df$Table_Name == "9#GENE_B", ]
stopifnot(b$Target_Position == "C9", approx(b$Target_Position_Edit_Rate, 0, 0.01))
stopifnot(approx(out$summary_df$Target_Position_Edit_Rate[out$summary_df$Table_Name == "44"], 60, 0.5))
# 交付包里没有的样本目录点名报错，不静默
stopifnot(any(vapply(out$errors, function(e) identical(e$file, "404") && e$error_code == "missing_sample", logical(1))))
stopifnot(out$processing_mode == "nanopore", out$n_files == 5, out$n_success == 3)
# 没写 detections 的行按顶层字段当一条
flat <- nano_analyze_rows(root_reads, list(list(file = "9", guide = GUIDE, target_position = 6, target_base = "C", edited_base = "T")))
stopifnot(identical(flat$summary_df$Table_Name, "9"), approx(flat$summary_df$Target_Position_Edit_Rate, 0, 0.01))
# 只派了满编辑那一个样本：窗口定不出来是**对的**（坑①），要点名报错而不是给一条假结果
lone <- nano_analyze_rows(root_reads, list(list(file = "27", guide = GUIDE, target_position = 6, target_base = "C", edited_base = "T")))
stopifnot(nrow(lone$summary_df) == 0, any(vapply(lone$errors, function(e) e$error_code == "no_window", logical(1))))
# 订单目录多套一层也认得出
wrapped <- tempfile("wrapped_"); dir.create(wrapped)
invisible(file.copy(root, wrapped, recursive = TRUE))
stopifnot(basename(nano_package_root(wrapped)) == "order_PROJ-001")

# ── ③的反面：**锚样本自己是反向交付**时，碱基身份不能照 `reversed` 翻 ──────────
# 2026-09-21 真包实测暴露：窗口坐标定在哪个样本上，取决于调用方给的行顺序；
# 锚恰好是反向互补交付的那个时，与锚同向的样本 `reversed` 为 FALSE，可它相对
# **设计序列**仍是反的。照 `reversed` 取列 → 整批读到互补碱基，零编辑的样本被
# 报成 98.69% 编辑率，**不报错、不留痕**。判据必须是两者的异或。
anchored_rc <- file.path(tempfile("rcanchor_"), "order_PROJ-001"); dir.create(anchored_rc, recursive = TRUE)
RC_AMPLICON <- nano_reverse_complement(AMPLICON)
RC_TARGET <- nchar(AMPLICON) - 1L - TARGET_INDEX0
RC_EDITED <- nano_reverse_complement("T")   # 反向上 C→T 记作 G→A
# 1 号零编辑 → 一致性序列没变 → guide 的反向互补在它身上找得到 → 它当锚，且锚是反向的
write_sample(anchored_rc, "1", RC_AMPLICON, edited_index = RC_TARGET, edited_to = RC_EDITED, edited_fraction = 0)
write_sample(anchored_rc, "2", AMPLICON,    edited_index = TARGET_INDEX0, edited_to = "T", edited_fraction = 0.30, dels = 70L, ins = 5L)
write_sample(anchored_rc, "3", RC_AMPLICON, edited_index = RC_TARGET, edited_to = RC_EDITED, edited_fraction = 0.40)
rc_samples <- by_slot(nano_read_package(anchored_rc))
rc_window <- nano_locate_window(unname(rc_samples), guide_spec())
stopifnot(rc_window$anchored_on == "1", isTRUE(rc_window$anchor_reversed))
rc_results <- by_slot(nano_analyse(unname(rc_samples), guide_spec()))
# 造的是 0 / 30% / 40%，读出来必须还是 0 / 30% / 40%——锚的方向不该改变任何一个数
stopifnot(approx(rc_results[["1"]]$target$edited_fraction, 0.00))
stopifnot(approx(rc_results[["2"]]$target$edited_fraction, 0.30))
stopifnot(approx(rc_results[["3"]]$target$edited_fraction, 0.40))
# 行号镜像那一步照旧按「相对锚」走：与锚同向的读镜像行，反过来的读正向行
stopifnot(rc_results[["1"]]$target$row_number == RC_TARGET + 1L,
          rc_results[["3"]]$target$row_number == RC_TARGET + 1L,
          rc_results[["2"]]$target$row_number == TARGET_INDEX0 + 1L)
# Del / Ins 不存在互补一说，任何时候都直读
stopifnot(approx(rc_results[["2"]]$target$deleted_fraction, 0.07),
          approx(rc_results[["2"]]$target$inserted_fraction, 0.005))

# 同一批文件 + 同一支 guide，**行顺序换了结果必须一样**（锚会跟着顺序变）
# 方法版本 4 那条路（nano_analyze_rows）从读段出编辑率：另拷一份包、给三管配上同样构成的读段
# （不往原包里写，免得上面频率表那几条断言读到 BAM 逐位计数）。
anchored_rc_reads <- file.path(tempfile("rcreads_"), "order_PROJ-001"); dir.create(dirname(anchored_rc_reads))
invisible(file.copy(anchored_rc, dirname(anchored_rc_reads), recursive = TRUE))
write_sample_reads(anchored_rc_reads, "1", RC_AMPLICON, edited_index = RC_TARGET, edited_to = RC_EDITED, edited_fraction = 0)
write_sample_reads(anchored_rc_reads, "2", AMPLICON,    edited_index = TARGET_INDEX0, edited_to = "T", edited_fraction = 0.30)
write_sample_reads(anchored_rc_reads, "3", RC_AMPLICON, edited_index = RC_TARGET, edited_to = RC_EDITED, edited_fraction = 0.40)
rc_rows <- function(order) lapply(order, function(s)
  list(file = s, guide = GUIDE, target_position = 6, target_base = "C", edited_base = "T"))
rate_of <- function(order) {
  d <- nano_analyze_rows(anchored_rc_reads, rc_rows(order))$summary_df
  d$Target_Position_Edit_Rate[match(c("1", "2", "3"), d$Table_Name)]
}
forward_anchor <- rate_of(c("2", "1", "3"))   # 2 号正向先出现 → 锚是正向
reverse_anchor <- rate_of(c("1", "2", "3"))   # 1 号反向先出现 → 锚是反向
stopifnot(all(abs(forward_anchor - c(0, 30, 40)) <= 0.5))
stopifnot(identical(forward_anchor, reverse_anchor), identical(rate_of(c("3", "2", "1")), reverse_anchor))

# ── 方法版本 4（2026-11-06，Hub docs/editr-nanopore-unified-reads.md）──────────────────
# 生产实测：编辑位附近带占多数缺失的管，一致性序列短 1–2 nt，旧口径「长度对不上、坐标没法共用」整管跳过。
# 新口径所有管的读段比对到同一条参考，这种管照常有数；锚取最常见的那条一致性序列（拍板 2）。
lv <- file.path(tempfile("lenvar_"), "order_PROJ-001"); dir.create(lv, recursive = TRUE)
TAIL <- "GATCCTAGGCATTCAGGACT"                                   # 让固定缺失离两端都远，比对不两可
AMP2 <- paste0(AMPLICON, TAIL)                                   # 80
AMP2_DEL <- paste0(AMPLICON, substr(TAIL, 1, 3), substr(TAIL, 6, 20))  # 78：guide 下游 2 nt 固定缺失
for (x in list(list("1", AMP2_DEL, 0.25), list("2", AMP2, 0), list("3", AMP2, 0.10))) {
  write_sample(lv, x[[1]], x[[2]], edited_index = TARGET_INDEX0, edited_fraction = x[[3]])
  write_sample_reads(lv, x[[1]], x[[2]], edited_index = TARGET_INDEX0, edited_to = "T", edited_fraction = x[[3]])
}
# 锚：1 号排第一，但 2、3 号的一致性序列相同、占多数 → 锚落在 2 号
stopifnot(nano_locate_window(nano_read_package(lv, counts = FALSE), guide_spec())$anchored_on == "2")
# 旧口径（频率表 / BAM 逐位，按每管一致性序列取坐标）：1 号整管跳过——这正是要修的
old_lv <- by_slot(nano_analyse(nano_read_package(lv), guide_spec()))
stopifnot(grepl("一致性序列长 78 nt", old_lv[["1"]]$skipped_reason, fixed = TRUE))
lv_rows <- lapply(c("1", "2", "3"), function(f) list(file = f, guide = GUIDE, target_position = 6, target_base = "C", edited_base = "T"))
lv_out <- nano_analyze_rows(lv, lv_rows)$summary_df
stopifnot(all(!nzchar(lv_out$Skipped_Reason)), all(lv_out$Depth == 200))
stopifnot(all(abs(lv_out$Target_Position_Edit_Rate[match(c("1", "2", "3"), lv_out$Table_Name)] - c(25, 0, 10)) <= 0.01))
# raw 的 Table_Row 是参考序列上的位次：三管同一套坐标
lv_raw <- nano_analyze_rows(lv, lv_rows)$raw_df
stopifnot(length(unique(lv_raw$Table_Row[lv_raw$Guide_Position == 6])) == 1)
# 没有读段文件 → 读不出，原因写明；**不退回频率表旧口径**（拍板 1）
nr <- nano_analyze_rows(root_reads, list(list(file = "55", guide = GUIDE, target_position = 6, target_base = "C", edited_base = "T"),
                                         list(file = "9", guide = GUIDE, target_position = 6, target_base = "C", edited_base = "T")))
stopifnot(identical(nr$summary_df$Skipped_Reason[nr$summary_df$Table_Name == "55"], NANO_NO_READS_REASON),
          is.na(nr$summary_df$Target_Position_Edit_Rate[nr$summary_df$Table_Name == "55"]))
# Orientation 仍按这一管自己的一致性序列判（交付方向），满编辑、guide 逐字找不到的管也判得出
# （带上 9 号：组里要有一管逐字匹配得上 guide 才定得出参考，见上面「只派了满编辑那一个样本」）
ori <- nano_analyze_rows(root_reads, lapply(c("9", "27", "45"), function(f)
  list(file = f, guide = GUIDE, target_position = 6, target_base = "C", edited_base = "T")))$summary_df
stopifnot(identical(ori$Orientation[match(c("27", "45"), ori$Table_Name)], c("正向", "反向互补")))

# ── 副产物与纯度：CBE 跑去变成 C→G / C→A 时必须看得见 ────────────────────
# 2026-09-21 加。CBE 只把 C 脱氨成 U，变 T 要靠修复；修复走别的路就出 C→G / C→A，
# 这是脱氨酶的正常行为。只报一个「C→T 编辑率」会让主产物跑到 C→G 的批次整个看不出来。
# 造一个目标位构成为「C 60% / T 20% / G 8% / A 2% / 缺失 10%」的样本（加起来正好 100%）。
byproduct <- file.path(tempfile("byproduct_"), "order_PROJ-001"); dir.create(byproduct, recursive = TRUE)
write_sample(byproduct, "1", AMPLICON, edited_index = TARGET_INDEX0, depth = 1000L,
             mix = c(C = 0.60, T = 0.20, G = 0.08, A = 0.02), dels = 100L)
bp <- nano_analyse(nano_read_package(byproduct), guide_spec())
bp_sum <- nano_summary_df(bp, "1", guide_spec())
stopifnot(approx(bp_sum$Target_Position_Edit_Rate, 20))
# 2026-09-21：目标位那一段改摆四碱基占比，副产物直接落在 G / A 两格里。
stopifnot(approx(bp_sum$Target_C_Rate, 60))
stopifnot(approx(bp_sum$Target_T_Rate, 20))
stopifnot(approx(bp_sum$Target_G_Rate, 8))
stopifnot(approx(bp_sum$Target_A_Rate, 2))
# 目标位那三列全部退出（2026-09-21：纯度也去掉，C 被改掉就算有效产物）
stopifnot(!any(c("Total_Non_Reference_Rate_at_Target_Position",
                 "Unintended_Substitution_Rate_at_Target_Position",
                 "Edit_Product_Purity_at_Target_Position") %in% names(bp_sum)))
# 三个旧数仍能从四格自己算：总非参比 40、非预期替换 10、纯度 20÷40 = 50
stopifnot(approx(100 - bp_sum$Target_C_Rate, 40))
stopifnot(approx(bp_sum$Target_G_Rate + bp_sum$Target_A_Rate, 10))
stopifnot(approx(bp_sum$Target_T_Rate / (100 - bp_sum$Target_C_Rate) * 100, 50))
stopifnot(approx(bp_sum$Target_Deletion_Rate, 10))
# **纳米孔这一侧分母是测序深度、含 indel**，所以四碱基加上缺失与插入必须正好拼满 100
# ——这条不变式是 Sanger 没有的（那边四项之和就是 100），写成断言免得以后有人把分母
# 改成「只算碱基」而不自知。同时它也保证「总非参比 = 100 − 参比那一格」仍然读得出来。
# ⚠️ 只有合成包上它严格成立：真包里厂商把插入与所在位的碱基分开计数，
# 拼出来会多 0 到 0.8 个百分点。见 docs/nanopore-byproducts.md。
stopifnot(approx(bp_sum$Target_A_Rate + bp_sum$Target_C_Rate +
                 bp_sum$Target_G_Rate + bp_sum$Target_T_Rate +
                 bp_sum$Target_Deletion_Rate + bp_sum$Target_Insertion_Rate, 100))
# Top 位那一组同样要有（这个包里 Top 就是目标位）
stopifnot(bp_sum$Top_Position == "C6",
          approx(bp_sum$Non_Target_Edit_Rate_at_Top_Position, 40),
          approx(bp_sum$Unintended_Substitution_Rate_at_Top_Position, 10),
          approx(bp_sum$Edit_Product_Purity_at_Top_Position, 50))
# 干干净净编到底的样本：四格只有预期产物 T；一点没编的样本：参比 C 占满 100
clean <- nano_summary_df(unname(results[c("27", "9")]), c("27", "9"), guide_spec())
stopifnot(approx(clean$Target_T_Rate[1], 100),
          # 另外两格都是 0：参比 C 之外只剩预期产物 T
          approx(clean$Target_G_Rate[1], 0),
          approx(clean$Target_A_Rate[1], 0),
          # 一点没编：参比 C 占满 100，即原来那个「总非参比 = 0」
          approx(clean$Target_C_Rate[2], 100))
# 读不出的样本（频率表是空的）目标位那几列一律 NA，不填 0
unreadable <- nano_summary_df(unname(results["55"]), "55", guide_spec())
stopifnot(all(is.na(c(unreadable$Target_A_Rate, unreadable$Target_C_Rate,
                      unreadable$Target_G_Rate, unreadable$Target_T_Rate,
                      unreadable$Non_Target_Edit_Rate_at_Top_Position))))

cat("test_nanopore: ok\n")
