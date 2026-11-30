"use client";

import { useState } from "react";
import { api, errText } from "@/lib/client";
import { safeNext } from "@/lib/next-path";

export default function LoginPage() {
  const [error, setError] = useState("");
  const [busy, setBusy] = useState(false);

  async function submit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    setBusy(true);
    setError("");
    try {
      await api("/api/v1/auth/login", {
        method: "POST",
        body: JSON.stringify({ username: f.get("username"), password: f.get("password") }),
      });
      // 扫码等场景带 next 参数：登录后回到原页面
      window.location.href = safeNext(new URLSearchParams(window.location.search).get("next"));
    } catch (err) {
      setError(errText(err));
      setBusy(false);
    }
  }

  return (
    <div className="login">
      <div className="panel">
        <h1>实验室工作台</h1>
        <p className="muted lead">测序分析工具与实验室资源管理</p>
        <form onSubmit={submit}>
          <label className="field">
            用户名
            <input name="username" autoComplete="username" autoFocus required />
          </label>
          <label className="field">
            密码
            <input name="password" type="password" autoComplete="current-password" required />
          </label>
          {error && <div className="error">{error}</div>}
          <button className="primary" disabled={busy}>
            {busy ? "登录中…" : "登录"}
          </button>
          <p className="muted">账号由管理员创建；忘记密码请联系管理员重置。</p>
        </form>
      </div>
    </div>
  );
}
