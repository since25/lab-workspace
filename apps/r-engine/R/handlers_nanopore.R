# R/handlers_nanopore.R
# 纳米孔那三条端点的 handler（2026-09-20，映射层波 3）。
#
# 与 `source(..., local = TRUE)` 的其它 handler 一样，直接用 api.R 顶部那些助手
# （upload_dir / safe_session_id / maybe_sweep_sessions / session_results / as_scalar_chr）。
#
# 会话目录里纳米孔的东西全放在 `<session>/nanopore/` 下，与 Sanger 的 .ab1 平铺
# 互不打扰：同一个会话不会两种都有（Hub 一次派发只有一种），但目录分开之后
# `list.files(pattern = "\\.ab1$")` 那些老代码一个都不用改。

NANO_SESSION_SUBDIR <- "nanopore"

nano_session_root <- function(session_dir) {
  nano_package_root(file.path(session_dir, NANO_SESSION_SUBDIR))
}

# 会话里有哪几个样本目录（有 Sequences/ 的才算）。
nano_session_slots <- function(session_dir) {
  root <- nano_session_root(session_dir)
  if (!dir.exists(root)) return(character(0))
  dirs <- list.dirs(root, recursive = FALSE, full.names = FALSE)
  dirs <- dirs[vapply(dirs, function(d) dir.exists(file.path(root, d, NANO_SEQ_DIR)), logical(1))]
  nano_sort_slots(dirs)
}

# POST /api/nanopore/upload —— 收一个 zip，**保留目录结构**解到会话目录下。
#
# 与 /api/upload/zip 的差别：那条会把包扁平化、只认 .ab1；纳米孔要的正是目录结构
# （目录名就是样本号，三类文件按子目录认）。Hub 只送解析要用的三类文件，几 MB。
# 回报收到内容的 sha256：Hub 送之前算过一遍，两边一对就是**双向**核对。
handle_nanopore_upload <- function(req, res) {
  session_id <- req$headers[["x-session-id"]] %||% req$HTTP_X_SESSION_ID %||% ""
  if (!nzchar(session_id)) {
    session_id <- paste0("session_", format(Sys.time(), "%Y%m%d%H%M%S"), "_", sample(1000:9999, 1))
  }
  session_id <- safe_session_id(session_id)
  if (!nzchar(session_id)) {
    res$status <- 400
    return(list(success = FALSE, error = "非法的 session_id"))
  }
  session_dir <- file.path(upload_dir, session_id)
  maybe_sweep_sessions()
  dest <- file.path(session_dir, NANO_SESSION_SUBDIR)
  dir.create(dest, recursive = TRUE, showWarnings = FALSE)

  zip_data <- req$bodyRaw
  if (is.null(zip_data) || length(zip_data) == 0) {
    res$status <- 400
    return(list(success = FALSE, error = "未收到 ZIP 文件数据"))
  }
  zip_path <- tempfile("nanopore_", tmpdir = session_dir, fileext = ".zip")
  on.exit(unlink(zip_path, force = TRUE), add = TRUE)
  writeBin(zip_data, zip_path)
  sha <- digest::digest(zip_data, algo = "sha256", serialize = FALSE)

  entries <- tryCatch(utils::unzip(zip_path, list = TRUE)$Name, error = function(e) NULL)
  if (is.null(entries)) {
    res$status <- 400
    return(list(success = FALSE, error = "ZIP 文件解压失败，可能文件已损坏"))
  }
  # 包内路径不许往上爬：解到会话目录之外就是越界。
  if (any(grepl("(^|/)\\.\\.(/|$)", entries) | startsWith(entries, "/"))) {
    res$status <- 400
    return(list(success = FALSE, error = "ZIP 里有越界路径，拒绝解压"))
  }
  # lab-workspace：用户直接传整个厂商交付包，只解分析要用的文件，QC / .bai 等不落盘。
  # 方法版本 4（2026-11-18 从 EditR_wang 同步）起编辑率与 indel 都来自读段比对：读段优先取 fastq/，
  # 没有才用 Bam/*.bam（厂商 BAM 会丢一部分大缺失读段）。
  wanted <- entries[grepl(sprintf("(^|/)(%s|%s|%s)/[^/]+$", NANO_SEQ_DIR, NANO_FREQ_DIR, NANO_SUS_DIR), entries) |
                      grepl(sprintf("(^|/)%s/[^/]+\\.bam$", NANO_BAM_DIR), entries) |
                      grepl(sprintf("(^|/)%s/[^/]+\\.(fastq|fq)(\\.gz)?$", NANO_FASTQ_DIR), entries, ignore.case = TRUE)]
  if (length(wanted) == 0) {
    res$status <- 400
    return(list(success = FALSE,
                error = sprintf("ZIP 里没有认得出的样本目录（每个样本要有 %s/*.fasta）", NANO_SEQ_DIR)))
  }
  ok <- tryCatch({ utils::unzip(zip_path, files = wanted, exdir = dest); TRUE }, error = function(e) FALSE)
  if (!ok) {
    res$status <- 400
    return(list(success = FALSE, error = "ZIP 文件解压失败，可能文件已损坏"))
  }
  slots <- nano_session_slots(session_dir)
  if (length(slots) == 0) {
    res$status <- 400
    return(list(success = FALSE,
                error = sprintf("ZIP 里没有认得出的样本目录（每个样本要有 %s/*.fasta）", NANO_SEQ_DIR)))
  }
  list(success = TRUE, session_id = session_id, samples = as.list(slots),
       n_samples = length(slots), sha256 = sha)
}

# GET /api/nanopore/session?session_id= —— 会话里的样本目录清单。
# 供 Hub 派发后前端接管会话时恢复表格（与 /api/session/files 对 .ab1 的作用相同）。
handle_nanopore_session <- function(session_id, res) {
  sid <- safe_session_id(session_id %||% "")
  if (!nzchar(sid)) {
    res$status <- 400
    return(list(success = FALSE, error = "缺少或非法的 session_id"))
  }
  session_dir <- file.path(upload_dir, sid)
  if (!dir.exists(session_dir)) {
    res$status <- 404
    return(list(success = FALSE, error = "会话不存在或已过期"))
  }
  slots <- nano_session_slots(session_dir)
  list(success = TRUE, session_id = sid, samples = as.list(slots), n_samples = length(slots))
}

# POST /api/nanopore/analyze —— body {session_id, rows, template_name}
# rows 就是派发参数那份（人核对后的）：每行 file = 样本目录号，detections[] 各带
# target / guide / target_position / bystander_position / target_base / edited_base（可带 amplicon 三格）。
#
# 2026-11-06 起（方法版本 4，Hub docs/editr-nanopore-unified-reads.md）：编辑率与 indel 来自**同一次**
# 读段比对，55 管量级要 2–3 分钟，plumber 单线程不能同步算——POST 只提交后台任务、立即回 202，
# 页面用 GET 轮询；算完一次给出全部结果（不再「主结果先出、indel 后补」）。
handle_nanopore_analyze <- function(req, res) {
  tryCatch({
    body <- fromJSON(req$postBody, simplifyVector = FALSE)
    session_id <- safe_session_id(as_scalar_chr(body$session_id) %||% "")
    if (!nzchar(session_id)) {
      res$status <- 400
      return(list(success = FALSE, error = "缺少或非法的 session_id"))
    }
    session_dir <- file.path(upload_dir, session_id)
    if (!dir.exists(session_dir)) {
      res$status <- 404
      return(list(success = FALSE, error = "未找到上传会话，请先把交付包传进会话。"))
    }
    rows <- body$rows %||% list()
    if (!is.list(rows) || length(rows) == 0 || !is.null(names(rows))) {
      res$status <- 400
      return(list(success = FALSE, error = "rows 必须是非空数组：每行一个样本目录，带它要测的检测"))
    }
    root <- nano_session_root(session_dir)
    if (!dir.exists(root)) {
      res$status <- 404
      return(list(success = FALSE, error = "这个会话里没有纳米孔交付包"))
    }
    template_name <- as_scalar_chr(body$template_name) %||% "nanopore"
    st <- nano_indel_job_start(session_id, root, rows, meta = list(template_name = template_name))
    if (!isTRUE(st$ok)) {
      res$status <- 503
      return(list(success = FALSE, busy = TRUE, error = st$error))
    }
    res$status <- 202
    list(success = TRUE, data = list(status = "running"))
  }, error = function(e) {
    res$status <- 500
    list(success = FALSE, error = paste("纳米孔分析失败：", e$message))
  })
}

# GET /api/nanopore/analyze?session_id= —— 取后台分析的进度或结果。
# data.status：running（带 done / total 管数）| done（带全部结果）| error（带 error）。
# 404 = 这个会话没有任务：没提交过，或 API 重启 / 结果过期（留 1 小时），页面应提示重算。
handle_nanopore_analyze_status <- function(session_id, res) {
  tryCatch({
    sid <- safe_session_id(session_id %||% "")
    if (!nzchar(sid)) {
      res$status <- 400
      return(list(success = FALSE, error = "缺少或非法的 session_id"))
    }
    st <- nano_indel_job_status(sid)
    if (is.null(st)) {
      res$status <- 404
      return(list(success = FALSE, error = "没有这个会话的分析任务（服务重启过或结果已过期），请重新分析"))
    }
    if (identical(st$status, "running")) {
      return(list(success = TRUE, data = list(status = "running", done = st$done, total = st$total,
                                              elapsed_seconds = st$elapsed_seconds)))
    }
    if (!identical(st$status, "done")) {
      return(list(success = TRUE, data = list(status = "error", error = st$error %||% "分析失败")))
    }
    fin <- nano_session_finish(sid, session_results)
    if (identical(as.character(fin), "empty")) {
      return(list(success = TRUE, data = list(status = "error", error = "所有样本都没读出来。",
                                              errors = attr(fin, "errors"))))
    }
    analysis <- session_results[[sid]]$analysis
    list(
      success = TRUE,
      data = list(
        status = "done",
        summary = analysis$summary_df,
        per_position = list(),
        heatmap = analysis$heatmap_df,
        raw = analysis$raw_df,
        n_files = analysis$n_files,
        n_success = analysis$n_success,
        processing_mode = analysis$processing_mode,
        elapsed_seconds = st$elapsed_seconds,
        errors = analysis$errors,
        # Table_Name → 样本目录号。空时 list() → []。
        name_map = lapply(names(analysis$name_map), function(tn) {
          list(original_name = analysis$name_map[[tn]], table_name = tn)
        }),
        # 逐读段 indel：页面色带与 CSV（与结果包 indel 工作表同一份长表）。
        indel = analysis$indel,
        indel_rows = analysis$indel_df,
        indel_params = NANO_INDEL_PARAMS
      )
    )
  }, error = function(e) {
    res$status <- 500
    list(success = FALSE, error = paste("纳米孔分析失败：", e$message))
  })
}
