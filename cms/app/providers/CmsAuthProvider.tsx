"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { backendUrl, remote } from "../lib/cms-config";
import type { Permission, PublicUser } from "../lib/permissions";

export type CmsAuthState = "loading" | "signed-out" | "ready";
/** The hub asks for an authenticator code after the password. `setup` is present the first time. */
export type MfaChallenge = { ticket: string; setup?: { key: string; uri: string }; /** Present when a passkey works on this address. */ passkey?: { challenge: string; ids: string[] }; passkeyOnly?: boolean };

type AuthContextValue = {
  token: string | null;
  user: PublicUser | null;
  authState: CmsAuthState;
  backendUrl: string;
  can: (p: Permission) => boolean;
  /** Resolves to an error message, or null on success. */
  signIn: (username: string, password: string, proof?:string) => Promise<string | null>;
  signOut: () => void;
  challenge: MfaChallenge | null;
  /** Resolves to an error message, or null on success. */
  verifyCode: (code: string | { passkey: object }) => Promise<string | null>;
  cancelChallenge: () => void;
  /** The password was right, and a colleague has to say it is them. */
  waiting: { ticket: string; until: number } | null;
  /** Asks whether they have. Resolves to an error message once it is refused, or null. */
  askWaiting: () => Promise<string | null>;
  cancelWaiting: () => void;
  /** Continues work directory sign-in from its returned ticket. Resolves to an error message, or null. */
  continueSso: (ticket: string) => Promise<string | null>;
  /** Shown once after first-time setup, before the session starts. */
  recoveryCodes: string[] | null;
  finishRecovery: () => void;
};

const CmsAuthContext = createContext<AuthContextValue | null>(null);
const STORAGE_KEY = "cms.adminToken", BROWSER_KEY = "cms.browser";
/** A random name for this browser, so the hotel can tell it from one that only knows the password. */
function browserKey(): string {
  try { const kept = localStorage.getItem(BROWSER_KEY); if (kept && /^[\w-]{43}$/.test(kept)) return kept; } catch { /* private mode */ }
  const key = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(32)))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
  try { localStorage.setItem(BROWSER_KEY, key); } catch { /* it is new again next time */ }
  return key;
}

function tokenIsLive(token: string): boolean {
  try {
    const payload = JSON.parse(atob(token.split(".")[1].replace(/-/g, "+").replace(/_/g, "/")));
    return typeof payload.exp === "number" && payload.exp * 1000 > Date.now() + 60_000;
  } catch {
    return false;
  }
}

function readStoredToken(): string | null {
  try {
    const t = sessionStorage.getItem(STORAGE_KEY);
    return t && tokenIsLive(t) ? t : null;
  } catch {
    return null;
  }
}

function forgetToken() {
  try {
    sessionStorage.removeItem(STORAGE_KEY);
  } catch {
    /* ignore */
  }
}

export function CmsAuthProvider({ children }: { children: React.ReactNode }) {
  const [token, setToken] = useState<string | null>(null);
  const [user, setUser] = useState<PublicUser | null>(null);
  const [phase, setPhase] = useState<CmsAuthState>("loading");
  const [challenge, setChallenge] = useState<MfaChallenge | null>(null);
  const [pending, setPending] = useState<{ token: string; user: PublicUser; codes: string[] } | null>(null);

  const [waiting, setWaiting] = useState<{ ticket: string; until: number } | null>(null);

  const accept = useCallback((t: string, u: PublicUser) => {
    try {
      sessionStorage.setItem(STORAGE_KEY, t);
    } catch {
      /* private mode: session lasts until reload */
    }
    setChallenge(null);
    setWaiting(null);
    setPending(null);
    setToken(t);
    setUser(u);
    setPhase("ready");
  }, []);

  const signOut = useCallback(() => {
    forgetToken();
    setToken(null);
    setUser(null);
    setPhase("signed-out");
  }, []);

  // The account (role, name, active) is reloaded from the server on every page load, so a role
  // change made by an Administrator shows up without signing in again.
  useEffect(() => {
    const t = readStoredToken();
    if (!t) {
      setPhase("signed-out");
      return;
    }
    fetch(`${backendUrl}/api/auth/me`, { headers: { Authorization: `Bearer ${t}` } })
      .then(async (res) => {
        if (!res.ok) throw new Error(String(res.status));
        setUser((await res.json()) as PublicUser);
        setToken(t);
        setPhase("ready");
      })
      .catch(() => {
        // The hub's own sign-in is still good when only the connection to a hotel has ended.
        if (!remote) forgetToken();
        setPhase("signed-out");
      });
  }, []);

  const signIn = useCallback(async (username: string, password: string, proof?:string) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const res = await fetch(`${backendUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json", ...(proof?{"x-fleet-challenge":proof}:{}) },
        body: JSON.stringify({ username, password, browser: browserKey() }),
        signal: controller.signal,
      });
      if (res.status === 401) return "Check your username or password.";
      if (res.status === 403 || res.status === 423) {
        const body = (await res.json().catch(() => null)) as { message?: string } | null;
        return body?.message ?? "You can't sign in right now.";
      }
      if (!res.ok) return `Sign-in failed (HTTP ${res.status}).`;
      const body = (await res.json()) as { token: string; user: PublicUser } | (MfaChallenge & { mfa: string }) | { waiting: { ticket: string; until: number } };
      if ("waiting" in body) { setWaiting(body.waiting); return null; }
      if ("mfa" in body) setChallenge(body);
      else accept(body.token, body.user);
      return null;
    } catch {
      return `Can't reach the server at ${backendUrl}.`;
    } finally {
      clearTimeout(timer);
    }
  }, [accept]);

  const verifyCode = useCallback(async (code: string | { passkey: object }) => {
    if (!challenge) return "Sign in again.";
    try {
      const res = await fetch(`${backendUrl}/api/auth/mfa`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ticket: challenge.ticket, ...(typeof code === "string" ? { code } : code) }),
        signal: AbortSignal.timeout(20_000),
      });
      const body = (await res.json().catch(() => null)) as
        | { token: string; user: PublicUser; recoveryCodes?: string[]; message?: string }
        | null;
      if (!res.ok || !body) {
        const message = body?.message ?? `Sign-in failed (HTTP ${res.status}).`;
        // An expired ticket or a locked account needs the password again.
        if (res.status === 423 || message === "Sign in again.") setChallenge(null);
        return message;
      }
      if (body.recoveryCodes) {
        setChallenge(null);
        setPending({ token: body.token, user: body.user, codes: body.recoveryCodes });
      } else accept(body.token, body.user);
      return null;
    } catch {
      return `Can't reach the server at ${backendUrl}.`;
    }
  }, [challenge, accept]);

  const cancelChallenge = useCallback(() => setChallenge(null), []);
  const cancelWaiting = useCallback(() => setWaiting(null), []);
  const askWaiting = useCallback(async () => {
    if (!waiting) return null;
    try {
      const res = await fetch(`${backendUrl}/api/auth/waiting`, { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ ticket: waiting.ticket }), signal: AbortSignal.timeout(10_000) });
      if (res.status === 202) return null;
      const body = (await res.json().catch(() => null)) as { token?: string; user?: PublicUser; message?: string } | null;
      if (res.ok && body?.token && body.user) { accept(body.token, body.user); return null; }
      if (res.status !== 401 && res.status !== 403) return null;
      setWaiting(null);
      return body?.message ?? "Sign in again.";
    } catch { return null; }
  }, [waiting, accept]);

  const continueSso = useCallback(async (ticket: string) => {
    try {
      const res = await fetch(`${backendUrl}/api/auth/mfa/challenge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ticket }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) return "That sign-in has expired. Try again.";
      setChallenge((await res.json()) as MfaChallenge);
      return null;
    } catch {
      return `Can't reach the server at ${backendUrl}.`;
    }
  }, []);
  const finishRecovery = useCallback(() => {
    if (pending) accept(pending.token, pending.user);
  }, [pending, accept]);

  // Drop the session when the JWT expires so API calls don't silently 401.
  useEffect(() => {
    if (!token) return;
    const id = setInterval(() => {
      if (!tokenIsLive(token)) signOut();
    }, 60_000);
    return () => clearInterval(id);
  }, [token, signOut]);

  const can = useCallback((p: Permission) => Boolean(user?.permissions.includes(p)), [user]);

  const value = useMemo(
    () => ({
      token, user, authState: phase, backendUrl, can, signIn, signOut,
      challenge, verifyCode, cancelChallenge, waiting, askWaiting, cancelWaiting, continueSso, recoveryCodes: pending?.codes ?? null, finishRecovery,
    }),
    [token, user, phase, can, signIn, signOut, challenge, verifyCode, cancelChallenge, waiting, askWaiting, cancelWaiting, continueSso, pending, finishRecovery],
  );

  return <CmsAuthContext.Provider value={value}>{children}</CmsAuthContext.Provider>;
}

export function useCmsAuth() {
  const ctx = useContext(CmsAuthContext);
  if (!ctx) throw new Error("useCmsAuth must be used within CmsAuthProvider");
  return ctx;
}
