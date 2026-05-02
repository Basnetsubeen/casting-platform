"use client";

import AuthGate from "../components/AuthGate";
import ConfigApp from "../components/ConfigApp";

export default function ConfigPage() {
  return (
    <AuthGate>
      <ConfigApp />
    </AuthGate>
  );
}
