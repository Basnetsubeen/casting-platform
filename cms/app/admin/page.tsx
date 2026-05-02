"use client";

import AuthGate from "../components/AuthGate";
import AdminApp from "../components/AdminApp";

export default function AdminPage() {
  return (
    <AuthGate>
      <AdminApp />
    </AuthGate>
  );
}
