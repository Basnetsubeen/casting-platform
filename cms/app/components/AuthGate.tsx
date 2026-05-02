"use client";

import { useCmsAuth } from "../providers/CmsAuthProvider";

export default function AuthGate({
  children,
}: {
  children: React.ReactNode;
}) {
  const { token, authState, backendUrl, retryLogin } = useCmsAuth();

  if (authState === "loading") {
    return (
      <div
        style={{
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "linear-gradient(135deg, #0f766e 0%, #115e59 100%)",
          color: "white",
          padding: "24px",
        }}
      >
        <h1 style={{ margin: 0, fontWeight: 500 }}>Signing in…</h1>
      </div>
    );
  }

  if (authState === "error" || !token) {
    return (
      <div
        style={{
          minHeight: "100vh",
          display: "flex",
          alignItems: "center",
          justifyContent: "center",
          background: "linear-gradient(135deg, #0f766e 0%, #115e59 100%)",
          color: "white",
          padding: "24px",
        }}
      >
        <div style={{ textAlign: "center", maxWidth: "420px" }}>
          <h1 style={{ margin: "0 0 12px 0", fontSize: "22px" }}>
            Could not connect to the API
          </h1>
          <p style={{ margin: "0 0 20px 0", opacity: 0.9, lineHeight: 1.5 }}>
            Check that the backend is running at{" "}
            <code style={{ wordBreak: "break-all" }}>{backendUrl}</code> and
            that admin credentials match your environment.
          </p>
          <button
            type="button"
            onClick={retryLogin}
            style={{
              padding: "12px 24px",
              background: "white",
              color: "#115e59",
              border: "none",
              borderRadius: "8px",
              cursor: "pointer",
              fontSize: "15px",
              fontWeight: 600,
            }}
          >
            Retry
          </button>
        </div>
      </div>
    );
  }

  return <>{children}</>;
}
