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

export type CmsAuthState = "loading" | "signed-out" | "ready";

type AuthContextValue = {
  token: string | null;
  authState: CmsAuthState;
  backendUrl: string;
  /** Resolves to an error message, or null on success. */
  signIn: (username: string, password: string) => Promise<string | null>;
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

export function CmsAuthProvider({ children }: { children: React.ReactNode }) {
  const [token, setToken] = useState<string | null>(null);
  const [phase, setPhase] = useState<CmsAuthState>("loading");

  useEffect(() => {
    const t = readStoredToken();
    setToken(t);
    setPhase(t ? "ready" : "signed-out");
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
      if (res.status === 401) return "Wrong username or password.";
      if (!res.ok) return `Sign-in failed (HTTP ${res.status}).`;
      const { token: t } = (await res.json()) as { token: string };
      try {
        sessionStorage.setItem(STORAGE_KEY, t);
      } catch {
        /* private mode: session lasts until reload */
      }
      setToken(t);
      setPhase("ready");
      return null;
    } catch {
      return `Can't reach the server at ${backendUrl}.`;
    } finally {
      clearTimeout(timer);
    }
  }, []);

  const signOut = useCallback(() => {
    try {
      sessionStorage.removeItem(STORAGE_KEY);
    } catch {
      /* ignore */
    }
    setToken(null);
    setPhase("signed-out");
  }, []);

  // Drop the session when the JWT expires so API calls don't silently 401.
  useEffect(() => {
    if (!token) return;
    const id = setInterval(() => {
      if (!tokenIsLive(token)) signOut();
    }, 60_000);
    return () => clearInterval(id);
  }, [token, signOut]);

  const value = useMemo(
    () => ({ token, authState: phase, backendUrl, signIn, signOut }),
    [token, phase, signIn, signOut],
  );

  return <CmsAuthContext.Provider value={value}>{children}</CmsAuthContext.Provider>;
}

export function useCmsAuth() {
  const ctx = useContext(CmsAuthContext);
  if (!ctx) throw new Error("useCmsAuth must be used within CmsAuthProvider");
  return ctx;
}
