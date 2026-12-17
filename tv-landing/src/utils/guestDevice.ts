// LAN pages may lack randomUUID and private browsing may deny local storage.
let ephemeral: string | undefined;
export function getOrCreateGuestDeviceId(): string {
  try {
    const stored = window.localStorage.getItem("guestDeviceId");
    if (stored) return stored;
  } catch { /* use this page's ID */ }
  ephemeral ??= crypto.randomUUID?.() ?? Array.from(crypto.getRandomValues(new Uint8Array(16)),
    byte => byte.toString(16).padStart(2, "0")).join("");
  try { window.localStorage.setItem("guestDeviceId", ephemeral); } catch { /* memory only */ }
  return ephemeral;
}
