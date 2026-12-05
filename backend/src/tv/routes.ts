import type { FastifyBaseLogger, FastifyInstance, FastifyReply } from "fastify";
import { isDeepStrictEqual } from "node:util";
import { z } from "zod";
import { requirePermission } from "../auth.js";
import { zodMessage } from "../zod-message.js";
import { classJson, themeJson, type ClassJson } from "./schema.js";
import { seedDefaults, type LandingSeed } from "./migrate.js";
import { emptyTiles } from "./resolve.js";
import { InUse, NameTaken, NotFound, VersionConflict, type ClassRow, type Content, type ContentIds, type ThemeRow, type TvStore } from "./store.js";

declare module "fastify" {
  interface FastifyInstance {
    tv: TvStore;
  }
}

export type ThemeOut = ThemeRow & { hasDraft: boolean; classes: number };
export type ClassOut = ClassRow & { hasDraft: boolean; rooms: number; warnings: string[] };

const name = z.string().trim().min(1).max(60);
const version = z.number().int().min(1);
const versionBody = z.object({ version });
const themeCreate = z.object({ name, draft: themeJson });
const themeUpdate = z.object({ version, name: name.optional(), draft: themeJson.optional() });
const classCreate = z.object({ name, draft: classJson });
const classUpdate = z.object({ version, name: name.optional(), draft: classJson.optional() });

const DEFAULT_LANDING: LandingSeed = {
  primaryColor: "#8A6A2F", secondaryColor: "#23262B", tertiaryColor: "#CCCC00", quaternaryColor: "#00CC00",
  showDateTime: true, showTemperature: true, tvNavItems: null,
};

export async function seedIfEmpty(store: TvStore, log: FastifyBaseLogger): Promise<void> {
  if ((await store.classes()).length) return;
  const { theme, cls, dropped } = seedDefaults((await store.landingSeed()) ?? DEFAULT_LANDING);
  // Reuse rows from an earlier partial run so seeding can finish.
  const t = (await store.themes()).find((x) => x.name === theme.name) ?? (await store.createTheme(theme.name, theme.json, theme.json));
  const json: ClassJson = { ...cls.json, themeId: t.id };
  const c = await store.createClass(cls.name, json, json);
  await store.setDefault(c.id);
  log.info({ dropped }, `Seeded TV classes; ${dropped.length} landing nav items had no tile type`);
}

const hasDraft = (r: { draft: unknown; published: unknown }) => !isDeepStrictEqual(r.draft, r.published);
const clone = <T>(v: T): T => structuredClone(v);

async function themeOut(store: TvStore, t: ThemeRow, classes?: ClassRow[]): Promise<ThemeOut> {
  const all = classes ?? (await store.classes());
  const n = all.filter((c) => c.draft.themeId === t.id || c.published?.themeId === t.id).length;
  return { ...t, hasDraft: hasDraft(t), classes: n };
}

async function classOut(store: TvStore, c: ClassRow, ctx?: { rooms: Awaited<ReturnType<TvStore["rooms"]>>; overrides: Awaited<ReturnType<TvStore["overrides"]>>; content: Content }): Promise<ClassOut> {
  const { rooms, overrides, content } = ctx ?? (await classCtx(store));
  const n = rooms.filter((r) => r.isActive && (r.tvClassId === c.id || (c.isDefault && r.tvClassId === null))).length + overrides.filter((o) => o.tvClassId === c.id).length;
  const label = new Map(c.draft.tiles.map((t) => [t.id, t.label]));
  const warnings = emptyTiles(c.draft, content).map((id) => `Tile "${label.get(id)}" has nothing to show`);
  return { ...c, hasDraft: hasDraft(c), rooms: n, warnings };
}
const classCtx = async (store: TvStore) => ({ rooms: await store.rooms(), overrides: await store.overrides(), content: await store.content() });

/** Picked ids that no longer exist are dropped from the published copy. Inactive items stay; the TV skips them. */
function dropMissing(cls: ClassJson, c: ContentIds): { json: ClassJson; removed: string[] } {
  const pool: Record<string, Set<string>> = { menus: c.menus, services: c.services, events: c.events, gallery: c.gallery, page: c.pages };
  const removed: string[] = [];
  const json = clone(cls);
  for (const t of json.tiles) {
    if (t.items === "all" || !pool[t.type]) continue;
    const have = pool[t.type];
    t.items = t.items.filter((id) => (have.has(id) ? true : (removed.push(id), false)));
  }
  return { json, removed };
}

async function copyName(taken: string[], base: string): Promise<string> {
  const used = new Set(taken);
  let n = `${base} copy`;
  for (let i = 2; used.has(n); i++) n = `${base} copy ${i}`;
  return n;
}

export function registerTvRoutes(app: FastifyInstance) {
  const bad = (reply: FastifyReply, message: string, code = 400) => reply.code(code).send({ message });
  const parse = <S extends z.ZodTypeAny>(schema: S, body: unknown, reply: FastifyReply): z.infer<S> | null => {
    const r = schema.safeParse(body);
    if (r.success) return r.data;
    bad(reply, zodMessage(r.error));
    return null;
  };
  const guard = async (reply: FastifyReply, kind: "theme" | "class", run: () => Promise<unknown>) => {
    try { return await run(); } catch (e) {
      if (e instanceof VersionConflict) return bad(reply, e.message, 409);
      if (e instanceof NameTaken) return bad(reply, `A ${kind} with that name exists`, 409);
      if (e instanceof InUse) return bad(reply, "This is still in use", 409);
      if (e instanceof NotFound) return bad(reply, "Not found", 404);
      throw e;
    }
  };
  const id = (req: { params: unknown }) => (req.params as { id: string }).id;
  const themeExists = async (themeId: string) => !!(await app.tv.theme(themeId));

  // ---- themes
  app.get("/api/tv/themes", { preHandler: requirePermission("content.manage") }, async () => {
    const [themes, classes] = await Promise.all([app.tv.themes(), app.tv.classes()]);
    return Promise.all(themes.map((t) => themeOut(app.tv, t, classes)));
  });

  app.post("/api/tv/themes", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
    const b = parse(themeCreate, req.body, reply); if (!b) return;
    return guard(reply, "theme", async () => reply.code(201).send(await themeOut(app.tv, await app.tv.createTheme(b.name, b.draft))));
  });

  app.put("/api/tv/themes/:id", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
    const b = parse(themeUpdate, req.body, reply); if (!b) return;
    return guard(reply, "theme", async () => themeOut(app.tv, await app.tv.updateTheme(id(req), b.version, { ...(b.name && { name: b.name }), ...(b.draft && { draft: b.draft }) })));
  });

  app.post("/api/tv/themes/:id/duplicate", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
    return guard(reply, "theme", async () => {
      const t = await app.tv.theme(id(req)); if (!t) return bad(reply, "Not found", 404);
      const n = await copyName((await app.tv.themes()).map((x) => x.name), t.name);
      return reply.code(201).send(await themeOut(app.tv, await app.tv.createTheme(n, t.draft, t.published)));
    });
  });

  app.post("/api/tv/themes/:id/publish", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
    const b = parse(versionBody, req.body, reply); if (!b) return;
    return guard(reply, "theme", async () => {
      const t = await app.tv.theme(id(req)); if (!t) return bad(reply, "Not found", 404);
      return themeOut(app.tv, await app.tv.updateTheme(t.id, b.version, { published: t.draft, publishedAt: new Date() }));
    });
  });

  app.post("/api/tv/themes/:id/discard", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
    const b = parse(versionBody, req.body, reply); if (!b) return;
    return guard(reply, "theme", async () => {
      const t = await app.tv.theme(id(req)); if (!t) return bad(reply, "Not found", 404);
      if (!t.published) return bad(reply, "Nothing published to go back to", 409);
      return themeOut(app.tv, await app.tv.updateTheme(t.id, b.version, { draft: t.published }));
    });
  });

  app.delete("/api/tv/themes/:id", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
    return guard(reply, "theme", async () => {
      const t = await app.tv.theme(id(req)); if (!t) return bad(reply, "Not found", 404);
      const users = (await app.tv.classes()).filter((c) => c.draft.themeId === t.id || c.published?.themeId === t.id).map((c) => c.name);
      if (users.length) return bad(reply, `This theme is used by ${users.join(", ")}`, 409);
      await app.tv.deleteTheme(t.id);
      return reply.code(204).send();
    });
  });

  // ---- classes
  app.get("/api/tv/classes", { preHandler: requirePermission("content.manage") }, async () => {
    const [classes, ctx] = await Promise.all([app.tv.classes(), classCtx(app.tv)]);
    return Promise.all(classes.map((c) => classOut(app.tv, c, ctx)));
  });

  app.post("/api/tv/classes", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
    const b = parse(classCreate, req.body, reply); if (!b) return;
    if (!(await themeExists(b.draft.themeId))) return bad(reply, "Pick a theme");
    return guard(reply, "class", async () => reply.code(201).send(await classOut(app.tv, await app.tv.createClass(b.name, b.draft))));
  });

  app.put("/api/tv/classes/:id", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
    const b = parse(classUpdate, req.body, reply); if (!b) return;
    if (b.draft && !(await themeExists(b.draft.themeId))) return bad(reply, "Pick a theme");
    return guard(reply, "class", async () => classOut(app.tv, await app.tv.updateClass(id(req), b.version, { ...(b.name && { name: b.name }), ...(b.draft && { draft: b.draft }) })));
  });

  app.post("/api/tv/classes/:id/duplicate", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
    return guard(reply, "class", async () => {
      const c = await app.tv.cls(id(req)); if (!c) return bad(reply, "Not found", 404);
      const n = await copyName((await app.tv.classes()).map((x) => x.name), c.name);
      return reply.code(201).send(await classOut(app.tv, await app.tv.createClass(n, c.draft, c.published)));
    });
  });

  app.post("/api/tv/classes/:id/publish", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
    const b = parse(versionBody, req.body, reply); if (!b) return;
    return guard(reply, "class", async () => {
      const c = await app.tv.cls(id(req)); if (!c) return bad(reply, "Not found", 404);
      if (!(await themeExists(c.draft.themeId))) return bad(reply, "Pick a theme");
      const { json, removed } = dropMissing(c.draft, await app.tv.contentIds());
      const row = await app.tv.updateClass(c.id, b.version, { published: json, publishedAt: new Date() });
      return { ...(await classOut(app.tv, row)), removed };
    });
  });

  app.post("/api/tv/classes/:id/discard", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
    const b = parse(versionBody, req.body, reply); if (!b) return;
    return guard(reply, "class", async () => {
      const c = await app.tv.cls(id(req)); if (!c) return bad(reply, "Not found", 404);
      if (!c.published) return bad(reply, "Nothing published to go back to", 409);
      return classOut(app.tv, await app.tv.updateClass(c.id, b.version, { draft: c.published }));
    });
  });

  app.delete("/api/tv/classes/:id", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
    return guard(reply, "class", async () => {
      const c = await app.tv.cls(id(req)); if (!c) return bad(reply, "Not found", 404);
      if (c.isDefault) return bad(reply, "This is the default class", 409);
      // Any room, active or not: the foreign key would refuse it anyway.
      const rooms = (await app.tv.rooms()).filter((r) => r.tvClassId === c.id).length;
      if (rooms) return bad(reply, `${rooms} rooms use this class`, 409);
      const tvs = (await app.tv.overrides()).filter((o) => o.tvClassId === c.id).length;
      if (tvs) return bad(reply, `${tvs} TVs use this class`, 409);
      await app.tv.deleteClass(c.id);
      return reply.code(204).send();
    });
  });

  app.put("/api/tv/classes/:id/default", { preHandler: requirePermission("content.manage") }, async (req, reply) => {
    return guard(reply, "class", async () => {
      const c = await app.tv.cls(id(req)); if (!c) return bad(reply, "Not found", 404);
      if (!c.published) return bad(reply, "Publish this class before making it the default", 409);
      await app.tv.setDefault(c.id);
      return reply.code(204).send();
    });
  });
}
