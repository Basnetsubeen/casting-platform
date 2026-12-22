"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import { backendUrl } from "../lib/cms-config";
import type { Permission, PublicUser } from "../lib/permissions";

export type CmsAuthState = "loading" | "signed-out" | "ready";
/** The hub asks for an authenticator code after the password. `setup` is present the first time. */
export type MfaChallenge = { ticket: string; setup?: { key: string; uri: string } };

type AuthContextValue = {
  token: string | null;
  user: PublicUser | null;
  authState: CmsAuthState;
  backendUrl: string;
  can: (p: Permission) => boolean;
  /** Resolves to an error message, or null on success. */
  signIn: (username: string, password: string) => Promise<string | null>;
  signOut: () => void;
  challenge: MfaChallenge | null;
  /** Resolves to an error message, or null on success. */
  verifyCode: (code: string) => Promise<string | null>;
  cancelChallenge: () => void;
  /** Continues a Microsoft or Google sign-in from its returned ticket. Resolves to an error message, or null. */
  continueSso: (ticket: string) => Promise<string | null>;
  /** Shown once after first-time setup, before the session starts. */
  recoveryCodes: string[] | null;
  finishRecovery: () => void;
};

const CmsAuthContext = createContext<AuthContextValue | null>(null);
const STORAGE_KEY = "cms.adminToken";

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

  const accept = useCallback((t: string, u: PublicUser) => {
    try {
      sessionStorage.setItem(STORAGE_KEY, t);
    } catch {
      /* private mode: session lasts until reload */
    }
    setChallenge(null);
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
        forgetToken();
        setPhase("signed-out");
      });
  }, []);

  const signIn = useCallback(async (username: string, password: string) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const res = await fetch(`${backendUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password }),
        signal: controller.signal,
      });
      if (res.status === 401) return "Check your username or password.";
      if (res.status === 403 || res.status === 423) {
        const body = (await res.json().catch(() => null)) as { message?: string } | null;
        return body?.message ?? "You can't sign in right now.";
      }
      if (!res.ok) return `Sign-in failed (HTTP ${res.status}).`;
      const body = (await res.json()) as { token: string; user: PublicUser } | (MfaChallenge & { mfa: string });
      if ("mfa" in body) setChallenge({ ticket: body.ticket, setup: body.setup });
      else accept(body.token, body.user);
      return null;
    } catch {
      return `Can't reach the server at ${backendUrl}.`;
    } finally {
      clearTimeout(timer);
    }
  }, [accept]);

  const verifyCode = useCallback(async (code: string) => {
    if (!challenge) return "Sign in again.";
    try {
      const res = await fetch(`${backendUrl}/api/auth/mfa`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ticket: challenge.ticket, code }),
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

  const continueSso = useCallback(async (ticket: string) => {
    try {
      const res = await fetch(`${backendUrl}/api/auth/mfa/challenge`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ ticket }),
        signal: AbortSignal.timeout(20_000),
      });
      if (!res.ok) return "That sign-in has expired. Try again.";
      const body = (await res.json()) as MfaChallenge;
      setChallenge({ ticket: body.ticket, setup: body.setup });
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
      challenge, verifyCode, cancelChallenge, continueSso, recoveryCodes: pending?.codes ?? null, finishRecovery,
    }),
    [token, user, phase, can, signIn, signOut, challenge, verifyCode, cancelChallenge, continueSso, pending, finishRecovery],
  );

  return <CmsAuthContext.Provider value={value}>{children}</CmsAuthContext.Provider>;
}

export function useCmsAuth() {
  const ctx = useContext(CmsAuthContext);
  if (!ctx) throw new Error("useCmsAuth must be used within CmsAuthProvider");
  return ctx;
}
