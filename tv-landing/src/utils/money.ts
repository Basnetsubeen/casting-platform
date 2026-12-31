import { tag } from "../i18n";

export function inCurrency(currency: string, currencyDisplay: 'code' | 'symbol' = 'symbol') {
  return (cents: number, code = currency) =>
    new Intl.NumberFormat(tag(), { style: "currency", currency: code, currencyDisplay }).format(cents / 100);
}
