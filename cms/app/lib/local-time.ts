/** Browser-local timestamps and wall-clock schedule fields across Controller and Fleet. */
export const localDateTime = (at: number | string) => new Date(at).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
export const localTime = (at: number | string) => new Date(at).toLocaleTimeString(undefined, { hour: "2-digit", minute: "2-digit" });
const pad = (n: number) => String(n).padStart(2, "0");
export const localDay = (d: Date) => [d.getFullYear(), pad(d.getMonth() + 1), pad(d.getDate())].join("-");
export const clock = (m: number) => pad(Math.floor(m / 60)) + ":" + pad(m % 60);
export function minute(value: string) {
  const [h, m] = value.split(":").map(Number);
  return (h || 0) * 60 + (m || 0);
}
