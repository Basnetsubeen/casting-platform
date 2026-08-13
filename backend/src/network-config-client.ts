export interface UpstreamResponse {
  status: number;
  body: unknown;
}

export async function fetchPorts(baseUrl: string): Promise<UpstreamResponse> {
  const res = await fetch(`${baseUrl}/ports`);
  const body = await res.json();
  return { status: res.status, body };
}

export async function putPort(
  baseUrl: string,
  portId: string,
  update: unknown,
): Promise<UpstreamResponse> {
  const res = await fetch(`${baseUrl}/ports/${encodeURIComponent(portId)}`, {
    method: "PUT",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify(update),
  });
  const body = await res.json();
  return { status: res.status, body };
}
