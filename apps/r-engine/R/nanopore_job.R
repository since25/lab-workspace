# 纳米孔后台计算：独立 Rscript 进程版（lab-workspace 专用，2026-11-18）。
#
# 上游 EditR_wang 的 R/nanopore_indel.R 用 parallel::mcparallel（fork）把读段比对放到后台，
# 那只在 Linux / macOS 上有效；本仓生产机 windows-wg 是 Windows，fork 不可用。
# 本文件在 nanopore_indel.R **之后** source，覆盖同名的三个任务函数，接口与返回值和上游一致：
#   nano_indel_job_start(key, root, rows, meta) / nano_indel_job_status(key) / nano_indel_jobs_reap()
# nano_session_finish()（上游原样）照旧从 .nano_indel_jobs[[key]] 取 started / root / rows / result / meta。
#
# 做法：每个任务一个临时目录，写 input.rds，用 system2(wait = FALSE) 起
# `Rscript R/nanopore_worker.R <任务目录>`；子进程先写 pid，再按管并行（PSOCK 集群）算，
# 算完把结果原子地写成 result.rds（先写临时文件再改名）。API 进程每次 POST / GET 时看一眼：
# 有 result.rds 就收；没有且子进程已不在了，就记「后台计算进程意外退出」。
# 结果只放在 API 进程内存里——API 一重启任务就没了，页面会提示重算（与上游一致）。

NANO_ENGINE_DIR <- normalizePath(getwd(), winslash = "/", mustWork = TRUE)
NANO_WORKER_SCRIPT <- file.path(NANO_ENGINE_DIR, "R", "nanopore_worker.R")
NANO_WORKER_START_TIMEOUT <- 120  # 子进程这么多秒还没写出 pid，按启动失败处理

# 一个任务用几个核：环境变量 EDITR_INDEL_CORES 优先；否则留 1 核给网页与 API，最多 3 核。
# 上限 3 由内存定（2026-11-18 生产机 windows-wg 实测：8 GB 内存、空闲可提交内存约 3 GB；
# 5 核时有管报 cannot allocate、甚至子进程整个崩掉；3 核峰值约 1.8 GB、56 管 37 秒，结果与单核逐字节相同）。
NANO_INDEL_CORES <- local({
  env <- suppressWarnings(as.integer(Sys.getenv("EDITR_INDEL_CORES", "")))
  if (!is.na(env) && env >= 1L) env else {
    n <- suppressWarnings(parallel::detectCores(logical = TRUE))
    max(1L, min(3L, (if (is.na(n)) 2L else n) - 1L))
  }
})

nano_job_dir <- function(key) file.path(tempdir(), paste0("nano_job_", key))

nano_rscript_path <- function() {
  file.path(R.home("bin"), if (.Platform$OS.type == "windows") "Rscript.exe" else "Rscript")
}

# Windows 的 cmd 只认双引号；shQuote 默认的单引号会被原样传给 tasklist，过滤条件失效、永远查不到
#（2026-11-18 生产机实测：任务被误判为「意外退出」）。
nano_shell_quote <- function(x) shQuote(x, type = if (.Platform$OS.type == "windows") "cmd" else "sh")

nano_pid_alive <- function(pid) {
  if (is.na(pid)) return(FALSE)
  if (.Platform$OS.type == "windows") {
    out <- tryCatch(suppressWarnings(system2("tasklist", c("/FI", nano_shell_quote(paste("PID eq", pid)), "/NH", "/FO", "CSV"),
                                             stdout = TRUE, stderr = FALSE)),
                    error = function(e) character(0))
    return(any(grepl(sprintf("\"%d\"", pid), out, fixed = TRUE)))
  }
  isTRUE(tools::pskill(pid, signal = 0L))
}

# 结束子进程。Windows 上连同它起的 PSOCK 工作进程一起结束（/T）；
# 其他系统上 PSOCK 工作进程在主进程断开后自行退出。
nano_pid_kill <- function(pid) {
  if (is.na(pid)) return(invisible(FALSE))
  if (.Platform$OS.type == "windows") {
    suppressWarnings(system2("taskkill", c("/T", "/F", "/PID", pid), stdout = FALSE, stderr = FALSE))
  } else {
    tools::pskill(pid)
  }
  invisible(TRUE)
}

nano_job_pid <- function(j) {
  pf <- file.path(j$dir, "pid")
  if (!file.exists(pf)) return(NA_integer_)
  suppressWarnings(as.integer(readLines(pf, warn = FALSE)[1]))
}

# 收已经结束的任务、清过期结果。每次 POST / GET 都先调一次。
nano_indel_jobs_reap <- function(now = Sys.time()) {
  for (key in ls(.nano_indel_jobs)) {
    j <- .nano_indel_jobs[[key]]
    if (identical(j$status, "running")) {
      rf <- file.path(j$dir, "result.rds")
      if (file.exists(rf)) {
        v <- tryCatch(readRDS(rf), error = function(e) list(ok = FALSE, error = paste("结果读不出：", conditionMessage(e))))
        j$finished <- now
        if (isTRUE(v$ok)) {
          j$status <- "done"; j$samples <- v$value$samples; j$result <- v$value
        } else {
          j$status <- "error"; j$error <- paste("indel 计算失败：", v$error %||% "未知错误")
        }
      } else {
        pid <- nano_job_pid(j)
        waited <- as.numeric(difftime(now, j$started, units = "secs"))
        gone <- if (is.na(pid)) waited > NANO_WORKER_START_TIMEOUT else !nano_pid_alive(pid)
        # 进程刚退出、结果文件刚改好名的竞态：再看一眼结果文件
        if (gone && !file.exists(rf)) {
          j$finished <- now; j$status <- "error"
          j$error <- if (is.na(pid)) "后台计算进程没能启动（详见 r-engine 日志）" else "后台计算进程意外退出"
        }
      }
      if (!identical(j$status, "running")) {
        if (identical(j$status, "error")) {
          lf <- file.path(j$dir, "worker.log")
          tail_log <- tryCatch(utils::tail(readLines(lf, warn = FALSE), 20), error = function(e) character(0))
          message(sprintf("[r-engine] 纳米孔后台任务 %s 失败：%s\n%s", key, j$error, paste(tail_log, collapse = "\n")))
        }
        unlink(j$dir, recursive = TRUE, force = TRUE)
        unlink(nano_indel_progress_file(key))
      }
      .nano_indel_jobs[[key]] <- j
    } else if (!is.null(j$finished) &&
               as.numeric(difftime(now, j$finished, units = "secs")) > NANO_INDEL_KEEP_SECONDS) {
      rm(list = key, envir = .nano_indel_jobs)
    }
  }
  invisible(NULL)
}

nano_indel_job_start <- function(key, root, rows, meta = list()) {
  nano_indel_jobs_reap()
  old <- .nano_indel_jobs[[key]]
  if (!is.null(old) && identical(old$status, "running")) {
    nano_pid_kill(nano_job_pid(old))
    unlink(old$dir, recursive = TRUE, force = TRUE)
    rm(list = key, envir = .nano_indel_jobs)
  }
  if (nano_indel_jobs_running() >= NANO_INDEL_MAX_JOBS) {
    return(list(ok = FALSE, busy = TRUE,
                error = "服务器上已有其他批次在分析，前端正在排队等待…"))
  }
  dir <- nano_job_dir(key)
  unlink(dir, recursive = TRUE, force = TRUE)
  dir.create(dir, recursive = TRUE, showWarnings = FALSE)
  pf <- nano_indel_progress_file(key)
  unlink(pf)
  saveRDS(list(root = root, rows = rows, progress_file = pf, cores = NANO_INDEL_CORES,
               engine_dir = NANO_ENGINE_DIR), file.path(dir, "input.rds"))
  log <- file.path(dir, "worker.log")
  system2(nano_rscript_path(), c(nano_shell_quote(NANO_WORKER_SCRIPT), nano_shell_quote(dir)),
          wait = FALSE, stdout = log, stderr = log)
  .nano_indel_jobs[[key]] <- list(dir = dir, status = "running", started = Sys.time(),
                                  root = root, rows = rows, meta = meta)
  list(ok = TRUE, status = "running")
}
