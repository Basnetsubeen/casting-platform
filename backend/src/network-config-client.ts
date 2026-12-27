import { Agent, fetch } from "undici";

export interface UpstreamResponse {
  status: number;
  body: unknown;
}

const agents = new Map<string, Agent>();

function dispatcherFor(socketPath: string): Agent {
  let agent = agents.get(socketPath);
  if (!agent) {
    agent = new Agent({ connect: { socketPath } });
    agents.set(socketPath, agent);
  }
  return agent;
}

export async function closeNetworkConfigAgents(): Promise<void> {
  const open = [...agents.values()];
  agents.clear();
  await Promise.all(open.map((agent) => agent.close()));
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

export async function gatewayRequest(socketPath:string, command?:unknown, path="/gateway", signal?:AbortSignal):Promise<UpstreamResponse>{
 const res=await fetch("http://localhost"+path,{
  dispatcher:dispatcherFor(socketPath),signal,
  ...(command?{method:"POST",headers:{"Content-Type":"application/json"},body:JSON.stringify(command)}:{})
 });
 return {status:res.status,body:await res.json()};
}
