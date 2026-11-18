# 纳米孔上传与分析（lab-workspace）：整包上传时只解出分析要用的文件（含 Bam/*.bam 与 fastq/），
# 分析提交后台任务（独立 Rscript 进程）、轮询取结果并进缓存。
# 数据全部由 fixtures/nanopore_synth.R 合成，不含真实样本。
# 用法：在 apps/r-engine 目录下 Rscript tests/test_nanopore_upload.R
Sys.setenv(EDITR_INDEL_CORES = "1")
suppressMessages({ library(jsonlite); source("R/data_processing.R"); source("R/nanopore.R")
                  source("R/nanopore_indel.R"); source("R/nanopore_job.R") })
source("tests/fixtures/nanopore_synth.R")

upload_dir <- tempfile("nano_sessions_")
dir.create(upload_dir, recursive = TRUE)
maybe_sweep_sessions <- function() invisible(FALSE)
safe_session_id <- function(x) {
  x <- as.character(x %||% "")
  if (length(x) == 1 && grepl("^[A-Za-z0-9._-]+$", x)) x else ""
}
as_scalar_chr <- function(x) { if (is.null(x)) NULL else as.character(x)[1] }
session_results <- new.env(parent = emptyenv())
source("R/handlers_nanopore.R")

# 模拟厂商整包：三类文件与读段 BAM（make_package 自带）之外，再放 .bai、9 号的 fastq 和根目录 QC 文件
root <- make_package()
writeBin(as.raw(1:96), file.path(root, "9", "Bam", "9.bam.bai"))
dir.create(file.path(root, "9", "fastq"))
reads9 <- rep(paste0("ACGTACGTACGT", AMPLICON, "TGCATGCATGCA"), 8)
writeLines(unlist(lapply(seq_along(reads9), function(i) c(sprintf("@r%d", i), reads9[i], "+", strrep("I", nchar(reads9[i]))))),
           file.path(root, "9", "fastq", "9.fastq"))
writeLines("qc", file.path(root, "QC_report.txt"))
zip_path <- tempfile(fileext = ".zip")
old <- setwd(dirname(root)); create_zip_archive(zip_path, basename(root), recurse = TRUE); setwd(old)

req <- list(headers = list("x-session-id" = "N1"), bodyRaw = readBin(zip_path, "raw", file.info(zip_path)$size))
res <- new.env(); res$status <- 200L
up <- handle_nanopore_upload(req, res)
stopifnot(isTRUE(up$success), up$n_samples == 5)
extracted <- list.files(file.path(upload_dir, "N1"), recursive = TRUE)
stopifnot(!any(grepl("\\.bai$|QC_report", extracted)))
stopifnot(any(grepl("9/fastq/9\\.fastq$", extracted)), any(grepl("/Bam/[^/]+\\.bam$", extracted)))
stopifnot(any(grepl("/Sequences/", extracted)), any(grepl("/Frequency_tables/", extracted)))

# 不含样本目录的 zip 拒绝
bad_dir <- tempfile("bad_"); dir.create(bad_dir); writeLines("x", file.path(bad_dir, "a.txt"))
bad_zip <- tempfile(fileext = ".zip")
old <- setwd(bad_dir); create_zip_archive(bad_zip, "a.txt"); setwd(old)
res <- new.env(); res$status <- 200L
bad <- handle_nanopore_upload(list(headers = list("x-session-id" = "N2"), bodyRaw = readBin(bad_zip, "raw", file.info(bad_zip)$size)), res)
stopifnot(res$status == 400, isFALSE(bad$success))

# 分析
rows <- list(list(file = "9", guide = GUIDE, target_position = 6, target_base = "C", edited_base = "T"),
             list(file = "27", guide = GUIDE, target_position = 6, target_base = "C", edited_base = "T"),
             list(file = "44", guide = GUIDE, target_position = 6, target_base = "C", edited_base = "T"))
res <- new.env(); res$status <- 200L
an <- handle_nanopore_analyze(list(postBody = toJSON(list(session_id = "N1", rows = rows), auto_unbox = TRUE)), res)
stopifnot(res$status == 202, isTRUE(an$success), an$data$status == "running")
for (i in 1:600) {
  res <- new.env(); res$status <- 200L
  st <- handle_nanopore_analyze_status("N1", res)
  if (!identical(st$data$status, "running")) break
  Sys.sleep(0.1)
}
stopifnot(res$status == 200, st$data$status == "done", st$data$n_success == 3)
sm <- st$data$summary
stopifnot(identical(sm$Indel_Read_Source, c("fastq", "BAM", "BAM")))          # fastq 优先
stopifnot(nrow(st$data$indel_rows) > 0)
stopifnot(identical(session_results[["N1"]]$kind, "nanopore"), nrow(session_results[["N1"]]$analysis$indel_df) > 0)
res <- new.env(); res$status <- 200L
stopifnot(is.null(handle_nanopore_analyze_status("N_none", res)$data), res$status == 404)  # 没提交过

unlink(upload_dir, recursive = TRUE, force = TRUE)
cat("test_nanopore_upload: ok\n")
