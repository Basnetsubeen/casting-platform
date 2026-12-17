"use client";

import { useCmsAuth } from "../providers/CmsAuthProvider";

export default function NoAccess() {
  const { user } = useCmsAuth();
  return (
    <div className="empty" style={{ paddingTop: 96 }}>
      <h1 className="page-title" style={{ marginBottom: 8, color: "var(--ink)" }}>Your role doesn&apos;t include this</h1>
      <p style={{ margin: 0 }}>
        You&apos;re signed in as {user?.roleLabel ?? "a user"}. Ask an Administrator if you need access.
      </p>
    </div>
  );
}
