import { z } from "zod";

export const instructionSchema = z.object({
  stepNumber: z.number(),
  title: z.string(),
  description: z.string(),
  // The CMS sends `null` (not omission) to clear this field — see
  // cms/app/LandingEditor.tsx's `e.target.value || null`.
  iconType: z.string().optional().nullable(),
  sortOrder: z.number().optional(),
  isEnabled: z.boolean().optional(),
});
