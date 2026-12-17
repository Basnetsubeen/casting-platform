import { Prisma } from "@prisma/client";
import { describe, expect, it } from "vitest";
import { registerErrorHandler } from "../src/error-handler.js";
import { buildTestApp } from "./helpers.js";

const notFound = () => new Prisma.PrismaClientKnownRequestError("Record to update not found.", { code: "P2025", clientVersion: "5" });

describe("registerErrorHandler", () => {
  it("answers 404 when the item to change or delete no longer exists", async () => {
    const { app } = await buildTestApp((a) => {
      registerErrorHandler(a);
      a.delete("/thing", async () => {
        throw notFound();
      });
    });
    const res = await app.inject({ method: "DELETE", url: "/thing" });
    expect(res.statusCode).toBe(404);
    expect(res.json().message).toBe("This item no longer exists. Reload to see the latest.");
  });

  it("keeps other errors as they were", async () => {
    const { app } = await buildTestApp((a) => {
      registerErrorHandler(a);
      a.get("/bad", async (_req, reply) => reply.badRequest("Nope"));
      a.get("/boom", async () => {
        throw new Error("boom");
      });
    });
    expect((await app.inject({ url: "/bad" })).statusCode).toBe(400);
    expect((await app.inject({ url: "/boom" })).statusCode).toBe(500);
  });
});
