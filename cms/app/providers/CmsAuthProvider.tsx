"use client";

import {
  createContext,
  useCallback,
  useContext,
  useEffect,
  useMemo,
  useState,
} from "react";
import {
  adminPassword,
  adminUsername,
  backendUrl,
} from "../lib/cms-config";

export type CmsAuthState = "loading" | "error" | "ready";

type AuthContextValue = {
  token: string | null;
  authState: CmsAuthState;
  backendUrl: string;
  retryLogin: () => void;
};

const CmsAuthContext = createContext<AuthContextValue | null>(null);

function loginFetchWithTimeout(
  url: string,
  body: object,
  ms: number,
): Promise<Response> {
  const controller = new AbortController();
  const t = setTimeout(() => controller.abort(), ms);
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(body),
    signal: controller.signal,
  }).finally(() => clearTimeout(t));
}

export function CmsAuthProvider({ children }: { children: React.ReactNode }) {
  const [token, setToken] = useState<string | null>(null);
  const [phase, setPhase] = useState<"loading" | "error" | "ready">("loading");
  const [retryKey, setRetryKey] = useState(0);

  const runLogin = useCallback(async () => {
    setPhase("loading");
    setToken(null);
    try {
      const loginRes = await loginFetchWithTimeout(
        `${backendUrl}/api/auth/login`,
        { username: adminUsername, password: adminPassword },
        20_000,
      );
      if (!loginRes.ok) throw new Error("Login failed");
      const data = await loginRes.json();
      setToken(data.token);
      setPhase("ready");
    } catch (error) {
      console.error("Login error:", error);
      setPhase("error");
    }
  }, []);

  useEffect(() => {
    runLogin();
  }, [retryKey, runLogin]);

  const retryLogin = useCallback(() => setRetryKey((k) => k + 1), []);

  const value = useMemo(
    () => ({
      token,
      authState: phase,
      backendUrl,
      retryLogin,
    }),
    [token, phase, retryLogin],
  );

  return (
    <CmsAuthContext.Provider value={value}>{children}</CmsAuthContext.Provider>
  );
}

export function useCmsAuth() {
  const ctx = useContext(CmsAuthContext);
  if (!ctx) throw new Error("useCmsAuth must be used within CmsAuthProvider");
  return ctx;
}
