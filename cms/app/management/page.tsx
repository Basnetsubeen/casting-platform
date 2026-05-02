"use client";

import AuthGate from "../components/AuthGate";
import ManagementApp from "../components/ManagementApp";

export default function ManagementPage() {
  return (
    <AuthGate>
      <ManagementApp />
    </AuthGate>
  );
}
