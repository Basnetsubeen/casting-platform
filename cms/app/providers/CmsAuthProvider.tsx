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

type AuthContextValue = {
  token: string | null;
  user: PublicUser | null;
  authState: CmsAuthState;
  backendUrl: string;
  can: (p: Permission) => boolean;
  /** Resolves to an error message, or null on success. */
  signIn: (username: string, password: string, otp?: string) => Promise<string | null>;
  signOut: () => void;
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

  const signIn = useCallback(async (username: string, password: string, otp?: string) => {
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), 20_000);
    try {
      const res = await fetch(`${backendUrl}/api/auth/login`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ username, password, otp }),
        signal: controller.signal,
      });
      if (res.status === 401) return "Check your username, password or authenticator code.";
      if (res.status === 403 || res.status === 423) {
        const body = (await res.json().catch(() => null)) as { message?: string } | null;
        return body?.message ?? "You can't sign in right now.";
      }
      if (!res.ok) return `Sign-in failed (HTTP ${res.status}).`;
      const { token: t, user: u } = (await res.json()) as { token: string; user: PublicUser };
      try {
        sessionStorage.setItem(STORAGE_KEY, t);
      } catch {
        /* private mode: session lasts until reload */
      }
      setToken(t);
      setUser(u);
      setPhase("ready");
      return null;
    } catch {
      return `Can't reach the server at ${backendUrl}.`;
    } finally {
      clearTimeout(timer);
    }
  }, []);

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
    () => ({ token, user, authState: phase, backendUrl, can, signIn, signOut }),
    [token, user, phase, can, signIn, signOut],
  );

  return <CmsAuthContext.Provider value={value}>{children}</CmsAuthContext.Provider>;
}

export function useCmsAuth() {
  const ctx = useContext(CmsAuthContext);
  if (!ctx) throw new Error("useCmsAuth must be used within CmsAuthProvider");
  return ctx;
}
