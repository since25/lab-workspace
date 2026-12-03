"use client";

import { useEffect, useRef, useState } from "react";
import { api, errText } from "@/lib/client";
import type { OcrStatus } from "@/lib/ocr-health";
import { QR_MAX_EDGE, shrinkImage } from "@/lib/shrink-image";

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

// 模拟打印机出的标签图片（不出纸）：直接显示在屏幕上，可用手机扫上面的二维码
export function SimulatedLabels({ images }: { images?: string[] }) {
  if (!images?.length) return null;
  return (
    <div className="sim-labels">
      {images.map((b64, i) => <img key={i} src={`data:image/png;base64,${b64}`} alt={`模拟标签 ${i + 1}`} />)}
    </div>
  );
}

type Printer = { id: number; name: string; is_default: boolean };
const LAST_PRINTER = "qr-last-printer";

// 重打本码标签或批量重打所选样品标签：选打印机（默认上次用的）和张数
export function Reprint({ code, sampleIds, onClose }: { code?: string; sampleIds?: number[]; onClose: () => void }) {
  const [printers, setPrinters] = useState<Printer[] | null>(null);
  const [printer, setPrinter] = useState("");
  const [copies, setCopies] = useState(1);
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState("");
  const [images, setImages] = useState<string[]>();
  const [error, setError] = useState("");
  const isBatch = Boolean(sampleIds?.length);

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
      const r = isBatch
        ? await api<{ count?: number; simulated?: boolean; images?: string[] }>("/api/v1/qr/samples/print", {
            method: "POST",
            body: JSON.stringify({ ids: sampleIds, printer_id: Number(printer), copies }),
          })
        : await api<{ simulated?: boolean; images?: string[] }>(`/api/v1/qr/${code}/print`, {
            method: "POST",
            body: JSON.stringify({ printer_id: Number(printer), copies }),
          });
      window.localStorage.setItem(LAST_PRINTER, printer);
      const countText = isBatch ? `${sampleIds!.length} 个样品（各 ${copies} 份）` : `${copies} 张`;
      setMsg(r.simulated ? `模拟打印 ${countText}，未出纸` : `已发送 ${countText}`);
      setImages(r.images);
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  return (
    <div className="panel box-entry" style={{ marginBottom: 12 }}>
      <strong>{isBatch ? `重打所选 ${sampleIds!.length} 管样品标签` : "重打本码标签"}</strong>
      {printers && !printers.length && <p className="muted">没有可用的打印机</p>}
      {printers && printers.length > 0 && (
        <>
          <select value={printer} onChange={(e) => setPrinter(e.target.value)}>
            {printers.map((p) => <option key={p.id} value={p.id}>{p.name}</option>)}
          </select>
          <label className="field">
            {isBatch ? "每管份数" : "张数"}
            <input type="number" min={1} max={20} value={copies} onChange={(e) => setCopies(Math.max(1, Math.min(20, Number(e.target.value) || 1)))} />
          </label>
        </>
      )}
      {error && <p className="error">{error}</p>}
      {msg && <p className="notice">{msg}</p>}
      <SimulatedLabels images={images} />
      <div className="box-bar">
        <button onClick={onClose}>关闭</button>
        <button className="primary" onClick={print} disabled={busy || !printer || (!isBatch && !code)}>{busy ? "发送中…" : "打印"}</button>
      </div>
    </div>
  );
}

// 【拍盒子码】：拍一张盒子二维码照片，认出盒子后直接放入；OCR 不可用时直接降级提示
export function PhotoBox({ onPlaced, ocrStatus }: { onPlaced: (text: string) => void; ocrStatus?: OcrStatus }) {
  const input = useRef<HTMLInputElement>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const unavailable = ocrStatus !== undefined && !ocrStatus.ok;
  async function pick(file: File | undefined) {
    if (!file) return;
    setBusy(true);
    setError("");
    try {
      const fd = new FormData();
      fd.append("image", await shrinkImage(file, QR_MAX_EDGE), "photo.jpg");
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
      <button onClick={() => input.current?.click()} disabled={busy || unavailable}>
        {busy ? "识别中…" : "📷 拍盒子码"}
      </button>
      {unavailable && (
        <span className="muted" style={{ fontSize: 12 }}>
          {ocrStatus?.reason || "拍照识别服务不可用，请直接扫盒子二维码"}
        </span>
      )}
      {error && <p className="error">{error}</p>}
    </>
  );
}
