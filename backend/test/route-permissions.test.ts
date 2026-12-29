import { readFileSync, readdirSync } from "node:fs";
import path from "node:path";
import { describe, expect, it } from "vitest";

const SRC = path.resolve(__dirname, "../src");

/** `METHOD /url` → permission for every route in a file that names a requirePermission guard. */
function guardedRoutes(source: string): Record<string, string> {
  const out: Record<string, string> = {};
  const re = /app\.(get|post|put|patch|delete)\(\s*"([^"]+)",\s*\{\s*preHandler:\s*requirePermission\("([a-z.]+)"\)/g;
  for (const m of source.matchAll(re)) out[`${m[1].toUpperCase()} ${m[2]}`] = m[3];
  return out;
}

const EXPECTED: Record<string, string> = {
  "POST /api/rooms": "guests.manage",
  "GET /api/rooms": "guests.manage",
  "PUT /api/rooms/:roomNumber/guest": "guests.manage",
  "POST /api/rooms/:roomNumber/end-session": "guests.manage",
  "GET /api/ops/casting-insights": "system.view",
  "GET /api/ops/protection": "network.manage",
  "POST /api/ops/protection/unblock": "network.manage",
  "GET /api/security": "network.manage",
  "GET /api/security/explore": "network.manage",
  "GET /api/security/rating": "network.manage",
  "GET /api/ops/timeline": "system.view",
  "GET /api/appliance": "network.manage",
  "POST /api/appliance/locate": "network.manage",
  "POST /api/appliance/test": "network.manage",
  "POST /api/appliance/update": "network.manage",
  "PUT /api/appliance/pin": "network.manage",
  "PUT /api/security/policy": "network.manage",
  "GET /api/security/incidents": "network.manage",
  "PUT /api/security/incidents/:id": "network.manage",
  "DELETE /api/security/held/:name": "network.manage",
  "GET /api/security/habits": "network.manage",
  "DELETE /api/security/habits/:mac": "network.manage",
  "POST /api/security/rules/update": "network.manage",
  "GET /api/security/traffic": "network.manage",
  "GET /api/security/signatures": "network.manage",
  "GET /api/security/certificate": "network.manage",
  "POST /api/security/certificate": "network.manage",
  "GET /api/security/approvals": "network.manage",
  "DELETE /api/security/approvals/:id": "network.manage",
  "DELETE /api/security/banned/:ip": "network.manage",
  "POST /api/security/isolate": "network.manage",
  "DELETE /api/security/isolate/:mac": "network.manage",
  "GET /api/ops/active-sessions": "system.view",
  "GET /api/ops/system-info": "system.view",
  "GET /api/ops/backups": "backups.manage",
  "POST /api/ops/backups/:id/verify": "backups.manage",
  "POST /api/ops/backups": "backups.manage",
  "GET /api/ops/tablets": "guests.manage",
  "POST /api/ops/tablets/:room/code": "tablets.manage",
  "DELETE /api/ops/tablets/:room": "tablets.manage",
  "DELETE /api/ops/tablets/:room/expected": "tablets.manage",
  "POST /api/ops/tablets/expected": "tablets.manage",
  "POST /api/ops/tablets/setup-key": "tablets.manage",
  "POST /api/ops/room-requests/:id/complete": "guests.manage",
  "GET /api/ops/backup-status": "system.view",
  "GET /api/admin/site-config": "config.manage",
  "GET /api/local-info/settings": "config.manage",
  "PUT /api/local-info/settings": "config.manage",
  "GET /api/local-info/airports": "config.manage",
  "POST /api/local-info/refresh": "config.manage",
  "PUT /api/admin/site-config": "config.manage",
  "PUT /api/landing-page": "content.manage",
  "POST /api/landing-page/instructions": "content.manage",
  "PUT /api/landing-page/instructions/:id": "content.manage",
  "DELETE /api/landing-page/instructions/:id": "content.manage",
  "GET /api/menus/currency": "content.manage",
  "POST /api/menus": "content.manage",
  "PUT /api/menus/:id": "content.manage",
  "DELETE /api/menus/:id": "content.manage",
  "POST /api/menus/:menuId/items": "content.manage",
  "PUT /api/menus/items/:itemId": "content.manage",
  "DELETE /api/menus/items/:itemId": "content.manage",
  "GET /api/admin/announcements": "content.manage",
  "POST /api/admin/announcement-series": "content.manage",
  "POST /api/announcements": "content.manage",
  "PUT /api/announcements/:id": "content.manage",
  "DELETE /api/announcements/:id": "content.manage",
  "POST /api/services": "content.manage",
  "PUT /api/services/:id": "content.manage",
  "DELETE /api/services/:id": "content.manage",
  "POST /api/pages": "content.manage",
  "GET /api/admin/pages": "content.manage",
  "GET /api/admin/menus": "content.manage",
  "PUT /api/pages/:id": "content.manage",
  "DELETE /api/pages/:id": "content.manage",
  "POST /api/schedules": "content.manage",
  "PUT /api/schedules/:id": "content.manage",
  "DELETE /api/schedules/:id": "content.manage",
  "POST /api/media": "content.manage",
  "PUT /api/media/:id": "content.manage",
  "DELETE /api/media/:id": "content.manage",
  "GET /api/pms/config": "config.manage",
  "PUT /api/pms/config": "config.manage",
  "POST /api/pms/test": "config.manage",
  "POST /api/pms/resync": "config.manage",
  "POST /api/pms/webhook/token": "config.manage",
  "GET /api/pms/status": "system.view",
  "GET /api/pms/events": "system.view",
  "GET /api/tv/themes": "content.manage",
  "POST /api/tv/themes": "content.manage",
  "PUT /api/tv/themes/:id": "content.manage",
  "POST /api/tv/themes/:id/duplicate": "content.manage",
  "POST /api/tv/themes/:id/publish": "content.manage",
  "POST /api/tv/themes/:id/discard": "content.manage",
  "DELETE /api/tv/themes/:id": "content.manage",
  "GET /api/tv/classes": "content.manage",
  "POST /api/tv/classes": "content.manage",
  "PUT /api/tv/classes/:id": "content.manage",
  "POST /api/tv/classes/:id/duplicate": "content.manage",
  "POST /api/tv/classes/:id/publish": "content.manage",
  "POST /api/tv/classes/:id/discard": "content.manage",
  "DELETE /api/tv/classes/:id": "content.manage",
  "PUT /api/tv/classes/:id/default": "content.manage",
  "GET /api/tv/preview": "content.manage",
  "GET /api/tv/assignments": "content.manage",
  "PUT /api/tv/assignments/rooms": "content.manage",
  "PUT /api/tv/assignments/tvs/:deviceId": "content.manage",
  "POST /api/library/uploads": "content.manage",
  "GET /api/library/uploads": "content.manage",
  "GET /api/library/uploads/:id": "content.manage",
  "PUT /api/library/uploads/:id": "content.manage",
  "POST /api/library/uploads/:id/finish": "content.manage",
  "DELETE /api/library/uploads/:id": "content.manage",
  "GET /api/library": "content.manage",
  "PATCH /api/library/items/:id": "content.manage",
  "DELETE /api/library/items/:id": "content.manage",
  "POST /api/library/playlists": "content.manage",
  "PUT /api/library/playlists/:id": "content.manage",
  "DELETE /api/library/playlists/:id": "content.manage",
};

describe("console route permissions", () => {
  it("guards every protected route with the permission the spec assigns", () => {
    const source = ["index.ts", "announcements.ts", "rating.ts", "traffic-history.ts", "events.ts", "shield.ts", "security-routes.ts", "appliance-routes.ts", "casting-insights.ts", "tablets.ts", "backup-status.ts", "pms/routes.ts", "tv/routes.ts", "local-info/routes.ts", "media/routes.ts"].map((f) => readFileSync(path.join(SRC, f), "utf8")).join("\n");
    expect(guardedRoutes(source)).toEqual(EXPECTED);
  });

  it("no longer uses the old admin-only guard anywhere", () => {
    for (const file of readdirSync(SRC, { recursive: true }).map(String).filter((f) => f.endsWith(".ts"))) {
      expect(readFileSync(path.join(SRC, file), "utf8"), file).not.toMatch(/verifyAdmin|AdminJwtPayload/);
    }
  });
});
