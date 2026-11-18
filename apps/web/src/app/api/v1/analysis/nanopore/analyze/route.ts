import { audit } from "@/lib/audit";
import { requireUser } from "@/lib/auth";
import { HttpError, handle, ok, readJson, str } from "@/lib/http";
import { activeTask, enqueue, view } from "@/lib/queue";
import { ownJob, rCall, setJobStatus } from "@/lib/rengine";
import { analysisStats } from "@/lib/stats";

// 纳米孔分析：rows = [{ file: 样本目录号, guide, target_position, target_base, edited_base }]
// 与 Sanger 共用全站队列
const POLL_MS = 2000;
const SUBMIT_TRIES = 300; // 忙时最多等约 10 分钟
const MAX_WAIT_MS = 60 * 60 * 1000;
const sleep = (ms: number) => new Promise((r) => setTimeout(r, ms));
export const POST = handle(async (req: Request) => {
  const user = await requireUser();
  const body = await readJson(req);
  const job = str(body.job);
  await ownJob(user, job, "nanopore");
  if (activeTask(job)) throw new HttpError(409, "这个任务已在排队或分析中");
  const rows = Array.isArray(body.rows) ? body.rows : [];
  if (!rows.length) throw new HttpError(400, "请至少选择一个样本");
  const payload = JSON.stringify({ session_id: job, rows, template_name: str(body.template_name) || "nanopore" });
  await setJobStatus(job, "queued");
  enqueue({
    id: job,
    kind: "nanopore",
    userId: user.id,
    units: rows.length,
    run: async () => {
      await setJobStatus(job, "running");
      const fail = async (error: string, errors?: unknown) => {
        await setJobStatus(job, "failed", error);
        return { ok: false, error, errors };
      };
      // 方法版本 4（读段比对，2026-11-18 从 EditR_wang 同步）：R 端 POST 只提交后台任务（202），
      // 计算在独立进程里跑，这里轮询 GET 取结果。R 端同时只跑一批，忙（503）就等一会儿再提交。
      let submitted = false;
      for (let i = 0; i < SUBMIT_TRIES && !submitted; i++) {
        const { status, data } = await rCall("/api/nanopore/analyze", { method: "POST", body: payload, headers: { "Content-Type": "application/json" } });
        if (status === 503 && data.busy) { await sleep(POLL_MS); continue; }
        if (status >= 400 || data.success === false) return fail(String(data.error ?? "分析失败"), data.errors);
        submitted = true;
      }
      if (!submitted) return fail("分析服务一直在忙，请稍后重试");
      let result: Record<string, unknown> | null = null;
      for (const deadline = Date.now() + MAX_WAIT_MS; Date.now() < deadline; ) {
        await sleep(POLL_MS);
        const { status, data } = await rCall(`/api/nanopore/analyze?session_id=${encodeURIComponent(job)}`, { method: "GET" });
        if (status >= 400 || data.success === false) return fail(String(data.error ?? "分析失败"));
        const d = data.data as Record<string, unknown>;
        const st = String([d?.status].flat()[0] ?? "");
        if (st === "running") continue;
        if (st !== "done") return fail(String([d?.error].flat()[0] ?? "分析失败"), d?.errors);
        result = d;
        break;
      }
      if (!result) return fail("分析超时，请重新分析");
      await setJobStatus(job, "analyzed");
      await audit(user.id, "analysis.run", "analysis_job", job, { kind: "nanopore", n_files: result.n_files, n_success: result.n_success }, req);
      // 页面据此弹出「恭喜完成」提示：本次成功样品数 + 我累计的纳米孔样品数
      const celebrate = { n: Number([result.n_success].flat()[0]) || 0, mine: (await analysisStats(user.id)).nanopore };
      return { ok: true, result: { ...result, celebrate } };
    },
  });
  return ok({ job, ...view(job) }, 202);
});
