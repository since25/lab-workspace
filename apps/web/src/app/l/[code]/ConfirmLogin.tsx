"use client";

import { useEffect, useState } from "react";
import { api, errText } from "@/lib/client";

type Info = { status: string; pc_desc: string; need_password: boolean; display_name: string };

export default function ConfirmLogin({ code }: { code: string }) {
  const [info, setInfo] = useState<Info | null>(null);
  const [error, setError] = useState("");
  const [done, setDone] = useState<"" | "approved" | "rejected">("");
  const [password, setPassword] = useState("");
  const [busy, setBusy] = useState(false);

  useEffect(() => {
    api<Info>(`/api/v1/auth/qr-login/${encodeURIComponent(code)}`).then(setInfo, (e) => setError(errText(e)));
  }, [code]);

  async function act(action: "approve" | "reject") {
    setBusy(true);
    setError("");
    try {
      await api(`/api/v1/auth/qr-login/${encodeURIComponent(code)}`, {
        method: "POST",
        body: JSON.stringify({ action, password }),
      });
      setDone(action === "approve" ? "approved" : "rejected");
    } catch (e) {
      setError(errText(e));
    } finally {
      setBusy(false);
    }
  }

  const open = info?.status === "waiting";
  return (
    <div className="box-page">
      <div className="box-head">
        <h1>在电脑上登录？</h1>
        {info && <p className="muted">{info.display_name}</p>}
      </div>
      {info && (
        <ul className="kv">
          <li><span>电脑</span><span>{info.pc_desc || "未知"}</span></li>
        </ul>
      )}
      {done === "approved" && <p>已确认，电脑将自动进入。</p>}
      {done === "rejected" && <p>已拒绝。</p>}
      {info && !open && !done && <p className="error">登录码已失效，请在电脑上刷新。</p>}
      {error && <div className="error">{error}</div>}
      {open && !done && (
        <>
          <p className="error">只确认你面前这台电脑。</p>
          {info.need_password && (
            <label className="field">
              密码
              <input type="password" value={password} onChange={(e) => setPassword(e.target.value)} autoComplete="current-password" />
            </label>
          )}
          <div className="box-bar">
            <button type="button" onClick={() => act("reject")} disabled={busy}>不是我</button>
            <button type="button" className="primary" onClick={() => act("approve")} disabled={busy || (info.need_password && !password)}>
              确认登录
            </button>
          </div>
        </>
      )}
    </div>
  );
}
