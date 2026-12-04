"use client";

import AuthGate from "./components/AuthGate";
import OverviewHome from "./components/OverviewHome";

export default function HomePage() {
  return (
    <AuthGate>
      <OverviewHome />
    </AuthGate>
  );
}
