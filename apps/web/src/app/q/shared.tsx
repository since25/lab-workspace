"use client";

import { useEffect, useRef, useState } from "react";
import { api, errText } from "@/lib/client";
import { shrinkImage } from "@/lib/shrink-image";

// 扫码页公共部件（docs/lab-qr-codes.md 4.4、7.3）

// 盒子页顶部：「把 X 放进这个盒子？」
export function PlaceBanner({ name, containerId, onDone, onSkip }: { name: string; containerId: number; onDone: (text: string) => void; onSkip: () => void }) {
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function place() {
    setBusy(true);
    try {
      const r = await api<{ name: string; container_name: string; warning: string }>("/api/v1/qr/place", {
        method: "POST",
        body: JSON.stringify({ container_id: containerId }),
      });
      onDone(`已把「${r.name}」放进「${r.container_name}」${r.warning ? `。${r.warning}` : ""}`);
    } catch (e) {
      setError(errText(e));
      setBusy(false);
    }
  }
  async function skip() {
    await api("/api/v1/qr/place", { method: "DELETE" }).catch(() => undefined);
    onSkip();
  }
  return (
    <>
      <div className="place-banner">
        <span>把「{name}」放进这个盒子？</span>
        <button onClick={skip} disabled={busy}>忽略</button>
        <button className="primary" onClick={place} disabled={busy}>放入</button>
      </div>
      {error && <p className="error">{error}</p>}
    </>
  );
}

type Printer = { id: number; name: string; is_default: boolean };
const LAST_PRINTER = "qr-last-printer";

// 重打本码标签：选打印机（默认上次用的）和张数
export function Reprint({ code, onClose }: { code: string; onClose: () => void }) {
  const [printers, setPrinters] = useState<Printer[] | null>(null);
  const [printer, setPrinter] = useState("");
  const [copies, setCopies] = useState(1);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");

  useEffect(() => {
    api<{ printers: Printer[] }>("/api/v1/label-print/printers").then(
      (r) => {
        setPrinters(r.printers);
        const last = window.localStorage.getItem(LAST_PRINTER);
        const pick = r.printers.find((p) => String(p.id) === last) ?? r.printers.find((p) => p.is_default) ?? r.printers[0];
        setPrinter(pick ? String(pick.id) : "");
      },
      (e) => setError(errText(e))
    );
  }, []);

  async function print() {
    setBusy(true);
    setError("");
    try {
      await api(`/api/v1/qr/${code}/print`, { method: "POST", body: JSON.stringify({ printer_id: Number(printer), copies }) });
      window.localStorage.setItem(LAST_PRINTER, printer);
      setMsg(`已发送 ${copies} 张`);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel box-entry">
      {printers && !printers.length && <p className="muted">没有可用的打印机</p>}
      {printers && printers.length > 0 && (
        <>
          <select value={printer} onChange={(e) => setPrinter(e.target.value)}>
            {printers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <label className="field">
            张数
            <input type="number" min={1} max={20} value={copies} onChange={(e) => setCopies(Math.max(1, Math.min(20, Number(e.target.value) || 1)))} />
          </label>
        </>
      )}
      {error && <p className="error">{error}</p>}
      {msg && <p className="notice">{msg}</p>}
      <div className="box-bar">
        <button onClick={onClose}>关闭</button>
        <button className="primary" onClick={print} disabled={busy || !printer}>{busy ? "发送中…" : "打印"}</button>
      </div>
    </div>
  );
}

// 【拍盒子码】：拍一张盒子二维码照片，认出盒子后直接放入
export function PhotoBox({ onPlaced }: { onPlaced: (text: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  async function pick(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      const fd = new FormData();
      fd.append("image", await shrinkImage(file), "photo.jpg");
      const { container_id } = await api<{ container_id: number }>("/api/v1/qr/decode", { method: "POST", body: fd });
      const r = await api<{ name: string; container_name: string; warning: string }>("/api/v1/qr/place", {
        method: "POST",
        body: JSON.stringify({ container_id }),
      });
      onPlaced(`已把「${r.name}」放进「${r.container_name}」${r.warning ? `。${r.warning}` : ""}`);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
      if (input.current) input.current.value = "";
    }
  }
  return (
    <>
      <input ref={input} type="file" accept="image/*" capture="environment" hidden onChange={(e) => pick(e.target.files?.[0])} />
      <button onClick={() => input.current?.click()} disabled={busy}>{busy ? "识别中…" : "📷 拍盒子码"}</button>
      {error && <p className="error">{error}</p>}
    </>
  );
}
