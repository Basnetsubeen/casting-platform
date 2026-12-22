import { createSocket } from "node:dgram";
import { parseSource } from "./ffmpeg.js";

export type Arrival = { silent: () => boolean; close: () => void };

// A decoder can be slow to produce a playlist on a busy appliance. Only
// shorten its startup grace when a separate multicast join saw no traffic.
// Any packet, socket error or unsupported join keeps the normal grace.
export function watchArrival(url: string, address: string): Arrival | undefined {
  const source = parseSource(url);
  if (!source) return;
  let socket: ReturnType<typeof createSocket>;
  try { socket = createSocket({ type: "udp4", reuseAddr: true }); } catch { return; }
  let joined: number | undefined;
  let closed = false;
  function close() {
    if (closed) return;
    closed = true;
    try { socket.close(); } catch { /* failed bind */ }
  }
  socket.on("error", close);
  socket.once("message", close);
  try {
    // Headends commonly reuse one port across many multicast groups.
    socket.bind({ address: source.group, port: source.port }, () => {
      if (closed) return;
      try {
        socket.addMembership(source.group, address);
        joined = performance.now();
      } catch { close(); }
    });
  } catch { close(); }
  return { silent: () => !closed && joined !== undefined && performance.now() - joined >= 1500, close };
}
