"use client";

import { useCallback, useEffect, useState } from "react";
import { api, errText } from "@/lib/client";
import BoxClient from "@/app/f/b/[id]/BoxClient";
import { PhotoBox, Reprint } from "../shared";

// 统一二维码页（docs/lab-qr-codes.md 3–4 节）：空白 → 绑定；盒子 → 盒子页；样品 / 细胞 → 详情与操作

type Cell = {
  id: number; cell_name: string; passage: string; source: string; density: string; viability: string | null;
  freezing_medium: string; tube_count: number | null; depositor: string; frozen_on: string | null;
  rack_no: number | null; layer_no: number | null; remarks: string; entry_status: "pending" | "complete";
};
type Sample = {
  id: number; name: string; project_no: string; sample_type: string; remarks: string; stored_on: string;
  status: string; owner_name: string; location: string; box_name: string;
};
type View = {
  code: string; status: "blank" | "bound" | "void"; kind: "freezer_box" | "freezer_sample" | "cell_batch" | null;
  preset_name: string; can_print: boolean; can_void?: boolean;
  box_id?: number;
  limited?: boolean; sample?: Sample; mine?: boolean;
  cell?: Cell; takes?: { actor: string; count: number; created_at: string }[];
};

export default function QrClient({ code }: { code: string }) {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(
    () => api<View>(`/api/v1/qr/${encodeURIComponent(code)}`).then((v) => { setView(v); setError(""); }, (e) => setError(errText(e))),
    [code]
  );
  useEffect(() => {
    load();
  }, [load]);

  if (!view) return <div className="box-page">{error ? <p className="error">{error}</p> : <p className="muted">加载中…</p>}</div>;
  if (view.status === "bound" && view.kind === "freezer_box") return <BoxClient id={String(view.box_id)} code={view.code} />;
  return (
    <div className="box-page">
      {view.status === "void" && <Head title="这张码已作废" sub={view.code} />}
      {view.status === "blank" && <Bind view={view} onBound={load} />}
      {view.kind === "freezer_sample" && view.status === "bound" && <SampleView view={view} reload={load} />}
      {view.kind === "cell_batch" && view.status === "bound" && <CellView view={view} reload={load} />}
    </div>
  );
}

function Head({ title, sub, tag }: { title: string; sub?: string; tag?: React.ReactNode }) {
  return (
    <header className="box-head">
      <h1>{title}</h1>
      {sub && <div className="muted">{sub}</div>}
      {tag && <div className="box-tags">{tag}</div>}
    </header>
  );
}

function Kv({ rows }: { rows: [string, React.ReactNode][] }) {
  const shown = rows.filter(([, v]) => v !== "" && v !== null && v !== undefined);
  return <ul className="kv">{shown.map(([k, v]) => <li key={k}><span>{k}</span><span>{v}</span></li>)}</ul>;
}

// 次要操作（修改、重打标签、作废）：放在信息下方一行小链接，底部操作条只留主操作
function More({ code, canVoid, onVoided, children }: { code: string; canVoid?: boolean; onVoided: () => void; children?: React.ReactNode }) {
  async function voidCode() {
    if (!window.confirm("作废这张码？作废后扫码只显示「已作废」。")) return;
    try {
      await api(`/api/v1/qr/${code}/void`, { method: "POST" });
      onVoided();
    } catch (e) {
      alert(errText(e));
    }
  }
  return (
    <p className="qr-more">
      {children}
      {canVoid && <button className="link muted" onClick={voidCode}>作废这张码</button>}
    </p>
  );
}

// ---- 空白码绑定 ----
type Pick = "box" | "sample" | "cell-new" | "cell-old" | null;

function Bind({ view, onBound }: { view: View; onBound: () => void }) {
  const [pick, setPick] = useState<Pick>(null);
  const [error, setError] = useState("");

  async function bind(body: Record<string, unknown>) {
    setError("");
    try {
      await api(`/api/v1/qr/${view.code}/bind`, { method: "POST", body: JSON.stringify(body) });
      onBound();
    } catch (e) {
      setError(errText(e));
    }
  }

  return (
    <>
      <Head title={view.preset_name || "这张码还没绑定"} sub={view.code} />
      {error && <p className="error">{error}</p>}
      {!pick && (
        <div className="qr-choices">
          <button onClick={() => setPick("box")}>📦 绑定为冰箱盒子</button>
          <button onClick={() => setPick("sample")}>🧪 绑定为冰箱样品</button>
          <button onClick={() => setPick("cell-new")}>❄️ 新建细胞冻存</button>
          <button onClick={() => setPick("cell-old")}>🔗 关联已有细胞冻存</button>
        </div>
      )}
      {pick === "box" && <BoxPicker onPick={(id) => bind({ kind: "freezer_box", target_id: id })} onCancel={() => setPick(null)} />}
      {pick === "sample" && <Search kind="freezer_sample" onPick={(id) => bind({ kind: "freezer_sample", target_id: id })} onCancel={() => setPick(null)} />}
      {pick === "cell-old" && <Search kind="cell_batch" onPick={(id) => bind({ kind: "cell_batch", target_id: id })} onCancel={() => setPick(null)} />}
      {pick === "cell-new" && (
        <CellForm
          initial={{ cell_name: view.preset_name, frozen_on: new Date().toLocaleDateString("sv-SE") }}
          requirePlace={false}
          submitText="保存"
          onSubmit={(cell) => bind({ kind: "cell_batch", cell })}
          onCancel={() => setPick(null)}
        />
      )}
    </>
  );
}

function BoxPicker({ onPick, onCancel }: { onPick: (id: number) => void; onCancel: () => void }) {
  const [list, setList] = useState<{ id: number; name: string; freezer_name: string; is_shared: boolean; owner_id: number }[] | null>(null);
  const [error, setError] = useState("");
  useEffect(() => {
    api<{ containers: { id: number; name: string; freezer_name: string; is_shared: boolean; owner_id: number; kind: string }[] }>("/api/v1/freezer/containers").then(
      (r) => setList(r.containers.filter((c) => c.kind === "box")),
      (e) => setError(errText(e))
    );
  }, []);
  return (
    <>
      {error && <p className="error">{error}</p>}
      <ul className="box-list">
        {list?.map((b) => (
          <li key={b.id} onClick={() => onPick(b.id)}>
            <div>
              <div className="box-name">{b.name}</div>
              <div className="muted box-sub">{b.freezer_name}{b.is_shared ? " · 公共" : ""}</div>
            </div>
          </li>
        ))}
        {list && !list.length && <li className="locked muted">还没有盒子，<a href="/freezer">去冰箱页新建</a></li>}
      </ul>
      <div className="box-bar"><button onClick={onCancel}>返回</button><a className="button" href="/freezer">新建盒子</a></div>
    </>
  );
}

function Search({ kind, onPick, onCancel }: { kind: "freezer_sample" | "cell_batch"; onPick: (id: number) => void; onCancel: () => void }) {
  const [q, setQ] = useState("");
  const [items, setItems] = useState<{ id: number; title: string; sub: string }[]>([]);
  useEffect(() => {
    const t = setTimeout(() => {
      api<{ items: { id: number; title: string; sub: string }[] }>(`/api/v1/qr/search?kind=${kind}&q=${encodeURIComponent(q)}`).then(
        (r) => setItems(r.items),
        () => setItems([])
      );
    }, 250);
    return () => clearTimeout(t);
  }, [kind, q]);
  return (
    <>
      <input className="box-search" type="search" placeholder={kind === "cell_batch" ? "细胞名 / 冻存人" : "样品名 / 项目号 / 盒子"} value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
      <ul className="box-list">
        {items.map((it) => (
          <li key={it.id} onClick={() => onPick(it.id)}>
            <div><div className="box-name">{it.title}</div><div className="muted box-sub">{it.sub}</div></div>
          </li>
        ))}
        {!items.length && <li className="locked muted">没有匹配的记录</li>}
      </ul>
      <div className="box-bar"><button onClick={onCancel}>返回</button></div>
    </>
  );
}

// ---- 冰箱样品（一管）----
function SampleView({ view, reload }: { view: View; reload: () => void }) {
  const s = view.sample!;
  const [confirm, setConfirm] = useState(false);
  const [carrying, setCarrying] = useState(false);
  const [reprint, setReprint] = useState(false);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");

  if (view.limited) return <Head title="这管样品不是你的" sub={`属于 ${s.owner_name}`} />;

  async function remove() {
    if (!confirm) return setConfirm(true);
    try {
      await api("/api/v1/freezer/samples/batch", { method: "POST", body: JSON.stringify({ ids: [s.id], action: "remove", via: "qr" }) });
      setConfirm(false);
      setMsg("已取出");
      reload();
    } catch (e) {
      setError(errText(e));
    }
  }
  async function carry() {
    try {
      await api(`/api/v1/qr/${view.code}/carry`, { method: "POST" });
      setCarrying(true);
    } catch (e) {
      setError(errText(e));
    }
  }

  return (
    <>
      <Head title={s.name} sub={s.status === "stored" ? s.location : "已取出"} tag={<span className="box-owner">{s.owner_name}</span>} />
      {msg && <p className="notice">{msg}</p>}
      {error && <p className="error">{error}</p>}
      {carrying && (
        <div className="place-banner">
          <span>去扫要放进的盒子（10 分钟内）</span>
          <PhotoBox onPlaced={(t) => { setCarrying(false); setMsg(t); reload(); }} />
        </div>
      )}
      <Kv rows={[["项目号", s.project_no], ["类型", s.sample_type], ["存入日期", s.stored_on], ["备注", s.remarks]]} />
      {reprint ? (
        <Reprint code={view.code} onClose={() => setReprint(false)} />
      ) : (
        <More code={view.code} canVoid={view.can_void} onVoided={reload}>
          {view.can_print && <button className="link" onClick={() => setReprint(true)}>重打标签</button>}
        </More>
      )}
      {!reprint && view.mine && (
        <div className="box-bar">
          {s.status === "stored" && (
            <button className={confirm ? "danger strong" : "danger"} onClick={remove}>{confirm ? "确认取出" : "取出"}</button>
          )}
          {!carrying && <button className="primary" onClick={carry}>{s.status === "stored" ? "换个盒子" : "放回盒子"}</button>}
        </div>
      )}
    </>
  );
}

// ---- 细胞冻存（一批）----
function CellView({ view, reload }: { view: View; reload: () => void }) {
  const c = view.cell!;
  const [editing, setEditing] = useState(false);
  const [n, setN] = useState(1);
  const [reprint, setReprint] = useState(false);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const pending = c.entry_status === "pending";

  async function save(cell: Record<string, unknown>) {
    setError("");
    try {
      await api(`/api/v1/qr/${view.code}/cell`, { method: "POST", body: JSON.stringify(cell) });
      setEditing(false);
      setMsg("已保存");
      reload();
    } catch (e) {
      setError(errText(e));
    }
  }
  async function take() {
    setError("");
    try {
      const r = await api<{ tube_count: number }>(`/api/v1/qr/${view.code}/take`, { method: "POST", body: JSON.stringify({ count: n }) });
      setMsg(`已取出 ${n} 支，剩 ${r.tube_count} 支`);
      setN(1);
      reload();
    } catch (e) {
      setError(errText(e));
    }
  }

  const left = c.tube_count;
  return (
    <>
      <Head
        title={c.cell_name}
        sub={[c.passage && `P${c.passage.replace(/^P/i, "")}`, c.frozen_on].filter(Boolean).join(" · ")}
        tag={pending ? <span className="badge-pending">待补录</span> : left === 0 ? <span className="muted">已用完</span> : left !== null ? <span className="box-owner">剩 {left} 支</span> : undefined}
      />
      {msg && <p className="notice">{msg}</p>}
      {error && <p className="error">{error}</p>}
      {pending || editing ? (
        <CellForm
          initial={c}
          requirePlace
          submitText={pending ? "补录完成" : "保存"}
          onSubmit={save}
          onCancel={pending ? undefined : () => setEditing(false)}
        />
      ) : (
        <>
          <Kv
            rows={[
              ["密度", c.density], ["活率", c.viability !== null ? `${Number(c.viability)}%` : ""], ["冻存液", c.freezing_medium],
              ["来源", c.source], ["冻存人", c.depositor], ["位置", c.rack_no ? `${c.rack_no}号架 / ${c.layer_no}层` : ""], ["备注", c.remarks],
            ]}
          />
          {!!view.takes?.length && (
            <>
              <h3>取用记录</h3>
              <ul className="kv">
                {view.takes.map((t, i) => (
                  <li key={i}><span>{new Date(t.created_at).toLocaleDateString("zh-CN")} · {t.actor}</span><span>{t.count} 支</span></li>
                ))}
              </ul>
            </>
          )}
          {reprint ? (
            <Reprint code={view.code} onClose={() => setReprint(false)} />
          ) : (
            <More code={view.code} canVoid={view.can_void} onVoided={reload}>
              <button className="link" onClick={() => setEditing(true)}>修改</button>
              {view.can_print && <button className="link" onClick={() => setReprint(true)}>重打标签</button>}
            </More>
          )}
          {!reprint && !!left && (
            <div className="box-bar">
              <select value={n} onChange={(e) => setN(Number(e.target.value))} aria-label="支数" style={{ flex: "0 0 88px" }}>
                {Array.from({ length: Math.min(left, 20) }, (_, i) => <option key={i + 1} value={i + 1}>{i + 1} 支</option>)}
              </select>
              <button className="primary" onClick={take}>取出</button>
            </div>
          )}
        </>
      )}
    </>
  );
}

type CellInit = Partial<Record<keyof Cell, unknown>>;

function CellForm({ initial, requirePlace, submitText, onSubmit, onCancel }: {
  initial: CellInit; requirePlace: boolean; submitText: string; onSubmit: (cell: Record<string, unknown>) => void; onCancel?: () => void;
}) {
  const [busy, setBusy] = useState(false);
  const v = (k: keyof Cell) => (initial[k] === null || initial[k] === undefined ? "" : String(initial[k]));
  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    await onSubmit(Object.fromEntries(new FormData(e.currentTarget)));
    setBusy(false);
  }
  return (
    <form className="box-entry" onSubmit={submit}>
      <label className="field">细胞名称<input name="cell_name" defaultValue={v("cell_name")} required /></label>
      <label className="field">代次<input name="passage" defaultValue={v("passage")} /></label>
      <label className="field">冻存日期<input name="frozen_on" type="date" defaultValue={v("frozen_on")} /></label>
      <label className="field">密度<input name="density" defaultValue={v("density")} placeholder="×10⁶/mL" /></label>
      <label className="field">活率<input name="viability" inputMode="decimal" defaultValue={v("viability") && String(Number(v("viability")))} placeholder="%" /></label>
      <label className="field">支数<input name="tube_count" type="number" min={0} defaultValue={v("tube_count")} required={requirePlace} /></label>
      <label className="field">冻存液<input name="freezing_medium" defaultValue={v("freezing_medium")} /></label>
      <label className="field">来源<input name="source" defaultValue={v("source")} /></label>
      <div className="form-grid" style={{ gridTemplateColumns: "1fr 1fr" }}>
        <label className="field">架号<input name="rack_no" type="number" min={1} defaultValue={v("rack_no")} required={requirePlace} /></label>
        <label className="field">层<input name="layer_no" type="number" min={1} max={10} defaultValue={v("layer_no")} required={requirePlace} /></label>
      </div>
      <label className="field">冻存人<input name="depositor" defaultValue={v("depositor")} placeholder="默认本人" /></label>
      <label className="field">备注<input name="remarks" defaultValue={v("remarks")} /></label>
      <div className="box-bar">
        {onCancel && <button type="button" onClick={onCancel}>取消</button>}
        <button className="primary" disabled={busy}>{submitText}</button>
      </div>
    </form>
  );
}
