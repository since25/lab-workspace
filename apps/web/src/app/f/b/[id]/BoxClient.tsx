"use client";

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { api, errText } from "@/lib/client";
import { expandQuickRows, parseQuickLines, quickSummary } from "@/lib/freezer-quick";
import type { OcrStatus } from "@/lib/ocr-health";
import { STATUS_LABEL } from "@/app/(app)/reagents/shared";
import { PlaceBanner, Reprint } from "@/app/q/shared";
import { shrinkImage } from "@/lib/shrink-image";

interface BoxSample {
  id: number;
  name: string;
  project_no: string;
  sample_type: string;
  remarks: string;
  stored_on: string;
  owner_name: string;
  mine: boolean;
}
interface BoxReagent {
  id: number;
  product_id: number;
  component_id?: number | null;
  name: string;
  brand: string;
  catalog_no: string;
  spec: string;
  status: string;
  expires_on: string | null;
  opened_on: string | null;
  operator_name: string | null;
}
interface BoxData {
  container: { id: number; name: string; kind: string; is_shared: boolean; owner_name: string; location: string };
  access: "owner" | "shared" | "view" | "limited";
  can_store: boolean;
  can_print: boolean;
  ocr: boolean;
  ocr_status?: OcrStatus;
  samples: BoxSample[] | null;
  reagents?: BoxReagent[] | null;
  pending_place: { name: string } | null;
}
interface Target {
  id: number;
  name: string;
  freezer_name: string;
  is_shared: boolean;
  sample_count: number;
}

const SEARCH_FROM = 15; // 样品多于这个数时显示搜索框

// code：从统一二维码 /q/<短码> 打开时传入，用于手机重打本码标签
export default function BoxClient({ id, code }: { id: string; code?: string }) {
  const [data, setData] = useState<BoxData | null>(null);
  const [error, setError] = useState("");
  const [message, setMessage] = useState("");
  const [q, setQ] = useState("");
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [confirmRemove, setConfirmRemove] = useState(false);
  const [mode, setMode] = useState<"list" | "store" | "move">("list");
  const [busy, setBusy] = useState(false);
  const [reprintMode, setReprintMode] = useState<null | "box" | "samples">(null);

  function openReprint(kind: "box" | "samples") {
    setReprintMode(kind);
    window.scrollTo({ top: 0, behavior: "smooth" });
  }

  const load = useCallback(
    () =>
      api<BoxData>(`/api/v1/freezer/containers/${encodeURIComponent(id)}/scan`).then(
        (d) => {
          setData(d);
          setError("");
        },
        (e) => setError(errText(e))
      ),
    [id]
  );
  useEffect(() => {
    load();
  }, [load]);

  const operable = data?.access === "owner" || data?.access === "shared";
  const list = useMemo(() => {
    const s = data?.samples ?? [];
    const k = q.trim().toLowerCase();
    return k ? s.filter((x) => [x.name, x.project_no, x.sample_type, x.remarks].some((v) => v.toLowerCase().includes(k))) : s;
  }, [data, q]);

  function toggle(s: BoxSample) {
    if (!operable || !s.mine) return;
    setConfirmRemove(false);
    setSelected((prev) => {
      const next = new Set(prev);
      if (next.has(s.id)) next.delete(s.id);
      else next.add(s.id);
      return next;
    });
  }

  async function done(text: string) {
    setSelected(new Set());
    setConfirmRemove(false);
    setMode("list");
    setMessage(text);
    await load();
  }

  async function remove() {
    if (!confirmRemove) return setConfirmRemove(true);
    setBusy(true);
    try {
      const r = await api<{ done: number }>("/api/v1/freezer/samples/batch", {
        method: "POST",
        body: JSON.stringify({ ids: [...selected], action: "remove", via: "qr" }),
      });
      await done(`已取出 ${r.done} 管`);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  if (!data) {
    return <div className="box-page">{error ? <p className="error">{error}</p> : <p className="muted">加载中…</p>}</div>;
  }
  const { container: ct } = data;

  return (
    <div className="box-page">
      <header className="box-head">
        <h1>{ct.name}</h1>
        <div className="muted">{ct.location}</div>
        <div className="box-tags">
          {ct.is_shared ? <span className="flag">公共</span> : data.access !== "limited" && <span className="box-owner">{ct.owner_name}</span>}
          {data.samples && <span className="muted">{data.samples.length} 管</span>}
          {!!data.reagents?.length && <span className="muted">{data.reagents.length} 盒试剂</span>}
        </div>
      </header>
      {error && <p className="error">{error}</p>}
      {message && <p className="notice">{message}</p>}
      {data.pending_place && mode === "list" && (
        <PlaceBanner name={data.pending_place.name} containerId={ct.id} onDone={(text) => done(text)} onSkip={load} />
      )}
      {reprintMode === "box" && code && <Reprint code={code} onClose={() => setReprintMode(null)} />}
      {reprintMode === "samples" && selected.size > 0 && (
        <Reprint sampleIds={[...selected]} onClose={() => setReprintMode(null)} />
      )}

      {mode === "store" && (
        <QuickEntry boxId={ct.id} ocr={data.ocr} ocrStatus={data.ocr_status} onCancel={() => setMode("list")} onDone={(n) => done(`已存入 ${n} 管`)} />
      )}
      {mode === "move" && (
        <MovePicker
          fromId={ct.id}
          ids={[...selected]}
          onCancel={() => setMode("list")}
          onDone={(n, name) => done(`已转移 ${n} 管到「${name}」`)}
        />
      )}

      {mode === "list" && (
        <>
          {data.access === "limited" ? (
            <p className="notice">这是 {ct.owner_name} 的盒子</p>
          ) : (
            <>
              {(data.samples?.length ?? 0) > SEARCH_FROM && (
                <input className="box-search" type="search" placeholder="搜索样品" value={q} onChange={(e) => setQ(e.target.value)} />
              )}
              <ul className="box-list">
                {list.map((s) => {
                  const pickable = operable && s.mine;
                  return (
                    <li
                      key={s.id}
                      className={selected.has(s.id) ? "selected" : pickable ? "" : "locked"}
                      onClick={() => toggle(s)}
                    >
                      {pickable && <input type="checkbox" checked={selected.has(s.id)} readOnly tabIndex={-1} />}
                      <div>
                        <div className="box-name">{s.name}</div>
                        <div className="muted box-sub">
                          {[s.project_no, s.sample_type, s.stored_on, ct.is_shared || data.access === "view" ? s.owner_name : ""]
                            .filter(Boolean)
                            .join(" · ")}
                        </div>
                      </div>
                    </li>
                  );
                })}
                {!list.length && (
                  <li className="locked muted">{q ? "没有匹配的样品" : data.reagents?.length ? "盒内暂无普通样品" : "盒子是空的"}</li>
                )}
              </ul>
              {!!data.reagents?.length && (
                <>
                  <h3 style={{ margin: "16px 0 8px", fontSize: "0.95rem" }}>盒内试剂（{data.reagents.length}）</h3>
                  <ul className="box-list">
                    {data.reagents.map((r) => (
                      <li key={`rg-${r.id}-${r.component_id ?? 0}`} className="locked">
                        <div style={{ flex: 1 }}>
                          <div className="box-name">
                            <Link href={`/reagents/${r.product_id}`}>{r.name}</Link>{" "}
                            <span className="flag">{STATUS_LABEL[r.status] ?? r.status}</span>
                          </div>
                          <div className="muted box-sub">
                            {[r.brand, r.catalog_no, r.spec, r.expires_on ? `效期 ${r.expires_on}` : "", r.operator_name].filter(Boolean).join(" · ")}
                          </div>
                        </div>
                      </li>
                    ))}
                  </ul>
                </>
              )}
            </>
          )}

          {!reprintMode && (selected.size > 0 || data.can_store || data.can_print) && (
            <div className="box-bar">
              {selected.size > 0 ? (
                <>
                  <button className={confirmRemove ? "danger strong" : "danger"} disabled={busy} onClick={remove}>
                    {confirmRemove ? `确认取出 ${selected.size} 管` : `取出 ${selected.size} 管`}
                  </button>
                  <button disabled={busy} onClick={() => setMode("move")}>
                    转移 {selected.size} 管
                  </button>
                  {data.can_print && (
                    <button disabled={busy} onClick={() => openReprint("samples")}>
                      重打标签
                    </button>
                  )}
                </>
              ) : (
                <>
                  {data.can_store && (
                    <button className="primary" onClick={() => { setMessage(""); setMode("store"); }}>
                      存入到这个盒子
                    </button>
                  )}
                  {data.can_print &&
                    (code ? (
                      <button onClick={() => openReprint("box")}>重打标签</button>
                    ) : (
                      <a className="button" href={`/label-print?source=freezer_box&id=${ct.id}`}>
                        打印标签
                      </a>
                    ))}
                </>
              )}
            </div>
          )}
        </>
      )}
    </div>
  );
}

function QuickEntry({ boxId, ocr, ocrStatus, onCancel, onDone }: { boxId: number; ocr: boolean; ocrStatus?: OcrStatus; onCancel: () => void; onDone: (n: number) => void }) {
  const [text, setText] = useState("");
  const [usedOcr, setUsedOcr] = useState(false);
  const [busy, setBusy] = useState<"" | "ocr" | "save">("");
  const [error, setError] = useState("");
  const fileRef = useRef<HTMLInputElement>(null);
  const rows = useMemo(() => parseQuickLines(text), [text]);
  const sum = quickSummary(rows);
  const ocrDown = ocr && ocrStatus !== undefined && !ocrStatus.ok;

  async function recognize(file: File) {
    setBusy("ocr");
    setError("");
    try {
      const fd = new FormData();
      fd.append("image", await shrinkImage(file), "photo.jpg");
      const r = await api<{ lines: string[] }>("/api/v1/freezer/ocr", { method: "POST", body: fd });
      if (!r.lines.length) setError("没有识别出文字，请换个角度重拍");
      else {
        setText((t) => (t.trim() ? t.replace(/\s*$/, "\n") : "") + r.lines.join("\n"));
        setUsedOcr(true);
      }
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy("");
      if (fileRef.current) fileRef.current.value = "";
    }
  }

  async function save() {
    setBusy("save");
    setError("");
    try {
      const samples = expandQuickRows(rows);
      await api("/api/v1/freezer/samples", {
        method: "POST",
        body: JSON.stringify({ container_id: boxId, samples, via: "qr", input: usedOcr ? "ocr" : "text" }),
      });
      onDone(samples.length);
    } catch (e) {
      setError(errText(e));
      setBusy("");
    }
  }

  return (
    <section className="box-entry">
      <textarea
        autoFocus
        rows={6}
        value={text}
        onChange={(e) => setText(e.target.value)}
        placeholder={"样品信息，项目号，类型，备注 ×管数\n例：HEK293-sgA，P2025-01，细胞 ×3"}
      />
      {ocr && (
        <>
          <input
            ref={fileRef}
            type="file"
            accept="image/*"
            capture="environment"
            hidden
            onChange={(e) => e.target.files?.[0] && recognize(e.target.files[0])}
          />
          <button disabled={!!busy || ocrDown} onClick={() => fileRef.current?.click()}>
            {busy === "ocr" ? "识别中…" : "📷 拍照识别"}
          </button>
          {ocrDown && (
            <p className="notice warn">{ocrStatus?.reason || "拍照识别服务当前不可用，请手动录入"}</p>
          )}
        </>
      )}
      {rows.length > 0 && (
        <table className="box-preview">
          <tbody>
            {rows.map((r) => (
              <tr key={r.line} className={r.error ? "bad" : ""}>
                <td>{r.name || "—"}</td>
                <td className="muted">{r.error || [r.project_no, r.sample_type, r.remarks].filter(Boolean).join(" · ")}</td>
                <td className="num">×{r.count}</td>
              </tr>
            ))}
          </tbody>
        </table>
      )}
      {error && <p className="error">{error}</p>}
      <div className="box-bar">
        <button className="primary" disabled={!!busy || !!sum.error} onClick={save}>
          {busy === "save" ? "存入中…" : sum.error && rows.length ? sum.error : `存入 ${sum.total} 管`}
        </button>
        <button disabled={busy === "save"} onClick={onCancel}>
          取消
        </button>
      </div>
    </section>
  );
}

function MovePicker({ fromId, ids, onCancel, onDone }: { fromId: number; ids: number[]; onCancel: () => void; onDone: (n: number, name: string) => void }) {
  const [targets, setTargets] = useState<Target[] | null>(null);
  const [q, setQ] = useState("");
  const [pick, setPick] = useState<Target | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    api<{ containers: Target[] }>("/api/v1/freezer/containers").then(
      (d) => setTargets(d.containers.filter((c) => c.id !== fromId)),
      (e) => setError(errText(e))
    );
  }, [fromId]);

  const shown = (targets ?? []).filter((t) => !q.trim() || `${t.name} ${t.freezer_name}`.toLowerCase().includes(q.trim().toLowerCase()));

  async function move() {
    if (!pick) return;
    setBusy(true);
    try {
      const r = await api<{ done: number }>("/api/v1/freezer/samples/batch", {
        method: "POST",
        body: JSON.stringify({ ids, action: "move", container_id: pick.id, via: "qr" }),
      });
      onDone(r.done, pick.name);
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  }

  return (
    <section className="box-entry">
      <input type="search" placeholder="搜索目标盒子" value={q} onChange={(e) => setQ(e.target.value)} />
      <ul className="box-list">
        {shown.map((t) => (
          <li key={t.id} className={pick?.id === t.id ? "selected" : ""} onClick={() => setPick(t)}>
            <div>
              <div className="box-name">
                {t.name} {t.is_shared && <span className="flag">公共</span>}
              </div>
              <div className="muted box-sub">
                {t.freezer_name} · {t.sample_count} 管
              </div>
            </div>
          </li>
        ))}
        {targets && !shown.length && <li className="locked muted">没有可选的盒子</li>}
      </ul>
      {error && <p className="error">{error}</p>}
      <div className="box-bar">
        <button className="primary" disabled={!pick || busy} onClick={move}>
          {pick ? `转移到「${pick.name}」` : "选择目标盒子"}
        </button>
        <button disabled={busy} onClick={onCancel}>
          取消
        </button>
      </div>
    </section>
  );
}
