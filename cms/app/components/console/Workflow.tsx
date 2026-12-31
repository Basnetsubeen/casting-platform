"use client";

import { useEffect, useRef, useState } from "react";
import Link from "next/link";
import { ArrowUpRight, ListTree, Rows3 } from "lucide-react";

// Each route is intersected with the current operator's navigation before rendering.
export const tasks: Record<string, string[]> = {
  review: ["/system/audit", "/security/incidents", "/review/decisions"],
  casting: ["/casting/live", "/casting/troubleshoot", "/casting/quality", "/rooms/ready"],
  iptv: ["/iptv/channels", "/iptv/troubleshoot", "/network/multicast", "/iptv/headend"],
  rooms: ["/rooms/board", "/rooms/ready", "/rooms/activity", "/rooms/requests"],
  gateway: ["/gateway/devices", "/network/guest-test", "/gateway/activity", "/gateway/usage"],
  security: ["/security/policies", "/security/traffic", "/security/incidents", "/network/history"],
  network: ["/network/interfaces", "/network/lines", "/network/tools", "/network/history"],
  system: ["/system/monitor", "/system/timeline", "/system/audit", "/system/backups"],
};

export default function Workflow({ links }: { links: { href: string; label: string }[] }) {
  const root = useRef<HTMLElement>(null);
  const [compact, setCompact] = useState(false);
  const [sections, setSections] = useState<{ node: HTMLElement; label: string }[]>([]);
  useEffect(() => {
    const main = root.current?.closest("main");
    if (!main) return;
    setCompact(main.hasAttribute("data-compact"));
    let frame = 0;
    function read() {
      frame = 0;
      const nodes = [...main!.querySelectorAll<HTMLElement>("h2,h3,legend")].filter(el =>
        !el.closest('dialog,[role="dialog"],[hidden],[aria-hidden="true"],.drawer,table') &&
        el.textContent?.trim() && el.offsetHeight).map(node => ({
          node, label: (node.firstChild?.nodeType === Node.TEXT_NODE ? node.firstChild.textContent?.trim() : "") || node.textContent!.trim().slice(0, 90)
        }));
      setSections(old => nodes.length === old.length && nodes.every(({ node, label }, i) => node === old[i].node && label === old[i].label) ? old : nodes);
    }
    function schedule() { if (!frame) frame = requestAnimationFrame(read); }
    const headings = "h2,h3,legend";
    function affectsSections(change: MutationRecord) {
      if (root.current?.contains(change.target)) return false;
      if (change.target instanceof Element && change.target.matches(headings)) return true;
      return [...change.addedNodes, ...change.removedNodes].some(node =>
        node instanceof Element && (node.matches(headings) || node.querySelector(headings)));
    }
    const observer = new MutationObserver(changes => {
      if (changes.some(affectsSections)) schedule();
    });
    observer.observe(main, { subtree: true, childList: true });
    window.addEventListener("resize", schedule);
    main.addEventListener("toggle", schedule, true);
    schedule();
    return () => {
      observer.disconnect();
      window.removeEventListener("resize", schedule);
      main.removeEventListener("toggle", schedule, true);
      cancelAnimationFrame(frame);
    };
  }, []);
  return <nav className="wf-nav" aria-label="Page tools" ref={root}>
    {sections.length > 1 && <label><ListTree size={16} aria-hidden />
      <select value="" aria-label="Jump to section" onChange={e => {
        const section = sections[Number(e.target.value)]?.node;
        if (!section || !e.target.value) return;
        section.tabIndex = -1;
        section.focus({ preventScroll: true });
        section.scrollIntoView({ block: "start" });
      }}>
        <option value="">Sections ({sections.length})</option>
        {sections.map(({ label }, i) => <option key={i} value={i}>{label}</option>)}
      </select>
    </label>}
    {links.slice(0, 3).map(({href, label}) => href.startsWith("#")
      ? <a key={href} href={href}>{label}<ArrowUpRight size={14} aria-hidden /></a>
      : <Link key={href} href={href} prefetch={false}>{label}<ArrowUpRight size={14} aria-hidden /></Link>)}
    <button type="button" aria-pressed={compact} onClick={() => {
      root.current?.closest("main")?.toggleAttribute("data-compact", !compact);
      setCompact(!compact);
    }}><Rows3 size={16} aria-hidden />Compact</button>
  </nav>;
}
