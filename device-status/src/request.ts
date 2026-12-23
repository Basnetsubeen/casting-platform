import { request } from "node:http";

/** One JSON request over a Unix socket. */
export function ask(socketPath: string, method: string, path: string, body?: unknown, timeout = 8000): Promise<{ status: number; body: unknown }> {
  return new Promise((resolve, reject) => {
    const req = request({ socketPath, path, method, agent: false, timeout, headers: body === undefined ? {} : { "content-type": "application/json" } }, (res) => {
      let data = "";
      res.setEncoding("utf8");
      res.on("data", (part: string) => { if ((data += part).length > 2_000_000) req.destroy(Error("Too large")); });
      res.on("error", reject);
      res.on("end", () => { try { resolve({ status: res.statusCode ?? 0, body: JSON.parse(data) }); } catch (error) { reject(error as Error); } });
    });
    req.on("timeout", () => req.destroy(Error("No answer in time")));
    req.on("error", reject);
    req.end(body === undefined ? undefined : JSON.stringify(body));
  });
}
