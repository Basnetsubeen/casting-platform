import { Agent, fetch } from "undici";

export interface UpstreamResponse {
  status: number;
  body: unknown;
}

function dispatcherFor(socketPath: string): Agent {
  return new Agent({ connect: { socketPath } });
}

export async function fetchPorts(socketPath: string): Promise<UpstreamResponse> {
  const res = await fetch("http://localhost/ports", { dispatcher: dispatcherFor(socketPath) });
  const body = await res.json();
  return { status: res.status, body };
}

export async function putPort(
  socketPath: string,
  portId: string,
  update: unknown,
): Promise<UpstreamResponse> {
  const res = await fetch(`http://localhost/ports/${encodeURIComponent(portId)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(update),
    dispatcher: dispatcherFor(socketPath),
  });
  const body = await res.json();
  return { status: res.status, body };
}
