"use client";

import AuthGate from "./components/AuthGate";
import PortalHome from "./components/PortalHome";

export default function HomePage() {
  return (
    <AuthGate>
      <PortalHome />
    </AuthGate>
  );
}
