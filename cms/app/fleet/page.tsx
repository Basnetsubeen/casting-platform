"use client";

import {JoinAdmin} from "./SecondAdmin";
import { useCallback, useEffect, useState } from "react";
import AuthGate from "../components/AuthGate";
import AccountMenu from "../components/AccountMenu";
import { CommandButton } from "../components/console/Dock";
import UsersPanel from "../components/UsersPanel";
import AuditPanel from "../components/AuditPanel";
import { leaveRemote, remote } from "../lib/cms-config";
import { useCmsAuth } from "../providers/CmsAuthProvider";
import { Dashboard, type Client } from "./Dashboard";
import { SiteConsole } from "./Site";
import "../shell.css";
import "./fleet.css";
import "./actions.css";

function Console() {
  const { user, token, backendUrl, signOut } = useCmsAuth();
  const call: Client = useCallback(
    async (path, body, signal) => {
      const response = await fetch(backendUrl + "/api/fleet/hotels" + path, {
        cache: "no-store",
        method: body ? "POST" : "GET",
        signal,
        headers: { Authorization: "Bearer " + token, ...(body ? { "Content-Type": "application/json" } : {}) },
        body: body ? JSON.stringify(body) : undefined,
      });
      const result = await response.json().catch(() => null);
      if (!response.ok || !result) throw Error(result?.message ?? "Cannot reach the fleet service.");
      return result;
    },
    [token, backendUrl],
  );
  if (user?.role === "SITE_STAFF" && token) return <SiteConsole token={token} account={<AccountMenu />} />;
  if (!user || !["ADMINISTRATOR", "IT_TECHNICIAN", "VIEWER"].includes(user.role)) {
    return (
      <main className="auth-screen">
        <div className="auth-card">
          Fleet access required.{" "}
          <button className="btn" onClick={signOut}>
            Sign out
          </button>
        </div>
      </main>
    );
  }
  return (
    <Dashboard
      call={call}
      admin={user.role === "ADMINISTRATOR"}
      engineer={user.role === "IT_TECHNICIAN" || user.role === "ADMINISTRATOR"}
      account={<>{user.role === "ADMINISTRATOR" && <CommandButton />}<AccountMenu /></>}
      users={<UsersPanel fleet />}
      audit={<AuditPanel fleet />}
    />
  );
}

export default function FleetPage() {
  const [joining,join]=useState(false);
  useEffect(()=>{const sync=()=>join(location.hash==="#join-admin");sync();window.addEventListener("hashchange",sync);return()=>window.removeEventListener("hashchange",sync)},[]);
  useEffect(() => { if (remote) leaveRemote(null); }, []);
  if (remote) return null;
  if(joining)return <JoinAdmin/>;
  return (
    <AuthGate fleet>
      <Console />
    </AuthGate>
  );
}
