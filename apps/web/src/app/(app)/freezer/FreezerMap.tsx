"use client";

import Link from "next/link";
import { useEffect, useMemo, useState } from "react";
import { api, errText } from "@/lib/client";
import { KIND_LABELS, rackCellLabel } from "@/lib/freezer";
import { SimulatedLabels } from "@/app/q/shared";
import { STATUS_LABEL } from "../reagents/shared";
import { usePrinters, type QuickPrintTarget } from "../QuickPrintDialog";
import { type Container, type ContainerForm, EMPTY_CONTAINER, type Freezer, type Rack, type Sample } from "./types";

type LayoutFreezer = Freezer & { shelf_count: number; racks_per_shelf: number };

/**
 * -80℃ 带架子冰箱主从分栏视图：
 * 左栏展示冰箱各层架子卡片与散放盒子/框；
 * 右栏吸顶展示所选架子的层×盒位矩阵、选中盒子的内联快速录入（支持存入并立即打印二维码）以及盒内样品/试剂清单。
 */
export default function FreezerMap({
  freezer, racks, containers, userId, isAdmin, readOnly, canPrint,
  onStore, onEditContainer, onShowSamples, onRack, onQuickPrint, onChanged,
}: {
  freezer: LayoutFreezer;
  racks: Rack[];
  containers: Container[];
  userId: number;
  isAdmin: boolean;
  readOnly: boolean;
  canPrint: boolean;
  onStore: (t: { containerId: string } | { preset: ContainerForm }) => void;
  onEditContainer: (c: Container) => void;
  onShowSamples: (c: Container) => void;
  onRack: (r: Rack | { shelf_no: number; position: number }) => void;
  onQuickPrint: (target: QuickPrintTarget) => void;
  onChanged: (msg?: string) => void;
}) {
  const [rackId, setRackId] = useState<number | null>(null);
  const [containerId, setContainerId] = useState<number | null>(null);
  const [moving, setMoving] = useState<Container | null>(null);
  const [error, setError] = useState("");

  const rack = racks.find((r) => r.id === rackId) ?? null;
  const selected = containers.find((c) => c.id === containerId) ?? null;
  const rackAt = (shelf: number, pos: number) => racks.find((r) => r.shelf_no === shelf && r.position === pos);
  const inRack = (c: Container, r: Rack) => c.shelf_no === r.shelf_no && c.rack_no === r.position;

  const loose = useMemo(
    () => containers.filter((c) => c.rack_no === null || !racks.some((r) => inRack(c, r))),
    [containers, racks]
  );
  const canUse = (r: Rack) => !readOnly && r.owner_id === userId;
  const canSee = (r: Rack) => readOnly || r.owner_id === userId;

  function pickRack(r: Rack) {
    setRackId(r.id === rackId ? null : r.id);
    setContainerId(null);
    setMoving(null);
    setError("");
  }

  async function moveTo(r: Rack, tier: number, depth: number) {
    if (!moving) return;
    setError("");
    try {
      await api(`/api/v1/freezer/containers/${moving.id}`, {
        method: "PATCH",
        body: JSON.stringify({
          freezer_id: freezer.id, kind: moving.kind, name: moving.name, shelf_no: r.shelf_no, rack_no: r.position,
          tier_no: tier, depth_no: depth, slot_no: "", remarks: moving.remarks, is_shared: moving.is_shared,
        }),
      });
      setMoving(null);
      setContainerId(moving.id);
      onChanged(`已把「${moving.name}」放到 ${r.position}号架 ${rackCellLabel(tier, depth)}。`);
    } catch (e) {
      setError(errText(e));
    }
  }

  function clickEmpty(r: Rack, tier: number, depth: number) {
    if (!canUse(r)) return;
    if (moving) return void moveTo(r, tier, depth);
    onStore({
      preset: {
        ...EMPTY_CONTAINER, freezer_id: String(freezer.id), kind: "box", shelf_no: String(r.shelf_no),
        rack_no: String(r.position), tier_no: String(tier), depth_no: String(depth),
      },
    });
  }

  const shelves = Array.from({ length: freezer.shelf_count }, (_, i) => i + 1);
  const positions = Array.from({ length: freezer.racks_per_shelf }, (_, i) => i + 1);

  return (
    <div className="freezer-layout">
      <div className="panel" style={{ marginBottom: 0 }}>
        {shelves.map((shelf) => {
          const shelfRacks = racks.filter((r) => r.shelf_no === shelf);
          const shelfLoose = loose.filter((c) => c.shelf_no === shelf);
          const showSlots = shelfRacks.length > 0 || isAdmin;
          return (
            <div key={shelf} className="fshelf">
              <div className="fshelf-label">第 {shelf} 层</div>
              <div>
                {showSlots && (
                  <div className="fshelf-racks" style={{ gridTemplateColumns: `repeat(${freezer.racks_per_shelf}, minmax(112px, 1fr))` }}>
                    {positions.map((pos) => {
                      const r = rackAt(shelf, pos);
                      if (!r) {
                        return isAdmin && !readOnly ? (
                          <button key={pos} className="rack-card empty" onClick={() => onRack({ shelf_no: shelf, position: pos })}>
                            {pos}号架位 · 空<br /><span className="muted">＋ 放架子</span>
                          </button>
                        ) : (
                          <div key={pos} className="rack-card empty">{pos}号架位 · 空</div>
                        );
                      }
                      const cap = r.tiers * r.depth;
                      const mine = r.owner_id === userId;
                      return (
                        <div
                          key={pos}
                          role="button"
                          tabIndex={0}
                          className={`rack-card${mine ? " mine" : ""}${r.id === rackId ? " selected" : ""}`}
                          onClick={() => pickRack(r)}
                          onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && (e.preventDefault(), pickRack(r))}
                        >
                          <div className="rack-head">
                            <strong>{pos}号架</strong>
                            <span className="muted">{r.used}/{cap}</span>
                          </div>
                          <div className="rack-owner">{r.owner_name ? `${r.owner_name}${mine ? "（我）" : ""}` : <span className="muted">未分配</span>}</div>
                          <div className="usage"><span style={{ width: `${Math.min(100, (r.used / cap) * 100)}%` }} /></div>
                          {isAdmin && !readOnly && (
                            <button className="link" style={{ marginTop: 4, fontSize: 12 }} onClick={(e) => { e.stopPropagation(); onRack(r); }}>分配/设置</button>
                          )}
                        </div>
                      );
                    })}
                  </div>
                )}
                {shelfLoose.length > 0 && (
                  <div className="loose">
                    {shelfRacks.length > 0 && <span className="muted" style={{ fontSize: 12 }}>散放：</span>}
                    {shelfLoose.map((c) => (
                      <button
                        key={c.id}
                        className={`chip${c.id === containerId ? " selected" : ""}`}
                        onClick={() => { setContainerId(c.id === containerId ? null : c.id); setRackId(null); setMoving(null); }}
                      >
                        {c.is_shared && <span className="tag">公共</span>}
                        {KIND_LABELS[c.kind]}「{c.name}」 · {c.sample_count} 管{c.reagent_count ? ` · ${c.reagent_count} 试剂` : ""}
                      </button>
                    ))}
                  </div>
                )}
                {!showSlots && !shelfLoose.length && <div className="muted" style={{ padding: "8px 0", fontSize: 13 }}>该层暂无架子或盒子</div>}
              </div>
            </div>
          );
        })}
      </div>

      <div className="freezer-inspector">
        {error && <div className="error">{error}</div>}
        {!rack && !selected && (
          <div className="panel" style={{ marginBottom: 0 }}>
            <h2 style={{ marginTop: 0 }}>架位与盒内操作</h2>
            <p className="muted" style={{ marginBottom: 8 }}>
              点击左侧<strong>自己的架子</strong>或<strong>散放盒子/框</strong>，即可在此查看格位、快速录入样品并即刻打印二维码。
            </p>
            <div className="kv" style={{ marginBottom: 0 }}>
              <li><span>冰箱</span><span>{freezer.name}（{freezer.temperature}℃）</span></li>
              <li><span>已放架子</span><span>{racks.length} 个（我的 {racks.filter((r) => r.owner_id === userId).length} 个）</span></li>
              <li><span>容器总数</span><span>{containers.length} 个</span></li>
            </div>
          </div>
        )}

        {rack && (
          <div className="panel" style={{ marginBottom: selected ? 12 : 0 }}>
            <div style={{ display: "flex", gap: 8, alignItems: "baseline", flexWrap: "wrap" }}>
              <h2 style={{ margin: 0 }}>第 {rack.shelf_no} 层 · {rack.position}号架</h2>
              <span className="muted" style={{ fontSize: 13 }}>
                {rack.owner_name ? `分配给 ${rack.owner_name}` : "未分配"} · {rack.tiers} 层 × {rack.depth} 盒
                {rack.remarks && ` · ${rack.remarks}`}
              </span>
            </div>
            {!canSee(rack) ? (
              <p className="muted" style={{ marginTop: 10, marginBottom: 0 }}>
                {rack.owner_id === null ? "该架位尚未分配，需要使用请联系管理员。" : "这是其他成员的架子，只显示占用数量。"}
              </p>
            ) : (
              <RackGrid
                rack={rack}
                boxes={containers.filter((c) => inRack(c, rack) && c.tier_no !== null)}
                canUse={canUse(rack)}
                moving={moving}
                selectedId={containerId}
                onEmpty={(t, d) => clickEmpty(rack, t, d)}
                onBox={(c) => { setContainerId(c.id === containerId ? null : c.id); setMoving(null); }}
              />
            )}
            {canSee(rack) && (() => {
              const pending = containers.filter((c) => inRack(c, rack) && c.tier_no === null);
              if (!pending.length) return null;
              return (
                <div className="notice warn" style={{ marginTop: 10, marginBottom: 0 }}>
                  待定格位盒子：
                  {pending.map((c) => (
                    <span key={c.id} style={{ marginLeft: 8 }}>
                      「{c.name}」
                      {canUse(rack) && <button className="link" onClick={() => { setMoving(c); setContainerId(null); }}>选格放入</button>}
                    </span>
                  ))}
                </div>
              );
            })()}
            {moving && (
              <div className="notice" style={{ marginTop: 10, marginBottom: 0 }}>
                正在给「{moving.name}」选新格位：请点击上方空格。<button className="link" onClick={() => setMoving(null)}>取消</button>
              </div>
            )}
          </div>
        )}

        {selected && (
          <ContainerPanel
            c={selected}
            userId={userId}
            isAdmin={isAdmin}
            readOnly={readOnly}
            canPrint={canPrint}
            onStore={() => onStore({ containerId: String(selected.id) })}
            onEdit={() => onEditContainer(selected)}
            onMove={() => { setMoving(selected); setContainerId(null); }}
            onShowSamples={() => onShowSamples(selected)}
            onQuickPrint={onQuickPrint}
            onChanged={onChanged}
          />
        )}
      </div>
    </div>
  );
}

function RackGrid({ rack, boxes, canUse, moving, selectedId, onEmpty, onBox }: {
  rack: Rack; boxes: Container[]; canUse: boolean; moving: Container | null; selectedId: number | null;
  onEmpty: (tier: number, depth: number) => void; onBox: (c: Container) => void;
}) {
  const tiers = Array.from({ length: rack.tiers }, (_, i) => i + 1);
  const depths = Array.from({ length: rack.depth }, (_, i) => i + 1);
  return (
    <div className="rack-grid-wrap">
      <div className="rack-grid" style={{ gridTemplateColumns: `64px repeat(${rack.depth}, minmax(82px, 1fr))` }}>
        <div />
        {depths.map((d) => <div key={d} className="muted grid-head">{d === 1 ? "外 1" : d === rack.depth ? `里 ${d}` : `第 ${d}`}</div>)}
        {tiers.map((t) => (
          <div key={t} style={{ display: "contents" }}>
            <div className="muted grid-head">第 {t} 层</div>
            {depths.map((d) => {
              const box = boxes.find((b) => b.tier_no === t && b.depth_no === d);
              if (box) {
                return (
                  <button key={d} className={`cell box${box.id === selectedId ? " selected" : ""}`} onClick={() => onBox(box)} title={box.name}>
                    <span className="cell-name" style={{ maxWidth: 96 }}>{box.name}</span>
                    <span className="muted">{box.sample_count} 管{box.reagent_count ? `/${box.reagent_count}` : ""}</span>
                  </button>
                );
              }
              return canUse ? (
                <button key={d} className={`cell empty can${moving ? " target" : ""}`} onClick={() => onEmpty(t, d)}>
                  {moving ? "放此格" : "＋ 放盒"}
                </button>
              ) : (
                <div key={d} className="cell empty" />
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

interface BoxReagentRow {
  id: number; product_id: number; component_id?: number | null; name: string; brand: string; catalog_no: string; spec: string;
  status: string; expires_on: string | null; opened_on: string | null; operator_name: string | null;
}

function ContainerPanel({ c, userId, isAdmin, readOnly, canPrint, onStore, onEdit, onMove, onShowSamples, onQuickPrint, onChanged }: {
  c: Container; userId: number; isAdmin: boolean; readOnly: boolean; canPrint: boolean;
  onStore: () => void; onEdit: () => void; onMove: () => void; onShowSamples: () => void;
  onQuickPrint: (target: QuickPrintTarget) => void;
  onChanged: (msg?: string) => void;
}) {
  const key = `${c.id}-${c.sample_count}-${c.reagent_count ?? 0}-${readOnly}`;
  const [loaded, setLoaded] = useState<{ key: string; samples: Sample[]; reagents: BoxReagentRow[] } | null>(null);
  const samples = loaded?.key === key ? loaded.samples : null;
  const reagents = loaded?.key === key ? loaded.reagents : [];
  const mine = c.owner_id === userId;
  const canStore = !readOnly && (mine || c.is_shared);
  const canEdit = !readOnly && (mine || (c.is_shared && isAdmin));

  // 盒内快速录入状态
  const { defaultId: defaultPrinterId } = usePrinters();
  const [quickName, setQuickName] = useState("");
  const [quickProj, setQuickProj] = useState("");
  const [quickBusy, setQuickBusy] = useState(false);
  const [quickMsg, setQuickMsg] = useState("");
  const [quickErr, setQuickErr] = useState("");
  const [simImages, setSimImages] = useState<string[]>();

  useEffect(() => {
    const sp = new URLSearchParams({ container: String(c.id), status: "stored" });
    if (readOnly) sp.set("scope", "all");
    Promise.all([
      api<{ samples: Sample[] }>(`/api/v1/freezer/samples?${sp}`),
      api<{ reagents: BoxReagentRow[] | null }>(`/api/v1/freezer/containers/${c.id}/scan`).catch(() => ({ reagents: [] })),
    ]).then(
      ([sd, rd]) => setLoaded({ key, samples: sd.samples, reagents: rd.reagents ?? [] }),
      () => setLoaded({ key, samples: [], reagents: [] })
    );
  }, [key, c.id, readOnly]);

  async function quickAdd(andPrint: boolean) {
    const name = quickName.trim();
    if (!name) return;
    setQuickBusy(true);
    setQuickErr("");
    setQuickMsg("");
    setSimImages(undefined);
    try {
      const res = await api<{ ids: number[]; warning?: string }>("/api/v1/freezer/samples", {
        method: "POST",
        body: JSON.stringify({
          container_id: String(c.id),
          samples: [{ name, project_no: quickProj.trim(), sample_type: "", remarks: "" }],
        }),
      });
      let msg = `已存入「${name}」`;
      if (andPrint && canPrint && defaultPrinterId && res.ids.length) {
        const pr = await api<{ count: number; simulated?: boolean; images?: string[] }>("/api/v1/qr/samples/print", {
          method: "POST",
          body: JSON.stringify({ ids: res.ids, printer_id: Number(defaultPrinterId), copies: 1 }),
        });
        msg += pr.simulated ? "（模拟打印未出纸）" : "，二维码已发送打印";
        setSimImages(pr.images);
      }
      setQuickName("");
      setQuickMsg(msg);
      onChanged();
    } catch (e) {
      setQuickErr(errText(e));
    } finally {
      setQuickBusy(false);
    }
  }

  const posLabel = c.tier_no && c.depth_no ? `${c.rack_no}号架 ${rackCellLabel(c.tier_no, c.depth_no)}` : `第 ${c.shelf_no} 层`;

  return (
    <div className="panel" style={{ marginBottom: 0 }}>
      <div style={{ display: "flex", gap: 8, alignItems: "center", flexWrap: "wrap", marginBottom: 8 }}>
        <h2 style={{ margin: 0 }}>{KIND_LABELS[c.kind]}「{c.name}」</h2>
        {c.is_shared && <span className="tag">公共</span>}
        <span className="muted" style={{ fontSize: 13 }}>
          {posLabel} · {c.sample_count} 管{c.reagent_count ? ` · ${c.reagent_count} 试剂` : ""}
        </span>
      </div>
      <div className="row-actions" style={{ marginBottom: 10, flexWrap: "wrap" }}>
        {canPrint && c.kind === "box" && (
          <button
            className="btn-xs qr"
            onClick={() => onQuickPrint({ kind: "freezer_box", id: c.id, name: c.name, position: `${freezerNameSafe(c)} · ${posLabel}` })}
          >
            ▦ 打印盒子码
          </button>
        )}
        {canStore && <button className="btn-xs" onClick={onStore}>批量存入…</button>}
        {canEdit && c.tier_no !== null && <button className="btn-xs" onClick={onMove}>换格位</button>}
        {canEdit && <button className="btn-xs" onClick={onEdit}>编辑</button>}
        <button className="btn-xs ghost" onClick={onShowSamples}>{readOnly ? "在列表中查看" : "列表/取出 →"}</button>
      </div>

      {canStore && (
        <div className="quick-entry-inline">
          <input
            style={{ flex: "1 1 130px" }}
            placeholder="快速录入样品名（回车存入）"
            value={quickName}
            disabled={quickBusy}
            onChange={(e) => setQuickName(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing && quickName.trim()) {
                e.preventDefault();
                void quickAdd(false);
              }
            }}
          />
          <input
            style={{ width: 92 }}
            placeholder="项目号"
            value={quickProj}
            disabled={quickBusy}
            onChange={(e) => setQuickProj(e.target.value)}
          />
          <button type="button" className="primary" disabled={quickBusy || !quickName.trim()} onClick={() => void quickAdd(false)}>
            存入
          </button>
          {canPrint && defaultPrinterId && (
            <button type="button" disabled={quickBusy || !quickName.trim()} onClick={() => void quickAdd(true)}>
              存入并打码
            </button>
          )}
        </div>
      )}

      {quickErr && <div className="error">{quickErr}</div>}
      {quickMsg && <div className="notice">{quickMsg}</div>}
      <SimulatedLabels images={simImages} />

      {c.remarks && <p className="muted" style={{ fontSize: 13 }}>备注：{c.remarks}</p>}
      {samples === null ? (
        <p className="muted">加载中…</p>
      ) : !samples.length && !reagents.length ? (
        <p className="muted">盒内暂无在库样品或试剂。</p>
      ) : (
        <>
          {samples.length > 0 && (
            <div className="table-wrap" style={{ maxHeight: 280, overflowY: "auto" }}>
              <table className="table-compact">
                <thead>
                  <tr>
                    <th>样品信息</th><th>项目号</th><th>存入日期</th>
                    {(c.is_shared || readOnly) && <th>存放人</th>}
                    {canPrint && <th style={{ width: 62 }}></th>}
                  </tr>
                </thead>
                <tbody>
                  {samples.map((s) => (
                    <tr key={s.id}>
                      <td><span className="cell-trunc md" title={s.name}>{s.name}</span></td>
                      <td className="nw">{s.project_no}</td>
                      <td className="nw">{s.stored_on}</td>
                      {(c.is_shared || readOnly) && <td className="nw">{s.owner_name}</td>}
                      {canPrint && (
                        <td className="actions">
                          <div className="row-actions">
                            <button
                              className="btn-xs qr"
                              onClick={() => onQuickPrint({ kind: "freezer_samples", ids: [s.id], names: [s.name] })}
                            >
                              ▦ 打码
                            </button>
                          </div>
                        </td>
                      )}
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {reagents.length > 0 && (
            <div style={{ marginTop: samples.length ? 12 : 0 }}>
              <h3 style={{ margin: "0 0 6px", fontSize: 13 }}>盒内试剂（{reagents.length}）</h3>
              <div className="table-wrap" style={{ maxHeight: 200, overflowY: "auto" }}>
                <table className="table-compact">
                  <thead><tr><th>试剂名称</th><th>状态</th><th>有效期</th></tr></thead>
                  <tbody>
                    {reagents.map((r) => (
                      <tr key={`${r.id}-${r.component_id ?? 0}`}>
                        <td><Link className="cell-trunc md" title={r.name} href={`/reagents/${r.product_id}`}>{r.name}</Link></td>
                        <td className="nw">{STATUS_LABEL[r.status] ?? r.status}</td>
                        <td className="nw">{r.expires_on ?? ""}</td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            </div>
          )}
        </>
      )}
    </div>
  );
}

function freezerNameSafe(c: Container) {
  return c.freezer_name || "";
}
