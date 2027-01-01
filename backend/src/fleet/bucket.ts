import { createHash, createHmac } from "node:crypto";

/** An S3 bucket, or another store that speaks the same language. `url` ends with the bucket. */
export type Bucket = { url: string; region: string; key: string; secret: string };

const hmac = (key: string | Buffer, text: string) => createHmac("sha256", key).update(text).digest();
const plain = (text: string) => encodeURIComponent(text).replace(/[!'()*]/g, (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase());

/** A link that allows one action on one object until it expires. Whoever holds it needs no key.
 *  AWS Signature Version 4, with the signature in the address. */
export function link(bucket: Bucket, method: string, object: string, query: Record<string, string> = {}, seconds = 3600, now = new Date()) {
  const url = new URL(bucket.url), stamp = now.toISOString().replace(/[-:]|\.\d{3}/g, ""), day = stamp.slice(0, 8);
  const scope = `${day}/${bucket.region}/s3/aws4_request`, path = url.pathname.replace(/\/$/, "") + "/" + object.split("/").map(plain).join("/");
  const all = { ...query, "X-Amz-Algorithm": "AWS4-HMAC-SHA256", "X-Amz-Credential": `${bucket.key}/${scope}`, "X-Amz-Date": stamp, "X-Amz-Expires": String(seconds), "X-Amz-SignedHeaders": "host" };
  const search = Object.entries(all).map(([k, v]) => plain(k) + "=" + plain(v)).sort().join("&");
  const request = [method, path, search, "host:" + url.host, "", "host", "UNSIGNED-PAYLOAD"].join("\n");
  const toSign = ["AWS4-HMAC-SHA256", stamp, scope, createHash("sha256").update(request).digest("hex")].join("\n");
  const key = [day, bucket.region, "s3", "aws4_request"].reduce<string | Buffer>(hmac, "AWS4" + bucket.secret);
  return `${url.origin}${path}?${search}&X-Amz-Signature=${hmac(key, toSign).toString("hex")}`;
}

/** One request from the hub itself. The address holds a signature, so it never reaches an error or a log. */
export async function ask(bucket: Bucket, method: string, object: string, query: Record<string, string> = {}, body?: string) {
  const answer = await fetch(link(bucket, method, object, query, 300), { method, body, redirect: "error", signal: AbortSignal.timeout(60_000) })
    .catch(() => { throw Error("The backup bucket did not answer."); });
  return { status: answer.status, size: Number(answer.headers.get("content-length")), text: await answer.text() };
}
