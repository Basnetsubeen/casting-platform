"use client";

import { useState } from "react";
import { propertyName } from "../lib/cms-config";
import { useCmsAuth } from "../providers/CmsAuthProvider";

export default function AuthGate({ children, fleet = false }: { children: React.ReactNode; fleet?: boolean }) {
  const { authState, signIn } = useCmsAuth();
  const [username, setUsername] = useState("admin");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  if (authState === "ready") return <>{children}</>;
  if (authState === "loading") return <div className="auth-screen" aria-busy="true" />;

  async function onSubmit(e: React.FormEvent) {
    e.preventDefault();
    setBusy(true);
    setError(await signIn(username, password));
    setBusy(false);
  }

  return (
    <main className="auth-screen">
      <form className="auth-card" onSubmit={onSubmit}>
        <svg className="auth-crest" viewBox="0 0 44 44" aria-hidden="true" fill="none" stroke="currentColor" strokeWidth="2.3">
          <path d="M2 39H42M5 39V21a17 17 0 1 1 34 0V39M11 39V21a11 11 0 1 1 22 0V39M17 39V21a5 5 0 1 1 10 0V39" />
        </svg>
        <p className="auth-property">{fleet ? "Central operations" : propertyName}</p>
        <h1 className="auth-title">{fleet ? "Sign in to the hotel fleet" : "Sign in to the TV server"}</h1>
        <label className="field">
          <span>Username</span>
          <input
            className="input"
            autoComplete="username"
            value={username}
            onChange={(e) => setUsername(e.target.value)}
            required
          />
        </label>
        <label className="field">
          <span>Password</span>
          <input
            className="input"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(e) => setPassword(e.target.value)}
            required
            autoFocus
          />
        </label>
        {error && (
          <p className="auth-error" role="alert">
            {error}
          </p>
        )}
        <button className="btn btn-primary" type="submit" disabled={busy}>
          {busy ? "Signing in…" : "Sign in"}
        </button>
      </form>
    </main>
  );
}
