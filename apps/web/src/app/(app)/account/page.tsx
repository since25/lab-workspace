"use client";

import { useCallback, useEffect, useState } from "react";
import { api, errText } from "@/lib/client";

export default function AccountPage() {
  const [msg, setMsg] = useState("");
  const [error, setError] = useState("");

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const form = e.currentTarget;
    const f = new FormData(form);
    setMsg("");
    setError("");
    if (f.get("new_password") !== f.get("confirm")) return setError("两次输入的新密码不一致");
    try {
      await api("/api/v1/auth/password", {
        method: "PATCH",
        body: JSON.stringify({ current_password: f.get("current_password"), new_password: f.get("new_password") }),
      });
      form.reset();
      setMsg("密码已修改，所有手机需重新登录");
    } catch (err) {
      setError(errText(err));
    }
  }

  return (
    <>
      <h1>修改密码</h1>
      <form className="panel" style={{ maxWidth: 400 }} onSubmit={submit}>
        <div className="form-grid" style={{ gridTemplateColumns: "1fr" }}>
          <label className="field">当前密码<input name="current_password" type="password" autoComplete="current-password" required /></label>
          <label className="field">新密码（至少 8 位）<input name="new_password" type="password" autoComplete="new-password" minLength={8} required /></label>
          <label className="field">再次输入新密码<input name="confirm" type="password" autoComplete="new-password" required /></label>
        </div>
        {error && <div className="error">{error}</div>}
        {msg && <p>{msg}</p>}
        <button className="primary">保存</button>
      </form>
      <Devices />
    </>
  );
}

type Device = { id: number; device_desc: string; created_at: string; last_used_at: string; current: boolean };
const day = (s: string) => new Date(s).toLocaleDateString("zh-CN");

// 我的设备：手机勾选「记住这台手机」后的设备凭证，可逐个注销（docs/lab-qr-codes.md 7.1）
function Devices() {
  const [list, setList] = useState<Device[] | null>(null);
  const [error, setError] = useState("");
  const load = useCallback(() => {
    api<{ devices: Device[] }>("/api/v1/auth/devices").then((r) => setList(r.devices), (e) => setError(errText(e)));
  }, []);
  useEffect(load, [load]);

  async function revoke(d: Device) {
    if (!window.confirm(`注销「${d.device_desc}」？该设备扫码需重新登录。`)) return;
    try {
      await api(`/api/v1/auth/devices/${d.id}`, { method: "DELETE" });
      load();
    } catch (e) {
      setError(errText(e));
    }
  }

  return (
    <>
      <h1>我的设备</h1>
      <div className="panel" style={{ maxWidth: 560 }}>
        {error && <div className="error">{error}</div>}
        {list && !list.length && <p className="muted">没有记住的手机</p>}
        {list && list.length > 0 && (
          <table>
            <thead><tr><th>设备</th><th>绑定</th><th>最近使用</th><th></th></tr></thead>
            <tbody>
              {list.map((d) => (
                <tr key={d.id}>
                  <td>{d.device_desc}{d.current ? "（本机）" : ""}</td>
                  <td>{day(d.created_at)}</td>
                  <td>{day(d.last_used_at)}</td>
                  <td><button className="danger" onClick={() => revoke(d)}>注销</button></td>
                </tr>
              ))}
            </tbody>
          </table>
        )}
      </div>
    </>
  );
}
