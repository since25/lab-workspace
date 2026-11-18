# 纳米孔后台计算的子进程入口（lab-workspace 专用，2026-11-18）。由 R/nanopore_job.R 用
# `Rscript R/nanopore_worker.R <任务目录>` 启动，不被 api.R source。
# 读 <任务目录>/input.rds，跑 nano_indel_rows()，结果写 <任务目录>/result.rds：
#   list(ok = TRUE, value = nano_indel_rows 的返回) 或 list(ok = FALSE, error = 文字)。
# 多核时建 PSOCK 集群（Windows 可用），每个工作进程各自 source 算法文件。
options(encoding = "UTF-8")
job_dir <- commandArgs(trailingOnly = TRUE)[1]
writeLines(as.character(Sys.getpid()), file.path(job_dir, "pid"))

write_result <- function(x) {
  tmp <- file.path(job_dir, "result.rds.tmp")
  saveRDS(x, tmp)
  file.rename(tmp, file.path(job_dir, "result.rds"))
}

inp <- readRDS(file.path(job_dir, "input.rds"))
setwd(inp$engine_dir)

cl <- NULL
res <- tryCatch({
  suppressMessages({ source("R/nanopore.R"); source("R/nanopore_indel.R") })
  cores <- max(1L, as.integer(inp$cores %||% 1L))
  if (cores > 1L) {
    cl <- parallel::makePSOCKcluster(cores)
    parallel::clusterCall(cl, function(d) {
      options(encoding = "UTF-8"); setwd(d)
      suppressMessages({ source("R/nanopore.R"); source("R/nanopore_indel.R") })
      NULL
    }, inp$engine_dir)
    assign(".nano_cluster", cl, envir = globalenv())
  }
  value <- nano_indel_rows(inp$root, inp$rows, cores = cores, progress = function(done, total) {
    writeLines(sprintf("%d %d", done, total), inp$progress_file)
  })
  list(ok = TRUE, value = value)
}, error = function(e) list(ok = FALSE, error = conditionMessage(e)),
finally = if (!is.null(cl)) try(parallel::stopCluster(cl), silent = TRUE))

write_result(res)
