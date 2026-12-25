export type Item = {
  id: string; source: string; product: Product; title: string; detail: string; at: number; level: "critical" | "warning"; facts: { label: string; value: string }[];
  choices: { id: string; label: string; does: string; danger?: boolean }[]; settled?: { by: string; at: number; note: string };
};
export type Product = "security" | "gateway" | "casting" | "iptv" | "staff";
export type Past = { id: string; at: number; by: string; product: Product; title: string; decision: string; note: string };
export type Review = { items: Item[]; past: Past[]; missing: string[] };
export const PRODUCT: Record<Product, string> = { security: "Security", gateway: "Gateway", casting: "Casting", iptv: "IPTV", staff: "Staff sign-in" };
