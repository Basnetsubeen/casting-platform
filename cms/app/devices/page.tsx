"use client";

import AuthGate from "../components/AuthGate";
import DevicesWorkspace from "../components/DevicesWorkspace";

export default function DevicesPage() {
  return (
    <AuthGate>
      <DevicesWorkspace />
    </AuthGate>
  );
}
