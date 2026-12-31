import type { ExpressBill } from "@prisma/client";
import { z } from "zod";

const session = z.object({
  id: z.string().regex(/^cs_test_[A-Za-z0-9]+$/),
  livemode: z.literal(false),
  mode: z.literal("payment"),
  client_reference_id: z.string(),
  amount_total: z.number().int(),
  currency: z.string(),
  status: z.enum(["open", "expired", "complete"]),
  payment_status: z.enum(["unpaid", "paid", "no_payment_required"]),
  payment_intent: z.string().nullable(),
  customer_details: z.object({ email: z.string().nullish() }).nullish(),
  expires_at: z.number().int(),
  url: z.string().nullish(),
});

export type CheckoutProvider = (bill: ExpressBill, expire: boolean) => Promise<unknown>;

// Only use provider responses from the server connection. No client callback can settle a bill.
export function verifySession(bill: ExpressBill, response: unknown) {
  const s = session.parse(response);
  if ((bill.sessionId && bill.sessionId !== s.id) || s.client_reference_id !== bill.id ||
      s.currency !== bill.currency.toLowerCase() || s.amount_total !== bill.amountCents ||
      s.expires_at !== expiry(bill)) throw new Error("Unexpected Checkout session");
  if (s.status === "open") {
    const url = new URL(s.url ?? "");
    if (url.origin !== "https://checkout.stripe.com" || url.username || url.password ||
        url.pathname !== "/c/pay/" + s.id || s.payment_status !== "unpaid")
      throw new Error("Unexpected payment link");
  }
  return s;
}

// Stable across retries, including a process crash after creation and before the local write.
const expiry = (bill: ExpressBill) => Math.floor(bill.createdAt.getTime() / 1000) + 2400;

export function testCheckout(key = process.env.STRIPE_TEST_SECRET, success = process.env.STRIPE_SUCCESS_URL,
                             request = fetch): CheckoutProvider | null {
  if (!key || !/^(sk|rk)_test_[a-zA-Z0-9]+$/.test(key) || !success || !URL.canParse(success)) return null;
  const destination = new URL(success);
  if (destination.protocol !== "https:" || destination.username || destination.password) return null;
  return async (bill, expire) => {
    const create = !bill.sessionId;
    const params = new URLSearchParams({
      mode: "payment",
      success_url: success,
      client_reference_id: bill.id,
      expires_at: String(expiry(bill)),
      "line_items[0][quantity]": "1",
      "line_items[0][price_data][currency]": bill.currency.toLowerCase(),
      "line_items[0][price_data][unit_amount]": String(bill.amountCents),
      "line_items[0][price_data][product_data][name]": "Hotel stay · final balance",
    });
    // Stripe filters the hotel's enabled methods by buyer, amount, currency and device.
    const path = create ? "" : "/" + encodeURIComponent(bill.sessionId!) + (expire ? "/expire" : "");
    const response = await request("https://api.stripe.com/v1/checkout/sessions" + path, {
      method: create || expire ? "POST" : "GET",
      headers: { Authorization: "Bearer " + key, ...(create && { "Idempotency-Key": "express-" + bill.id }) },
      body: create ? params : expire ? new URLSearchParams() : undefined, redirect: "error", signal: AbortSignal.timeout(5000),
    });
    if (!response.ok) throw new Error("Stripe request failed");
    return response.json();
  };
}
