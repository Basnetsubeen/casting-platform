import { describe, it, expect, vi, afterEach } from "vitest";
import { fetchPorts, putPort } from "../src/network-config-client.js";

afterEach(() => {
  vi.restoreAllMocks();
});

describe("fetchPorts", () => {
  it("returns the upstream status and JSON body on success", async () => {
    const body = { ports: [{ portId: "port1", interfaceName: "eth0", role: "WAN", mode: "ACCESS", vlanIds: [] }] };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(body), { status: 200 }),
    );

    const result = await fetchPorts("http://localhost:4200");

    expect(result).toEqual({ status: 200, body });
    expect(fetch).toHaveBeenCalledWith("http://localhost:4200/ports");
  });

  it("propagates a connection failure instead of swallowing it", async () => {
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("connect ECONNREFUSED"));

    await expect(fetchPorts("http://localhost:4200")).rejects.toThrow("connect ECONNREFUSED");
  });
});

describe("putPort", () => {
  it("sends the update to the right URL and returns a 200 body verbatim", async () => {
    const update = { role: "CORPORATE", mode: "ACCESS", vlanIds: [50] };
    const responseBody = { ports: [] };
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify(responseBody), { status: 200 }));

    const result = await putPort("http://localhost:4200", "port4", update);

    expect(result).toEqual({ status: 200, body: responseBody });
    expect(fetchSpy).toHaveBeenCalledWith("http://localhost:4200/ports/port4", {
      method: "PUT",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(update),
    });
  });

  it("passes through a 400 validation error verbatim", async () => {
    const errorBody = { statusCode: 400, error: "Bad Request", message: "VLAN ID 20 is assigned to more than one port" };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(errorBody), { status: 400 }),
    );

    const result = await putPort("http://localhost:4200", "port5", { role: "CORPORATE", mode: "ACCESS", vlanIds: [20] });

    expect(result).toEqual({ status: 400, body: errorBody });
  });

  it("passes through a 404 for an unknown portId verbatim", async () => {
    const errorBody = { statusCode: 404, error: "Not Found", message: "Unknown portId: port9" };
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(JSON.stringify(errorBody), { status: 404 }),
    );

    const result = await putPort("http://localhost:4200", "port9", { role: "SPARE", mode: "ACCESS", vlanIds: [] });

    expect(result).toEqual({ status: 404, body: errorBody });
  });

  it("URL-encodes the portId", async () => {
    const fetchSpy = vi
      .spyOn(globalThis, "fetch")
      .mockResolvedValue(new Response(JSON.stringify({ ports: [] }), { status: 200 }));

    await putPort("http://localhost:4200", "port 4", { role: "SPARE", mode: "ACCESS", vlanIds: [] });

    expect(fetchSpy).toHaveBeenCalledWith(
      "http://localhost:4200/ports/port%204",
      expect.anything(),
    );
  });
});
