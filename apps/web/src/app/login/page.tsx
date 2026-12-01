"use client";

import { useCallback, useEffect, useRef, useState, useSyncExternalStore } from "react";
import { api, errText } from "@/lib/client";
import { safeNext } from "@/lib/next-path";
import { qrPath } from "@/lib/qr-svg";

const nextPath = () => safeNext(new URLSearchParams(window.location.search).get("next"));
// 从扫码页跳来登录（/q、/l、/f/b）时才提供「记住这台手机」：记住后只能扫码与登记
const SCAN_NEXT = /^\/(q|l|f\/b)\//;
const subscribeNone = () => () => {};
// 手机（触屏窄屏）默认勾选「记住这台手机」，电脑默认用扫码登录
const PHONE_QUERY = "(pointer: coarse) and (max-width: 820px)";
const subscribePhone = (cb: () => void) => {
  const m = window.matchMedia(PHONE_QUERY);
  m.addEventListener("change", cb);
  return () => m.removeEventListener("change", cb);
};

export default function LoginPage() {
  const phone = useSyncExternalStore(subscribePhone, () => window.matchMedia(PHONE_QUERY).matches, () => true);
  const [picked, setTab] = useState<"password" | "qr" | null>(null);
  const tab = picked ?? (phone ? "password" : "qr");

  return (
    <div className="login">
      <div className="panel">
        <h1>实验室工作台</h1>
        <p className="muted lead">测序分析工具与实验室资源管理</p>
        {!phone && (
          <div className="tabs">
            <button type="button" className={tab === "qr" ? "active" : ""} onClick={() => setTab("qr")}>扫码登录</button>
            <button type="button" className={tab === "password" ? "active" : ""} onClick={() => setTab("password")}>密码登录</button>
          </div>
        )}
        {tab === "qr" ? <QrLogin /> : <PasswordLogin phone={phone} />}
      </div>
    </div>
  );
}

function PasswordLogin({ phone }: { phone: boolean }) {
  const fromScan = useSyncExternalStore(subscribeNone, () => SCAN_NEXT.test(nextPath()), () => false);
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
        body: JSON.stringify({ username: f.get("username"), password: f.get("password"), remember_device: f.get("remember") === "on" }),
      });
      // 扫码等场景带 next 参数：登录后回到原页面
      window.location.href = nextPath();
    } catch (err) {
      setError(errText(err));
      setBusy(false);
    }
  }

  return (
    <form onSubmit={submit}>
      <label className="field">
        用户名
        <input name="username" autoComplete="username" autoFocus required />
      </label>
      <label className="field">
        密码
        <input name="password" type="password" autoComplete="current-password" required />
      </label>
      {fromScan && (
        <label className="check">
          <input type="checkbox" name="remember" defaultChecked={phone} key={String(phone)} /> 记住这台手机
        </label>
      )}
      {error && <div className="error">{error}</div>}
      <button className="primary" disabled={busy}>
        {busy ? "登录中…" : "登录"}
      </button>
      <p className="muted">账号由管理员创建；忘记密码请联系管理员重置。</p>
    </form>
  );
}

type Ticket = { code: string; secret: string; url: string; expires_at: string };

// 电脑扫码登录：显示登录码，已绑定的手机扫码确认后自动进入（docs/lab-qr-codes.md 7.2）
function QrLogin() {
  const [ticket, setTicket] = useState<Ticket | null>(null);
  const [state, setState] = useState<"loading" | "waiting" | "expired" | "rejected" | "error">("loading");
  const [error, setError] = useState("");
  const timer = useRef<ReturnType<typeof setInterval> | null>(null);

  const stop = () => {
    if (timer.current) clearInterval(timer.current);
    timer.current = null;
  };

  // 申请登录码并开始等待手机确认（首次由 useEffect 调用，之后由「刷新」调用）
  const start = useCallback(async () => {
    try {
      const t = await api<Ticket>("/api/v1/auth/qr-login", { method: "POST" });
      setTicket(t);
      setState("waiting");
      const until = new Date(t.expires_at).getTime();
      // 只在登录码有效期内每 2 秒问一次；过期即停
      timer.current = setInterval(async () => {
        if (Date.now() > until + 5000) {
          stop();
          setState("expired");
          return;
        }
        try {
          const r = await api<{ status: string }>(`/api/v1/auth/qr-login/${t.code}/claim`, {
            method: "POST",
            body: JSON.stringify({ secret: t.secret }),
          });
          if (r.status === "ok") {
            stop();
            window.location.href = nextPath();
          } else if (r.status === "expired" || r.status === "used") {
            stop();
            setState("expired");
          } else if (r.status === "rejected") {
            stop();
            setState("rejected");
          }
        } catch {
          // 网络抖动：下一轮再问
        }
      }, 2000);
    } catch (e) {
      setError(errText(e));
      setState("error");
    }
  }, []);

  useEffect(() => {
    // start 里的 setState 都在 await 之后，不是在副作用里同步改状态
    // eslint-disable-next-line react-hooks/set-state-in-effect
    void start();
    return stop;
  }, [start]);

  function refresh() {
    stop();
    setState("loading");
    setError("");
    void start();
  }

  const qr = ticket ? qrPath(ticket.url) : null;
  const dim = state !== "waiting";
  return (
    <div className="qr-login">
      <button type="button" className="qr-box" onClick={dim ? refresh : undefined} disabled={!dim} aria-label="刷新登录码">
        {qr && (
          <svg viewBox={`0 0 ${qr.size} ${qr.size}`} style={{ opacity: dim ? 0.15 : 1 }} shapeRendering="crispEdges">
            <rect width={qr.size} height={qr.size} fill="#fff" />
            <path d={qr.d} fill="#000" />
          </svg>
        )}
        {dim && state !== "loading" && <span className="qr-over">↻ {state === "rejected" ? "已拒绝，点此刷新" : "已过期，点此刷新"}</span>}
      </button>
      {error ? <div className="error">{error}</div> : <p className="muted">用已登录的手机扫码确认</p>}
    </div>
  );
}
