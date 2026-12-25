"use client";

import AuthGate from "../components/AuthGate";
import Shell from "../components/console/Shell";
import GatewayProvider from "../components/gateway/GatewayProvider";
import "../shell.css";
import "../live.css";

export default function ConsoleLayout({ children }: { children: React.ReactNode }) {
  return <AuthGate><Shell><GatewayProvider>{children}</GatewayProvider></Shell></AuthGate>;
}
