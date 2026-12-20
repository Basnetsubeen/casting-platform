import { z } from "zod";
import type { Prisma, PrismaClient } from "@prisma/client";

export const castProgramKey = "casting:program";
export const castProgram = z
  .object({
    heading: z.string().trim().min(1).max(36),
    format: z.enum(["banner", "cinema"]),
    slides: z
      .array(
        z
          .object({
            type: z.enum(["VIDEO", "IMAGE"]),
            url: z
              .string()
              .trim()
              .max(2048)
              .refine((s) => {
                if (/^\/media\/files\/[a-zA-Z0-9_-]{1,128}$/.test(s)) return true;
                try {
                  const u = new URL(s);
                  return u.protocol === "https:" && !u.username && !u.password;
                } catch {
                  return false;
                }
              }, "Choose an upload or a secure HTTPS link"),
            seconds: z.number().int().min(4).max(180),
          })
          .strict(),
      )
      .max(16),
  })
  .strict();

export async function readCastProgram(db: PrismaClient | Prisma.TransactionClient) {
  const saved = await db.siteConfig.findUnique({ where: { id: castProgramKey } });
  const result = castProgram.safeParse(saved?.payload);
  return result.success ? result.data : { heading: "Cast to this TV", format: "banner", slides: [] };
}
