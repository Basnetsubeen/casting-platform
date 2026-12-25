/** Talks to the browser about passkeys. The hub checks the answers (backend/src/passkeys.ts). */
const out = (b: ArrayBuffer) => btoa(String.fromCharCode(...new Uint8Array(b))).replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
const into = (s: string) => Uint8Array.from(atob(s.replace(/-/g, "+").replace(/_/g, "/")), (c) => c.charCodeAt(0));

export const passkeysWork = () => typeof window !== "undefined" && window.isSecureContext && !!window.PublicKeyCredential;

/** In words for the person. Null when they closed the browser's window themselves. */
export const passkeyProblem = (error: unknown): string | null => {
  const name = (error as { name?: string } | null)?.name;
  return name === "NotAllowedError" || name === "AbortError" ? null
    : name === "InvalidStateError" ? "This device already has a passkey for your account."
    : name === "SecurityError" ? "Passkeys need the hub's own web address. They don't work on an IP address."
    : "This browser couldn't use a passkey.";
};

export async function makePasskey(o: { challenge: string; user: { id: string; name: string; displayName: string }; have: string[] }) {
  const made = (await navigator.credentials.create({ publicKey: {
    challenge: into(o.challenge), rp: { name: "Hotel fleet" }, user: { ...o.user, id: new TextEncoder().encode(o.user.id) },
    pubKeyCredParams: [{ type: "public-key", alg: -7 }, { type: "public-key", alg: -257 }],
    excludeCredentials: o.have.map((id) => ({ type: "public-key", id: into(id) })),
    authenticatorSelection: { userVerification: "required", residentKey: "preferred" }, attestation: "none", timeout: 120_000,
  } })) as PublicKeyCredential;
  const r = made.response as AuthenticatorAttestationResponse, key = r.getPublicKey();
  if (!key) throw new Error("unsupported key");
  return { id: made.id, key: out(key), clientData: out(r.clientDataJSON), authData: out(r.getAuthenticatorData()) };
}

export async function usePasskey(o: { challenge: string; ids: string[] }) {
  const used = (await navigator.credentials.get({ publicKey: { challenge: into(o.challenge), allowCredentials: o.ids.map((id) => ({ type: "public-key", id: into(id) })), userVerification: "required", timeout: 120_000 } })) as PublicKeyCredential;
  const r = used.response as AuthenticatorAssertionResponse;
  return { id: used.id, clientData: out(r.clientDataJSON), authData: out(r.authenticatorData), signature: out(r.signature) };
}
