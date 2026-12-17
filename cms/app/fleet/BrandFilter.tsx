export type Brand = { brand: string | null; count: number };

// Empty selection means all hotels. Prefix values so a brand can have any name.
export const brandParams = (value: string): Record<string, string> =>
  value ? { brand: value.slice(1) } : {};
export const brandTitle = (value: string) => value.slice(1) || "Unassigned";

export function BrandFilter({ brands = [], value, change }: {
  brands?: Brand[];
  value: string;
  change: (value: string) => void;
}) {
  const options = brands.map(({ brand, count }) => ({
    key: ":" + (brand ?? ""),
    label: (brand ?? "Unassigned") + " (" + count.toLocaleString() + ")",
  }));
  // Keep a removed brand clearable after its last property is reassigned.
  return (
    <select className="fl-brand-select" aria-label="Hotel brand" value={value}
      onChange={e => change(e.target.value)}>
      <option value="">All brands</option>
      {value && !options.some(o => o.key === value) && (
        <option value={value}>{brandTitle(value)}</option>
      )}
      {options.map(o => <option key={o.key} value={o.key}>{o.label}</option>)}
    </select>
  );
}
