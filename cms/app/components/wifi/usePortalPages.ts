import { useEffect, useState } from "react";
import { api } from "../../lib/api";
import { useCmsAuth } from "../../providers/CmsAuthProvider";
import type { PortalSettings } from "./shared";

/** The sign-in pages made for one network each. Undefined until known, or when this role can't see them. */
export default function usePortalPages() {
  const { token, can } = useCmsAuth();
  const [pages, setPages] = useState<NonNullable<PortalSettings["networkDesigns"]>>();
  const mine = can("network.manage");
  useEffect(() => {
    if (token && mine) api<PortalSettings>(token, "/api/wifi/portal").then((p) => setPages(p.networkDesigns ?? []), () => {});
  }, [token, mine]);
  return pages;
}
