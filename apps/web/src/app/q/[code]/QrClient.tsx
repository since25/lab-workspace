"use client";

import { useCallback, useEffect, useState } from "react";
import { api, errText } from "@/lib/client";
import type { OcrStatus } from "@/lib/ocr-health";
import BoxClient from "@/app/f/b/[id]/BoxClient";
import RackSlotPicker, { type SlotValue } from "@/app/(app)/freezer/RackSlotPicker";
import { PhotoBox, Reprint } from "../shared";
import { EMPTY_PRODUCT, KIND_LABEL, STATUS_LABEL, fmtSize, fmtTime, usePurchases, type ProductDraft } from "@/app/(app)/reagents/shared";

// 统一二维码页（docs/lab-qr-codes.md 3–5 节）：空白 → 绑定；盒子 → 盒子页；样品 / 细胞 / 试剂 → 详情与操作

type Cell = {
  id: number; cell_name: string; passage: string; source: string; density: string; viability: string | null;
  freezing_medium: string; tube_count: number | null; depositor: string; frozen_on: string | null;
  rack_no: number | null; layer_no: number | null; remarks: string; entry_status: "pending" | "complete";
};
type Sample = {
  id: number; name: string; project_no: string; sample_type: string; remarks: string; stored_on: string;
  status: string; owner_name: string; location: string; box_name: string;
};
type ReagentItem = {
  id: number; received_at: string; expires_on: string | null; opened_on: string | null; status: string; operator: string | null; place: string; aliquot_note?: string;
};
type View = {
  code: string; status: "blank" | "bound" | "void"; kind: "freezer_box" | "freezer_sample" | "cell_batch" | "reagent_item" | null;
  preset_name: string; can_print: boolean; can_void?: boolean; ocr_status?: OcrStatus;
  box_id?: number;
  limited?: boolean; sample?: Sample; mine?: boolean;
  cell?: Cell; takes?: { actor: string; count: number; created_at: string }[];
  item?: ReagentItem; product?: { id: number; name: string; kind: string; brand: string; catalog_no: string; spec: string; storage: string; remarks: string };
  components?: { id: number; code: string; name: string; storage: string; place?: string }[];
  attachments?: { id: number; filename: string; mime: string; size: number }[];
  component_id?: number | null;
};

export default function QrClient({ code }: { code: string }) {
  const [view, setView] = useState<View | null>(null);
  const [error, setError] = useState("");
  // 刚绑定为样品或试剂时，系统已记为待放入：页面直接提示去扫盒子码
  const [justBound, setJustBound] = useState(false);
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
      {view.status === "blank" && <Bind view={view} onBound={(skipCarry) => { setJustBound(!skipCarry); load(); }} />}
      {view.kind === "freezer_sample" && view.status === "bound" && <SampleView view={view} reload={load} carryHint={justBound} />}
      {view.kind === "reagent_item" && view.status === "bound" && <ReagentView view={view} reload={load} carryHint={justBound} />}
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
type Pick = "box" | "sample" | "cell-new" | "cell-old" | "reagent" | null;

function Bind({ view, onBound }: { view: View; onBound: (skipCarry?: boolean) => void }) {
  const [pick, setPick] = useState<Pick>(null);
  const [error, setError] = useState("");

  async function bind(body: Record<string, unknown>, skipCarry = false) {
    setError("");
    try {
      await api(`/api/v1/qr/${view.code}/bind`, { method: "POST", body: JSON.stringify(body) });
      onBound(skipCarry);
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
          <button onClick={() => setPick("reagent")}>🧴 登记为试剂（一瓶）</button>
        </div>
      )}
      {pick === "reagent" && <ReagentBind preset={view.preset_name} onSubmit={(body) => bind({ kind: "reagent_item", ...body })} onCancel={() => setPick(null)} />}
      {pick === "box" && (
        <BoxPicker onPick={(id) => bind({ kind: "freezer_box", target_id: id })} onCreate={(box) => bind({ kind: "freezer_box", box })} onCancel={() => setPick(null)} />
      )}
      {pick === "sample" && (
        <SamplePicker
          preset={view.preset_name}
          onPickExisting={(id) => bind({ kind: "freezer_sample", target_id: id })}
          onCreate={(sample) => bind({ kind: "freezer_sample", sample }, Boolean(sample.container_id))}
          onCancel={() => setPick(null)}
        />
      )}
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

function BoxPicker({ onPick, onCreate, onCancel }: {
  onPick: (id: number) => void; onCreate: (box: Record<string, unknown>) => Promise<void>; onCancel: () => void;
}) {
  const [list, setList] = useState<{ id: number; name: string; freezer_name: string; is_shared: boolean; owner_id: number }[] | null>(null);
  const [creating, setCreating] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    api<{ containers: { id: number; name: string; freezer_name: string; is_shared: boolean; owner_id: number; kind: string }[] }>("/api/v1/freezer/containers").then(
      (r) => setList(r.containers.filter((c) => c.kind === "box")),
      (e) => setError(errText(e))
    );
  }, []);
  if (creating) return <NewBox onSubmit={onCreate} onCancel={() => setCreating(false)} />;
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
        {list && !list.length && <li className="locked muted">还没有盒子</li>}
      </ul>
      <div className="box-bar"><button onClick={onCancel}>返回</button><button className="primary" onClick={() => setCreating(true)}>＋ 新建盒子</button></div>
    </>
  );
}

type Freezer = { id: number; name: string; temperature: string; location: string; shelf_count: number | null; racks_per_shelf: number | null };

const EMPTY_SLOT: SlotValue = { shelf_no: "", rack_no: "", tier_no: "", depth_no: "" };

// 扫码页里直接新建盒子（本人的），建好即绑定这张码；不跳到需要完整登录的冰箱页
function NewBox({ onSubmit, onCancel }: { onSubmit: (box: Record<string, unknown>) => Promise<void>; onCancel: () => void }) {
  const [freezers, setFreezers] = useState<Freezer[] | null>(null);
  const [freezerId, setFreezerId] = useState("");
  const [name, setName] = useState("");
  const [shelfNo, setShelfNo] = useState("");
  const [rackNo, setRackNo] = useState("");
  const [slot, setSlot] = useState<SlotValue>(EMPTY_SLOT);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  useEffect(() => {
    api<{ freezers: Freezer[] }>("/api/v1/freezer/freezers").then(
      (r) => {
        setFreezers(r.freezers);
        if (r.freezers.length === 1) setFreezerId(String(r.freezers[0].id));
      },
      (e) => setError(errText(e))
    );
  }, []);
  const f = freezers?.find((x) => String(x.id) === freezerId);
  const hasLayout = Boolean(f?.shelf_count && f?.racks_per_shelf);
  const ready = hasLayout
    ? Boolean(freezerId && name.trim() && slot.shelf_no && (!slot.rack_no || (slot.tier_no && slot.depth_no)))
    : Boolean(freezerId && name.trim() && shelfNo);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (!ready) return;
    setBusy(true);
    await onSubmit(
      hasLayout
        ? { freezer_id: freezerId, name: name.trim(), ...slot }
        : { freezer_id: freezerId, name: name.trim(), shelf_no: shelfNo, rack_no: rackNo }
    );
    setBusy(false);
  }
  return (
    <form className="box-entry" onSubmit={submit}>
      {error && <p className="error">{error}</p>}
      <label className="field">
        冰箱
        <select
          name="freezer_id"
          value={freezerId}
          onChange={(e) => {
            setFreezerId(e.target.value);
            setSlot(EMPTY_SLOT);
            setShelfNo("");
            setRackNo("");
          }}
          required
        >
          <option value="" disabled>选择冰箱</option>
          {freezers?.map((x) => <option key={x.id} value={x.id}>{x.name} · {x.temperature}℃{x.location ? ` · ${x.location}` : ""}</option>)}
        </select>
      </label>
      {hasLayout ? (
        <RackSlotPicker freezerId={freezerId} value={slot} onChange={setSlot} allowLoose shelfCount={f?.shelf_count} />
      ) : (
        <div className="form-grid" style={{ gridTemplateColumns: "1fr 1fr" }}>
          <label className="field">层<input name="shelf_no" type="number" min={1} max={f?.shelf_count ?? undefined} value={shelfNo} onChange={(e) => setShelfNo(e.target.value)} required /></label>
          <label className="field">架号<input name="rack_no" type="number" min={1} max={f?.racks_per_shelf ?? undefined} placeholder="可空" value={rackNo} onChange={(e) => setRackNo(e.target.value)} /></label>
        </div>
      )}
      <label className="field">盒子名称<input name="name" value={name} onChange={(e) => setName(e.target.value)} required /></label>
      <div className="box-bar">
        <button type="button" onClick={onCancel}>返回</button>
        <button className="primary" disabled={busy || !ready}>保存</button>
      </div>
    </form>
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

function SamplePicker({
  preset,
  onPickExisting,
  onCreate,
  onCancel,
}: {
  preset: string;
  onPickExisting: (id: number) => void;
  onCreate: (sample: Record<string, unknown>) => Promise<void>;
  onCancel: () => void;
}) {
  const [tab, setTab] = useState<"new" | "old">("new");
  const [boxes, setBoxes] = useState<{ id: number; name: string; freezer_name: string; is_shared: boolean }[]>([]);
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<{ containers: { id: number; name: string; freezer_name: string; is_shared: boolean }[] }>("/api/v1/freezer/containers").then(
      (r) => setBoxes(r.containers),
      () => {}
    );
  }, []);

  if (tab === "old") {
    return (
      <>
        <div className="seg" style={{ marginBottom: 10 }}>
          <button type="button" onClick={() => setTab("new")}>＋ 新建样品</button>
          <button type="button" className="active" onClick={() => setTab("old")}>关联已有样品</button>
        </div>
        <Search kind="freezer_sample" onPick={onPickExisting} onCancel={onCancel} />
      </>
    );
  }

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    await onCreate(Object.fromEntries(new FormData(e.currentTarget)));
    setBusy(false);
  }

  return (
    <>
      <div className="seg" style={{ marginBottom: 10 }}>
        <button type="button" className="active" onClick={() => setTab("new")}>＋ 新建样品</button>
        <button type="button" onClick={() => setTab("old")}>关联已有样品</button>
      </div>
      <form className="box-entry" onSubmit={submit}>
        <label className="field">样品名称<input name="name" defaultValue={preset} required /></label>
        <div className="form-grid" style={{ gridTemplateColumns: "1fr 1fr" }}>
          <label className="field">项目号<input name="project_no" /></label>
          <label className="field">类型<input name="sample_type" placeholder="如 DNA / RNA / 质粒" /></label>
        </div>
        <label className="field">备注（浓度/体积/说明）<input name="remarks" placeholder="如 120ng/µL, 30µL" /></label>
        <label className="field">
          放进盒子（不选则稍后扫盒子码放入）
          <select name="container_id" defaultValue="">
            <option value="">暂不放盒（保存后去扫盒子码）</option>
            {boxes.map((b) => (
              <option key={b.id} value={b.id}>{b.freezer_name} · {b.name}{b.is_shared ? "（公共）" : ""}</option>
            ))}
          </select>
        </label>
        <div className="box-bar">
          <button type="button" onClick={onCancel}>返回</button>
          <button className="primary" disabled={busy}>保存</button>
        </div>
      </form>
    </>
  );
}

// ---- 冰箱样品（一管）----
function SampleView({ view, reload, carryHint }: { view: View; reload: () => void; carryHint?: boolean }) {
  const s = view.sample!;
  const [confirm, setConfirm] = useState(false);
  const [carrying, setCarrying] = useState(!!carryHint);
  const [reprint, setReprint] = useState(false);
  const [editing, setEditing] = useState(false);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");

  if (view.limited) return <Head title="这管样品不是你的" sub={`属于 ${s.owner_name}`} />;

  async function saveEdit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    setBusy(true);
    setError("");
    try {
      await api(`/api/v1/freezer/samples/${s.id}`, {
        method: "PATCH",
        body: JSON.stringify(Object.fromEntries(new FormData(e.currentTarget))),
      });
      setEditing(false);
      setMsg("样品信息已更新");
      reload();
    } catch (err) {
      setError(errText(err));
    } finally {
      setBusy(false);
    }
  }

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
      {carrying && !editing && (
        <div className="place-banner">
          <span>去扫要放进的盒子（10 分钟内）</span>
          <PhotoBox ocrStatus={view.ocr_status} onPlaced={(t) => { setCarrying(false); setMsg(t); reload(); }} />
        </div>
      )}
      {editing ? (
        <form className="box-entry" onSubmit={saveEdit}>
          <label className="field">样品名称<input name="name" defaultValue={s.name} required /></label>
          <div className="form-grid" style={{ gridTemplateColumns: "1fr 1fr" }}>
            <label className="field">项目号<input name="project_no" defaultValue={s.project_no} /></label>
            <label className="field">类型<input name="sample_type" defaultValue={s.sample_type} /></label>
          </div>
          <label className="field">备注（浓度/体积/说明）<input name="remarks" defaultValue={s.remarks} placeholder="如 120ng/µL, 30µL" /></label>
          <div className="box-bar">
            <button type="button" onClick={() => setEditing(false)} disabled={busy}>取消</button>
            <button className="primary" disabled={busy}>{busy ? "保存中…" : "保存"}</button>
          </div>
        </form>
      ) : (
        <>
          <Kv rows={[["项目号", s.project_no], ["类型", s.sample_type], ["存入日期", s.stored_on], ["备注", s.remarks]]} />
          {reprint ? (
            <Reprint code={view.code} onClose={() => setReprint(false)} />
          ) : (
            <More code={view.code} canVoid={view.can_void} onVoided={reload}>
              {view.mine && <button className="link" onClick={() => setEditing(true)}>修改</button>}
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

// ---- 试剂（一瓶一码，docs/lab-qr-codes.md 4.3、5）----
type ProductHit = { id: number; name: string; brand: string; catalog_no: string; in_stock: number };
type ReagentPick = { product_id: number; name: string } | { product: ProductDraft; material_id?: number } | null;

// 登记为试剂：先选品种（已有品种 → 采购记录 → 新建），再填时间（不填按服务器当前时间）与有效期
function ReagentBind({ preset, onSubmit, onCancel }: { preset: string; onSubmit: (body: Record<string, unknown>) => void; onCancel: () => void }) {
  const [q, setQ] = useState(preset);
  const [products, setProducts] = useState<ProductHit[]>([]);
  const [pick, setPick] = useState<ReagentPick>(null);
  const [newKind, setNewKind] = useState("homemade");
  const [at, setAt] = useState("");
  const [expires, setExpires] = useState("");
  const [aliquotNote, setAliquotNote] = useState("");
  const purchases = usePurchases(q, !pick);
  useEffect(() => {
    if (pick) return;
    const t = setTimeout(() => {
      api<{ products: ProductHit[] }>(`/api/v1/reagents?q=${encodeURIComponent(q)}`).then((r) => setProducts(r.products.slice(0, 15)), () => setProducts([]));
    }, 250);
    return () => clearTimeout(t);
  }, [q, pick]);

  if (!pick) {
    return (
      <>
        <input className="box-search" type="search" placeholder="试剂名称 / 货号" value={q} onChange={(e) => setQ(e.target.value)} autoFocus />
        <ul className="box-list">
          {products.map((p) => (
            <li key={`p${p.id}`} onClick={() => setPick({ product_id: p.id, name: p.name })}>
              <div><div className="box-name">{p.name}</div><div className="muted box-sub">{[p.brand, p.catalog_no, p.in_stock ? `在库 ${p.in_stock}` : ""].filter(Boolean).join(" · ")}</div></div>
            </li>
          ))}
          {purchases.map((m) => (
            <li key={`m${m.id}`} onClick={() => setPick({ product: { ...EMPTY_PRODUCT, kind: "commercial", name: m.item_name, brand: m.brand, spec: m.spec_model }, material_id: m.id })}>
              <div>
                <div className="box-name">
                  {m.item_name}
                  {m.registered_count > 0 && <span className="flag" style={{ marginLeft: 6 }}>已登记 {m.registered_count} 盒</span>}
                </div>
                <div className="muted box-sub">采购 · {[m.brand, m.spec_model, m.requester, m.date].filter(Boolean).join(" · ")}</div>
              </div>
            </li>
          ))}
          {q.trim() && (
            <li onClick={() => setPick({ product: { ...EMPTY_PRODUCT, kind: newKind, name: q.trim() } })}>
              <div>
                <div className="box-name">＋ 新建「{q.trim()}」</div>
                <div className="muted box-sub" onClick={(e) => e.stopPropagation()}>
                  <select value={newKind} onChange={(e) => setNewKind(e.target.value)} aria-label="类型">
                    {Object.entries(KIND_LABEL).map(([k, v]) => <option key={k} value={k}>{v}</option>)}
                  </select>
                </div>
              </div>
            </li>
          )}
        </ul>
        <div className="box-bar"><button onClick={onCancel}>返回</button></div>
      </>
    );
  }
  const name = "product_id" in pick ? pick.name : pick.product.name;
  return (
    <form
      className="box-entry"
      onSubmit={(e) => {
        e.preventDefault();
        onSubmit({
          ...("product_id" in pick ? { product_id: pick.product_id } : { product: pick.product, material_id: pick.material_id }),
          received_at: at ? new Date(at).toISOString() : "", expires_on: expires, aliquot_note: aliquotNote,
        });
      }}
    >
      <Head title={name} sub={"product" in pick ? `新建品种 · ${KIND_LABEL[pick.product.kind]}` : undefined} />
      <label className="field">入库 / 配制时间<input type="datetime-local" value={at} onChange={(e) => setAt(e.target.value)} /></label>
      <label className="field">有效期<input type="date" value={expires} onChange={(e) => setExpires(e.target.value)} /></label>
      <label className="field">分装规格 / 备注<input value={aliquotNote} onChange={(e) => setAliquotNote(e.target.value)} placeholder="可空，如 50µL/管" /></label>
      <div className="box-bar">
        <button type="button" onClick={() => setPick(null)}>返回</button>
        <button className="primary">保存</button>
      </div>
    </form>
  );
}

function ReagentView({ view, reload, carryHint }: { view: View; reload: () => void; carryHint?: boolean }) {
  const i = view.item!;
  const p = view.product!;
  const [carrying, setCarrying] = useState(!!carryHint);
  const [reprint, setReprint] = useState(false);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");
  const comp = view.components?.find((c) => c.id === view.component_id);

  async function setStatus(status: string) {
    setError("");
    try {
      await api(`/api/v1/reagents/items/${i.id}`, { method: "PATCH", body: JSON.stringify({ status, via: "qr" }) });
      setMsg(status === "used_up" ? "已标记用完" : status === "in_use" ? "已标记在用" : "");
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
      <Head
        title={comp ? comp.code || comp.name : p.name}
        sub={comp ? `${p.name}${comp.code && comp.name ? ` · ${comp.name}` : ""}` : [p.brand, p.catalog_no && `货号 ${p.catalog_no}`, p.spec].filter(Boolean).join(" · ")}
        tag={<span className={i.status === "used_up" ? "muted" : "box-owner"}>{STATUS_LABEL[i.status]}</span>}
      />
      {msg && <p className="notice">{msg}</p>}
      {error && <p className="error">{error}</p>}
      {carrying && i.status !== "used_up" && (
        <div className="place-banner">
          <span>去扫要放进的盒子（10 分钟内）</span>
          <PhotoBox ocrStatus={view.ocr_status} onPlaced={(t) => { setCarrying(false); setMsg(t); reload(); }} />
        </div>
      )}
      <Kv
        rows={[
          [p.kind === "homemade" ? "配制" : "入库", `${fmtTime(i.received_at)}${i.operator ? ` · ${i.operator}` : ""}`],
          ["分装/备注", i.aliquot_note], ["有效期", i.expires_on], ["开封", i.opened_on], ["位置", i.place], ["存放", comp?.storage || p.storage], ["备注", p.remarks],
        ]}
      />
      {!!view.components?.length && (
        <>
          <h3>组分</h3>
          <ul className="kv">
            {view.components.map((c) => (
              <li key={c.id} style={c.id === view.component_id ? { background: "var(--primary-soft)" } : undefined}>
                <span>{c.code || c.name}</span><span>{[c.code ? c.name : "", c.storage, c.place].filter(Boolean).join(" · ")}</span>
              </li>
            ))}
          </ul>
        </>
      )}
      {!!view.attachments?.length && (
        <>
          <h3>附件</h3>
          <ul className="kv">
            {view.attachments.map((a) => (
              <li key={a.id}><a href={`/api/v1/reagents/attachments/${a.id}`} target="_blank" rel="noreferrer">📄 {a.filename}</a><span>{fmtSize(a.size)}</span></li>
            ))}
          </ul>
        </>
      )}
      {reprint ? (
        <Reprint code={view.code} onClose={() => setReprint(false)} />
      ) : (
        <More code={view.code} canVoid={view.can_void} onVoided={reload}>
          {view.can_print && <button className="link" onClick={() => setReprint(true)}>重打标签</button>}
          {i.status === "used_up" && <button className="link" onClick={() => setStatus("in_use")}>撤销用完</button>}
        </More>
      )}
      {!reprint && i.status !== "used_up" && (
        <div className="box-bar">
          {i.status === "unopened" && <button onClick={() => setStatus("in_use")}>开封</button>}
          <button className="danger" onClick={() => window.confirm("标记这瓶已用完？") && setStatus("used_up")}>用完</button>
          {!carrying && <button className="primary" onClick={carry}>放到盒子</button>}
        </div>
      )}
    </>
  );
}
