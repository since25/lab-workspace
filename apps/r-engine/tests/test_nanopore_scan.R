# 纳米孔「扫描」模式（2026-11-22，OT 脱靶位点全窗口扫描，Hub docs/editr-spacer-scan.md 5.4）。
#
# 扫描检测没有目标位、没有产物：窗口里**每一个**等于参考碱基（target_base）的位置都测总编辑率，
# summary 报最高的一个（Max_Total_Edit_Rate）与它在窗口里的位置标签（Top_Total_Edit_Position，形如 C10）。
# 守的是几件「看着正常、其实错了」的事：
#   ① 不带 window_mode 的检测一字不变（含：缺目标位仍报错，不被扫描模式吞掉）；
#   ② window_mode 只认 "scan"——别的值不许静默退回目标位模式；
#   ③ 总编辑率分母是深度、含缺失；反向交付的样本取的是同一个物理位点（碱基要翻、行号要镜像）；
#   ④ 没有读段的检测深度是 0、两列是 NA（不是 0）；目标位那一串列是 NA。⚠️「列保留」只在数据框 / Excel 层面成立：
#      推送载荷里 NA 整键省略，全扫描批次每行都没有 Target_Position_Edit_Rate，Hub 会认不出表——
#      所以由 build_curate_payload 在 JSON 层给每行补空串（见本文件末尾的往返用例与 test_golden_payloads.R）；
#   ⑤ 同一管里 on-target 与扫描检测并排：不合并成一组，表名是「送出名#目标」（Hub 靠它认哪些是扫描行）。
# 数据全是合成的（占位序列），不含任何真实位点。
source("R/nanopore.R")
suppressPackageStartupMessages(library(jsonlite))
suppressMessages(source("R/nanopore_indel.R"))
source("tests/fixtures/nanopore_synth.R")

approx <- function(a, b, tol = 0.01) !is.na(a) && abs(a - b) <= tol
expect_error_like <- function(expr, pattern) {
  msg <- tryCatch({ force(expr); "" }, error = function(e) conditionMessage(e))
  stopifnot(nzchar(msg), grepl(pattern, msg, fixed = TRUE))
}
by_slot <- function(xs) setNames(xs, vapply(xs, function(x) x$slot, character(1)))

# ── ① 位点声明：扫描 spec 与目标位 spec 的分流 ───────────────────────────────
scan_spec <- nano_guide_spec(GUIDE, NULL, "C", NULL, NULL, window_mode = "scan")
stopifnot(isTRUE(scan_spec$scan), is.na(scan_spec$target_site), identical(scan_spec$edit_from, "C"),
          identical(scan_spec$edit_to, ""), is.null(scan_spec$bystander_site),
          identical(scan_spec$design_sequence, GUIDE))
# 目标位 spec 没有 scan 这一项，与此前逐字相同
plain <- nano_guide_spec(GUIDE, TARGET_SITE, "C", "T", NULL)
stopifnot(is.null(plain$scan), identical(plain, guide_spec()))
# 窗口长度 19–21 都行（凸起位点的窗口不一定 20）
stopifnot(isTRUE(nano_guide_spec(substr(GUIDE, 1, 19), NULL, "C", NULL, NULL, window_mode = "scan")$scan))

# window_mode 只认 "scan"：空串、拼错、别的模式都报错，不退回目标位模式
expect_error_like(nano_guide_spec(GUIDE, TARGET_SITE, "C", "T", NULL, window_mode = "scans"), "只认")
expect_error_like(nano_guide_spec(GUIDE, TARGET_SITE, "C", "T", NULL, window_mode = ""), "只认")
expect_error_like(nano_guide_spec(GUIDE, TARGET_SITE, "C", "T", NULL, window_mode = "target"), "只认")
# 扫描必填：guide / 参考碱基；窗口里没有这个碱基也要报（否则整行静默空着）
expect_error_like(nano_guide_spec("", NULL, "C", NULL, NULL, window_mode = "scan"), "没有 guide")
expect_error_like(nano_guide_spec("GG-TT", NULL, "C", NULL, NULL, window_mode = "scan"), "ACGT 以外")
expect_error_like(nano_guide_spec(GUIDE, NULL, "", NULL, NULL, window_mode = "scan"), "参考碱基")
expect_error_like(nano_guide_spec(GUIDE, NULL, "N", NULL, NULL, window_mode = "scan"), "参考碱基")
expect_error_like(nano_guide_spec("GGGGTTTTAAAAGGGGTTTT", NULL, "C", NULL, NULL, window_mode = "scan"), "没有「C」位点")
# 不带 window_mode：缺目标位仍是原来那句报错（扫描模式不能把它吞掉）
expect_error_like(nano_guide_spec(GUIDE, NULL, "C", "T", NULL), "目标位第")

# 一条派发检测 → spec 的统一入口：扫描检测要带齐扩增子，缺哪个都当场报错
scan_det <- function(...) modifyList(list(
  target = "GUIDE_A-OT_01", condition = "1", guide_name = "GUIDE_A-OT_01", guide = GUIDE, target_base = "C",
  window_mode = "scan", amplicon = AMPLICON, amplicon_guide_offset = nchar(LEFT),
  amplicon_source = "台账 GUIDE_A/OT_01 第1轮 chr1:101(+)"), list(...))
stopifnot(isTRUE(nano_detection_spec(scan_det())$scan))
# 给了目标位 / 产物也不用（契约里本来就不送；真给了不许改变口径）
stopifnot(identical(nano_detection_spec(scan_det(target_position = 3L, edited_base = "T")), nano_detection_spec(scan_det())))
expect_error_like(nano_detection_spec(scan_det(amplicon = NULL)), "缺扩增子")
expect_error_like(nano_detection_spec(scan_det(amplicon_guide_offset = NULL)), "缺扩增子")
expect_error_like(nano_detection_spec(scan_det(amplicon_guide_offset = 3L)), "对不上")
expect_error_like(nano_detection_spec(scan_det(amplicon_guide_offset = 500L)), "对不上")
expect_error_like(nano_detection_spec(scan_det(window_mode = "scans")), "只认")
expect_error_like(nano_detection_spec(scan_det(target_base = NULL)), "参考碱基")
# 目标位检测走原路：键集与此前一样、不看 amplicon
tdet <- list(target = "GENE_A", guide = GUIDE, target_position = 6, target_base = "C", edited_base = "T")
stopifnot(identical(nano_detection_spec(tdet), guide_spec()))
expect_error_like(nano_detection_spec(list(target = "X", guide = GUIDE, target_base = "C", edited_base = "T")), "目标位第")

# ── ② 分组 key 与表名：扫描与目标位不合并；一行检测数 > 1 时表名带「#目标」 ────────
old_key <- paste(GUIDE, 6, "", "C", "T", sep = "|")
stopifnot(identical(nano_detection_key(tdet), old_key))                    # 不带 window_mode：与此前逐字相同
stopifnot(!identical(nano_detection_key(scan_det()), nano_detection_key(modifyList(tdet, list(target_position = NULL)))))
gr <- nano_detection_groups(list(
  list(file = "9", detections = list(tdet, scan_det())),                   # 两条检测 → 9#GENE_A、9#GUIDE_A-OT_01
  list(file = "27", detections = list(scan_det()))                         # 一条检测 → 27
), c("9", "27"))
stopifnot(length(gr$groups) == 2, length(gr$errors) == 0)
all_names <- unlist(lapply(gr$groups, function(g) g$table_names))
stopifnot(setequal(all_names, c("9#GENE_A", "9#GUIDE_A-OT_01", "27")))
# 两个样本同一条扫描检测（序列、碱基相同）→ 归一组，窗口只定一次
same <- nano_detection_groups(list(list(file = "9", detections = list(scan_det())),
                                   list(file = "27", detections = list(scan_det()))), c("9", "27"))
stopifnot(length(same$groups) == 1, setequal(same$groups[[1]]$slots, c("9", "27")))
# 同一条窗口序列、扩增子不同（同一个位点用不同引物对测）→ 不合并，各用各的扩增子
other_amp <- scan_det(amplicon = paste0("GG", AMPLICON), amplicon_guide_offset = nchar(LEFT) + 2L)
split <- nano_detection_groups(list(list(file = "9", detections = list(scan_det())),
                                    list(file = "27", detections = list(other_amp))), c("9", "27"))
stopifnot(length(split$groups) == 2)

# lab-workspace：③（派发参数校验）与文末「推送载荷」两段依赖 Hub 专用代码，已删去，只留算法部分。

# ── ④ 取数与整形（频率表那条路）：反向交付也读到同一个物理位点 ────────────────
root <- make_package(with_reads = FALSE)
samples <- nano_read_package(root)
results <- by_slot(nano_analyse(unname(samples), scan_spec))
# 9：零编辑；27：满编辑（C→T）；44 / 45 反向交付：60% / 100%；55 频率表空文件
stopifnot(nano_readable(results[["9"]]), nano_readable(results[["27"]]), !nano_readable(results[["55"]]))
stopifnot(is.null(results[["27"]]$target), length(results[["27"]]$window) == nchar(GUIDE))
rate_at <- function(slot, site) {
  w <- Filter(function(x) x$site == site, results[[slot]]$window)[[1]]
  w$edited_fraction
}
# 总编辑率 = 1 − 参考碱基占比；反向交付要翻碱基（G 的互补是 C）、镜像行号，否则读到一个无关位置
stopifnot(approx(rate_at("9", 6), 0), approx(rate_at("27", 6), 1), approx(rate_at("44", 6), 0.60), approx(rate_at("45", 6), 1))
# 窗口里没被编辑的位，总编辑率都是 0（不是 100%：扫描不看 edit_to）
stopifnot(all(vapply(results[["27"]]$window[-TARGET_SITE], function(w) approx(w$edited_fraction, 0), logical(1))))

names_ <- vapply(results, function(x) x$slot, character(1))
sm <- nano_summary_df(unname(results), unname(names_), scan_spec)
row <- function(slot) sm[sm$Table_Name == slot, ]
stopifnot(identical(row("27")$Top_Total_Edit_Position, "C6"), approx(row("27")$Max_Total_Edit_Rate, 100))
stopifnot(approx(row("44")$Max_Total_Edit_Rate, 60, 0.5), identical(row("44")$Top_Total_Edit_Position, "C6"))
stopifnot(approx(row("9")$Max_Total_Edit_Rate, 0), identical(row("9")$Top_Total_Edit_Position, "C6"))   # 并列取靠前的一位
stopifnot(all(sm$Editable_Sites[sm$Skipped_Reason == ""] == 5L))                                            # GUIDE 里 5 个 C
# 没读出的管（空频率表）：两列 NA，深度 NA（不知道有没有读段）
stopifnot(is.na(row("55")$Max_Total_Edit_Rate), is.na(row("55")$Top_Total_Edit_Position), is.na(row("55")$Depth),
          nzchar(row("55")$Skipped_Reason))
# 目标位那一串列都是 NA。列在数据框里还在；⚠️ 序列化成推送载荷后 NA 整键省略，认表标记列由 build_curate_payload 补空串（见文末）
na_cols <- c("Edited_Base", "Target_Position", "Target_Position_Edit_Rate", "Target_A_Rate", "Target_C_Rate",
             "Target_G_Rate", "Target_T_Rate", "Bystander_Position", "Bystander_Position_Edit_Rate", "Max_Edit_Rate",
             "Top_Position", "Top_Position_Edit_Rate", "Non_Target_Edit_Rate_at_Top_Position",
             "Unintended_Substitution_Rate_at_Top_Position", "Edit_Product_Purity_at_Top_Position",
             "Target_Deletion_Rate", "Target_Insertion_Rate")
stopifnot(all(na_cols %in% names(sm)), all(vapply(na_cols, function(cn) all(is.na(sm[[cn]])), logical(1))))
stopifnot(identical(unique(sm$Target_Base), "C"), identical(unique(sm$Analysis_Guide), GUIDE))
# 深度取「最高总编辑位点那一位」的深度（频率表合成数据每位深度都是 1000）
stopifnot(row("27")$Depth == 1000L)
# 热图：只出可编辑位，Edit_Rate 是总编辑率，标签用窗口内序号
hm <- nano_heatmap_df(unname(results), unname(names_), scan_spec)
stopifnot(setequal(unique(hm$Position), c(6L, 7L, 8L, 14L, 19L)), identical(unique(hm$Position_Label[hm$Position == 6]), "C6"))
stopifnot(approx(hm$Edit_Rate[hm$Table_Name == "27" & hm$Position == 6], 100))
# raw 逐位点表照常出整个窗口
rw <- nano_raw_df(unname(results), unname(names_))
stopifnot(sum(rw$Table_Name == "27") == nchar(GUIDE))

# 深度全 0（频率表有行、读段为 0）：不是读不出，是没有读段 → 深度 0、两列 NA、写明原因
zero <- file.path(tempfile("scan_zero_"), "order_PROJ-001"); dir.create(zero, recursive = TRUE)
write_sample(zero, "1", AMPLICON, edited_index = TARGET_INDEX0, edited_fraction = 0, depth = 1000L)
write_sample(zero, "2", AMPLICON, edited_index = TARGET_INDEX0, edited_fraction = 0, depth = 0L)
zr <- nano_analyse(unname(nano_read_package(zero)), scan_spec)
zsm <- nano_summary_df(zr, c("1", "2"), scan_spec)
stopifnot(zsm$Depth[2] == 0L, is.na(zsm$Max_Total_Edit_Rate[2]), is.na(zsm$Top_Total_Edit_Position[2]),
          grepl("深度 0", zsm$Skipped_Reason[2], fixed = TRUE), !nzchar(zsm$Skipped_Reason[1]))

# 目标位模式也多这两列（所有纳米孔结果都发），且其余列的取值与此前一样
tm <- nano_summary_df(unname(nano_analyse(unname(samples), guide_spec())), unname(names_), guide_spec())
stopifnot(all(c("Max_Total_Edit_Rate", "Top_Total_Edit_Position") %in% names(tm)))
tm27 <- tm[tm$Table_Name == "27", ]
stopifnot(approx(tm27$Max_Total_Edit_Rate, 100), identical(tm27$Top_Total_Edit_Position, "C6"),
          approx(tm27$Target_Position_Edit_Rate, 100), identical(tm27$Target_Position, "C6"))
stopifnot(approx(tm[tm$Table_Name == "44", ]$Max_Total_Edit_Rate, 60, 0.5))

# ── ⑤ 端到端（读段比对那条路，方法版本 4 起的正路）──────────────────────────────
# 一管混两个扩增子：on-target（AMPLICON）与一个 OT 位点（SCAN_AMPLICON，窗口只有 19 nt），数据见 fixtures/nanopore_synth.R。
stopifnot(identical(which(strsplit(SCAN_WINDOW, "")[[1]] == "C"), c(4L, 9L, 10L, 16L, 18L)))
LEFT2 <- SCAN_LEFT; WIN2 <- SCAN_WINDOW; AMP2 <- SCAN_AMPLICON; OFF2 <- SCAN_OFFSET
make_reads <- scan_make_reads; bases_of <- scan_bases; write_reads <- scan_write_reads

N <- 200L
# OT 位点 AMP2 上的读段：C4 被改 6%（T）、C10 被改 30%（T 20% + G 10%）、C16 有 5% 的缺失、C18 没动
ot_reads <- make_reads(AMP2, N, edits = list(
  list(index0 = OFF2 + 3L, bases = bases_of(N, T = 12L)),
  list(index0 = OFF2 + 9L, bases = c(rep("T", 40L), rep("G", 20L), rep(NA, N - 60L)))),
  deleted = list(list(index0 = OFF2 + 15L, n = 10L)))
# on-target 位点 AMPLICON 上的读段：目标位 C6 编辑 50%（C→T）
on_reads <- make_reads(AMPLICON, N, edits = list(list(index0 = TARGET_INDEX0, bases = bases_of(N, T = 100L))))

root <- file.path(tempfile("scan_"), "order_PROJ-001"); dir.create(root, recursive = TRUE)
write_sample(root, "1", AMPLICON)                       # 1：on-target + OT 同管（两个扩增子的读段混在一个 BAM 里）
write_reads(root, "1", c(on_reads, ot_reads))
write_sample(root, "2", AMP2)                           # 2：只测 OT 位点
write_reads(root, "2", ot_reads, nchar(AMP2))
write_sample(root, "3", AMP2)                           # 3：测 OT 位点，但这一管没有读段文件
write_sample(root, "4", AMPLICON)                       # 4：测 OT 位点，读段全是别的扩增子的（一条也比不上）
write_reads(root, "4", on_reads)

on_det <- list(target = "GENE_A", condition = "1", guide_name = "GENE_A", guide = GUIDE, target_position = 6L,
               target_base = "C", edited_base = "T")
ot_det <- scan_det(guide = WIN2, amplicon = AMP2, amplicon_guide_offset = OFF2, target = "OT_01", guide_name = "OT_01")
rows <- list(
  list(file = "1", detections = list(on_det, ot_det)),
  list(file = "2", detections = list(ot_det)),
  list(file = "3", detections = list(ot_det)),
  list(file = "4", detections = list(ot_det))
)
out <- nano_analyze_rows(root, rows, cores = 1L)
sm <- out$summary_df
stopifnot(identical(sort(sm$Table_Name), sort(c("1#GENE_A", "1#OT_01", "2", "3", "4"))))
r <- function(tn) sm[sm$Table_Name == tn, ]

# on-target 并排：目标位模式一字不变（C6 编辑 50%），新两列取窗口里最高的总编辑率（也是 C6）
a <- r("1#GENE_A")
stopifnot(identical(a$Target_Position, "C6"), approx(a$Target_Position_Edit_Rate, 50, 0.5),
          approx(a$Max_Total_Edit_Rate, 50, 0.5), identical(a$Top_Total_Edit_Position, "C6"), !nzchar(a$Skipped_Reason))
# OT 位点：C10 总编辑率 30%（T 20 + G 10）最高；C16 的 5% 缺失也算进总编辑率但低于它；位置标签是窗口内序号
for (tn in c("1#OT_01", "2")) {
  o <- r(tn)
  stopifnot(approx(o$Max_Total_Edit_Rate, 30, 0.5), identical(o$Top_Total_Edit_Position, "C10"),
            o$Depth >= N - 5L, !nzchar(o$Skipped_Reason), o$Editable_Sites == 5L,
            is.na(o$Target_Position), is.na(o$Target_Position_Edit_Rate), is.na(o$Edited_Base),
            is.na(o$Target_A_Rate), is.na(o$Max_Edit_Rate), identical(o$Target_Base, "C"), identical(o$Analysis_Guide, WIN2))
}
# 逐位点 raw 表：逐位手算 100 − 参考占比，最大值与 summary 一致；缺失算进总编辑率（C16 ≈ 5%）
raw <- out$raw_df
raw_ot <- raw[raw$Table_Name == "2", ]
by_pos <- setNames(raw_ot$Edit_Rate, raw_ot$Guide_Position)
stopifnot(approx(by_pos[["10"]], 30, 0.5), approx(by_pos[["4"]], 6, 0.5), approx(by_pos[["16"]], 5, 1), approx(by_pos[["18"]], 0, 0.5))
manual <- vapply(c(4L, 9L, 10L, 16L, 18L), function(p) {
  w <- raw_ot[raw_ot$Guide_Position == p, ]
  100 - w$C / w$Depth * 100
}, numeric(1))
stopifnot(approx(max(manual), r("2")$Max_Total_Edit_Rate, 0.01))
# 没有读段：深度 0（不是 NA）、两列 NA、写明原因；两种「没有读段」都一样
for (tn in c("3", "4")) {
  z <- r(tn)
  stopifnot(identical(z$Depth, 0L), is.na(z$Max_Total_Edit_Rate), is.na(z$Top_Total_Edit_Position), nzchar(z$Skipped_Reason))
}
stopifnot(grepl("没有读段文件", r("3")$Skipped_Reason, fixed = TRUE), grepl("没有读段", r("4")$Skipped_Reason, fixed = TRUE))
# 没有读段的管进「读不出」errors，不静默
unreadable <- vapply(out$errors, function(e) identical(e$error_code, "unreadable"), logical(1))
stopifnot(setequal(vapply(out$errors[unreadable], function(e) e$file, character(1)), c("3", "4")))
stopifnot(out$n_success == 3L, setequal(names(out$name_map), c("1#GENE_A", "1#OT_01", "2", "3", "4")))

# 扫描检测的 spec 出错（缺扩增子）：这一条报「位点声明不合法」，同一次派发里别的检测照算
bad_det <- scan_det(guide = WIN2, amplicon = NULL, target = "OT_BAD", guide_name = "OT_BAD")
mixed <- nano_analyze_rows(root, list(list(file = "2", detections = list(ot_det, bad_det))), cores = 1L)
stopifnot(identical(mixed$summary_df$Table_Name, "2#OT_01"),
          any(vapply(mixed$errors, function(e) identical(e$file, "2#OT_BAD") && e$error_code == "bad_guide", logical(1))))

# 同一批里把 on-target 单独跑一遍，与上面「并排」跑出来的 on-target 行逐列相同（扫描检测不影响它）
alone <- nano_analyze_rows(root, list(list(file = "1", detections = list(on_det))), cores = 1L)$summary_df
side <- r("1#GENE_A")
shared <- setdiff(intersect(names(alone), names(side)), "Table_Name")
a1 <- alone[1, shared]; s1 <- side[1, shared]; rownames(a1) <- rownames(s1) <- NULL
stopifnot(length(shared) > 20, isTRUE(all.equal(a1, s1)))


# ── 同一管里 on-target 有读段、OT 位点没有读段（设计稿说的常见情形：一管混 4–5 个位点，常有位点没读段）──────
root5 <- file.path(tempfile("scan5_"), "order_PROJ-001"); dir.create(root5, recursive = TRUE)
write_sample(root5, "5", AMPLICON)
write_reads(root5, "5", on_reads)                     # 只有 on-target 扩增子的读段，OT 位点一条也没有
out5 <- nano_analyze_rows(root5, list(list(file = "5", detections = list(on_det, ot_det))), cores = 1L)
s5 <- out5$summary_df
stopifnot(identical(sort(s5$Table_Name), c("5#GENE_A", "5#OT_01")))
a5 <- s5[s5$Table_Name == "5#GENE_A", ]; o5 <- s5[s5$Table_Name == "5#OT_01", ]
stopifnot(approx(a5$Target_Position_Edit_Rate, 50, 0.5), !nzchar(a5$Skipped_Reason))           # on-target 照常出数
stopifnot(identical(o5$Depth, 0L), is.na(o5$Max_Total_Edit_Rate), is.na(o5$Top_Total_Edit_Position),
          grepl("没有读段", o5$Skipped_Reason, fixed = TRUE))                                   # OT 位点：深度 0、两列 NA、写明原因
stopifnot(out5$n_success == 1L, any(vapply(out5$errors, function(e) identical(e$file, "5#OT_01") && e$error_code == "unreadable", logical(1))))

# ── `$` 部分匹配（复审 Minor 10）：扫描检测没有 target_position，缺 target 时 d$target 会唯一匹配到 target_base ──
no_target <- scan_det(target = NULL)                                       # 有 target_base，没有 target
stopifnot(is.null(no_target[["target"]]), identical(no_target$target, "C"))  # 先证明陷阱真的在：`$` 取到 "C"
gr2 <- nano_detection_groups(list(list(file = "9", detections = list(no_target, scan_det(target = "OT_02", amplicon_guide_offset = nchar(LEFT) + 2L,
                                                                                         amplicon = paste0("GG", AMPLICON))))), c("9"))
all2 <- unlist(lapply(gr2$groups, function(g) g$table_names))
stopifnot(!("9#C" %in% all2), setequal(all2, c("9#", "9#OT_02")))          # 缺目标名就是空的，不是「管号#C」
# 缺 amplicon 但有 amplicon_guide_offset：d$amplicon 会匹配到偏移量，必须报「缺扩增子」而不是别的
expect_error_like(nano_detection_spec(scan_det(amplicon = NULL, amplicon_source = NULL)), "缺扩增子")
stopifnot(!grepl("对不上", tryCatch(nano_detection_spec(scan_det(amplicon = NULL, amplicon_source = NULL)), error = function(e) conditionMessage(e)), fixed = TRUE))

cat("nanopore scan OK\n")
