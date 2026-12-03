"use client";

import { useEffect, useMemo, useState } from "react";
import { api, errText } from "@/lib/client";
import { rackCellLabel } from "@/lib/freezer";

export interface RackSlot {
  id: number;
  tier_no: number;
  depth_no: number;
  name: string;
}

export interface RackWithSlots {
  id: number;
  freezer_id: number;
  shelf_no: number;
  position: number;
  owner_id: number | null;
  owner_name: string | null;
  tiers: number;
  depth: number;
  remarks: string;
  used: number;
  slots?: RackSlot[];
}

export interface SlotValue {
  shelf_no: string;
  rack_no: string;
  tier_no: string;
  depth_no: string;
}

// -80℃ 等带布局冰箱的共用选位器：自动锁定本人已分配的架子，图形化点选「架内层 × 从外向内第几盒」
export default function RackSlotPicker({
  freezerId,
  value,
  excludeContainerId,
  onChange,
  allowLoose = false,
  shelfCount,
}: {
  freezerId: string | number;
  value: SlotValue;
  excludeContainerId?: number;
  onChange: (next: SlotValue) => void;
  allowLoose?: boolean;
  shelfCount?: number | null;
}) {
  const [data, setData] = useState<{ key: string; racks: RackWithSlots[]; userId: number | null } | null>(null);
  const [error, setError] = useState("");
  const [selectedRackId, setSelectedRackId] = useState<number | null>(null);
  const [looseMode, setLooseMode] = useState(() => Boolean(value.shelf_no && !value.rack_no));

  const fKey = String(freezerId || "");

  useEffect(() => {
    if (!fKey) return;
    let cancelled = false;
    api<{ racks: RackWithSlots[]; user_id?: number }>(`/api/v1/freezer/racks?freezer=${encodeURIComponent(fKey)}`).then(
      (r) => {
        if (cancelled) return;
        setData({ key: fKey, racks: r.racks, userId: r.user_id ?? null });
        setError("");
      },
      (e) => {
        if (!cancelled) setError(errText(e));
      }
    );
    return () => {
      cancelled = true;
    };
  }, [fKey]);

  const loading = Boolean(fKey) && data?.key !== fKey && !error;
  const myRacks = useMemo(() => {
    if (!data || data.key !== fKey || data.userId === null) return [];
    return data.racks.filter((r) => r.owner_id === data.userId);
  }, [data, fKey]);

  const activeRack = useMemo(() => {
    if (!myRacks.length) return null;
    if (selectedRackId !== null) {
      const hit = myRacks.find((r) => r.id === selectedRackId);
      if (hit) return hit;
    }
    if (value.shelf_no && value.rack_no) {
      const hit = myRacks.find((r) => String(r.shelf_no) === value.shelf_no && String(r.position) === value.rack_no);
      if (hit) return hit;
    }
    return myRacks[0];
  }, [myRacks, selectedRackId, value.shelf_no, value.rack_no]);

  function switchRack(r: RackWithSlots) {
    setSelectedRackId(r.id);
    if (value.shelf_no !== String(r.shelf_no) || value.rack_no !== String(r.position)) {
      onChange({ shelf_no: String(r.shelf_no), rack_no: String(r.position), tier_no: "", depth_no: "" });
    }
  }

  function enterLoose() {
    setLooseMode(true);
    onChange({ shelf_no: value.rack_no ? "" : value.shelf_no, rack_no: "", tier_no: "", depth_no: "" });
  }

  function exitLoose() {
    setLooseMode(false);
    if (activeRack) {
      onChange({ shelf_no: String(activeRack.shelf_no), rack_no: String(activeRack.position), tier_no: "", depth_no: "" });
    }
  }

  if (!fKey) return null;
  if (error) return <p className="error">{error}</p>;
  if (loading) return <p className="muted">正在读取本人架位…</p>;

  if (looseMode) {
    return (
      <div className="rack-picker">
        <div className="rack-picker-head">
          <span className="muted">当前：放到普通层（不进架子格位）</span>
          {myRacks.length > 0 && (
            <button type="button" className="link" onClick={exitLoose}>
              回到我的架子
            </button>
          )}
        </div>
        <label className="field">
          冰箱第几层
          <input
            type="number"
            min={1}
            max={shelfCount ?? undefined}
            value={value.shelf_no}
            onChange={(e) => onChange({ shelf_no: e.target.value, rack_no: "", tier_no: "", depth_no: "" })}
            required
          />
        </label>
      </div>
    );
  }

  if (!myRacks.length) {
    return (
      <div className="rack-picker">
        <div className="notice warn" style={{ marginBottom: allowLoose ? 8 : 0 }}>
          你在这台冰箱还没有分配架子，请联系管理员分配。
        </div>
        {allowLoose && (
          <button type="button" className="link" onClick={enterLoose}>
            放到普通层（不进架子格位）
          </button>
        )}
      </div>
    );
  }

  const rack = activeRack!;
  const cap = rack.tiers * rack.depth;
  const tiers = Array.from({ length: rack.tiers }, (_, i) => i + 1);
  const depths = Array.from({ length: rack.depth }, (_, i) => i + 1);
  const pickedText =
    value.shelf_no === String(rack.shelf_no) &&
    value.rack_no === String(rack.position) &&
    value.tier_no &&
    value.depth_no
      ? `第${rack.shelf_no}层 · ${rack.position}号架 · ${rackCellLabel(Number(value.tier_no), Number(value.depth_no))}`
      : "请点击下方一个空格位";

  return (
    <div className="rack-picker">
      <div className="rack-picker-head">
        {myRacks.length === 1 ? (
          <span className="rack-lock-tag">
            已自动锁定我的架子：第 {rack.shelf_no} 层 · {rack.position}号架（已占 {rack.used}/{cap}）
          </span>
        ) : (
          <div className="rack-picker-pills" role="group" aria-label="选择我的架子">
            {myRacks.map((r) => (
              <button
                key={r.id}
                type="button"
                className={r.id === rack.id ? "active" : ""}
                onClick={() => switchRack(r)}
              >
                第 {r.shelf_no} 层 · {r.position}号架（{r.used}/{r.tiers * r.depth}）
              </button>
            ))}
          </div>
        )}
        {allowLoose && (
          <button type="button" className="link" onClick={enterLoose}>
            放到普通层
          </button>
        )}
      </div>

      <div className="rack-grid-wrap">
        <div className="rack-picker-grid" style={{ gridTemplateColumns: `68px repeat(${rack.depth}, minmax(74px, 1fr))` }}>
          <div />
          {depths.map((d) => (
            <div key={d} className="muted grid-head" style={{ textAlign: "center" }}>
              第 {d} 盒{d === 1 ? "（外）" : d === rack.depth ? "（里）" : ""}
            </div>
          ))}
          {tiers.map((t) => (
            <div key={t} style={{ display: "contents" }}>
              <div className="muted grid-head">架内 {t} 层</div>
              {depths.map((d) => {
                const occ = rack.slots?.find((s) => s.tier_no === t && s.depth_no === d && s.id !== excludeContainerId);
                if (occ) {
                  return (
                    <button key={d} type="button" className="rack-picker-slot occupied" disabled title={occ.name}>
                      <span>已占</span>
                      <span className="slot-name">{occ.name}</span>
                    </button>
                  );
                }
                const picked =
                  value.shelf_no === String(rack.shelf_no) &&
                  value.rack_no === String(rack.position) &&
                  value.tier_no === String(t) &&
                  value.depth_no === String(d);
                return (
                  <button
                    key={d}
                    type="button"
                    className={`rack-picker-slot ${picked ? "picked" : "empty"}`}
                    onClick={() =>
                      onChange({
                        shelf_no: String(rack.shelf_no),
                        rack_no: String(rack.position),
                        tier_no: String(t),
                        depth_no: String(d),
                      })
                    }
                  >
                    {picked ? `✓ ${t}-${d}` : "＋ 放这里"}
                  </button>
                );
              })}
            </div>
          ))}
        </div>
      </div>

      <div className="muted" style={{ marginTop: 6, fontSize: 13 }}>
        已选位置：<strong>{pickedText}</strong>
      </div>
    </div>
  );
}
