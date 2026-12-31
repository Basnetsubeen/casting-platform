"use client";

import { useEffect } from "react";
import AuthGate from "../components/AuthGate";
import CommandLine from "../components/console/CommandLine";
import Shell from "../components/console/Shell";
import { isHubTab } from "../lib/cms-config";
import GatewayProvider from "../components/gateway/GatewayProvider";
import "../shell.css";
import "../live.css";

export default function ConsoleLayout({ children }: { children: React.ReactNode }) {
  // Another tab manages a hotel, but this one belongs to the hub.
  useEffect(() => { if (isHubTab()) window.location.replace("/fleet"); }, []);
  return <AuthGate><Shell><GatewayProvider>{children}<CommandLine /></GatewayProvider></Shell></AuthGate>;
}
