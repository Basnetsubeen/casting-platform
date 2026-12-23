"use client";

import { useRouter } from "next/navigation";
import { useEffect } from "react";
import { oldLink } from "../../lib/products";

/** Sends an address from before the product menus to the page that replaced it. */
export default function OldLink({ workspace }: { workspace: string }) {
  const router = useRouter();
  useEffect(() => { router.replace(oldLink(workspace, location.search, location.hash) ?? "/"); }, [router, workspace]);
  return <p className="muted">Opening…</p>;
}
