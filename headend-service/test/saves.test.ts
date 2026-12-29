import { expect, it, vi } from "vitest";
import { buildApp, type Host } from "../src/app.js";
import { EMPTY } from "../src/config.js";

it("keeps one headend save in flight and allows a retry after storage failure", async () => {
  let release!: () => void;
  const pending = new Promise<void>(resolve => { release = resolve; });
  const apply = vi.fn();
  const save = vi.fn().mockImplementationOnce(() => pending)
    .mockRejectedValueOnce(new Error("Disk full")).mockResolvedValue(undefined);
  const app = buildApp({ save, engine: { apply } } as unknown as Host);
  const write = (revision: string) => app.inject({
    method: "PUT", url: "/config", payload: { ...EMPTY, revision },
  });
  try {
    const first = write("one").then(r => r.statusCode);
    await vi.waitFor(() => expect(save).toHaveBeenCalledOnce());
    expect((await write("two")).statusCode).toBe(409);
    expect(save).toHaveBeenCalledOnce();
    expect(apply).not.toHaveBeenCalled();
    release();
    expect(await first).toBe(200);
    expect((await write("three")).statusCode).toBe(500);
    expect((await write("four")).statusCode).toBe(200);
    expect(apply.mock.calls.map(([config]) => config.revision)).toEqual(["one", "four"]);
  } finally {
    release();
    await app.close();
  }
});
