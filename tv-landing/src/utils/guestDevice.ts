export function getOrCreateGuestDeviceId(): string {
  const cached = window.localStorage.getItem("guestDeviceId");
  if (cached) return cached;
  const newId = crypto.randomUUID();
  window.localStorage.setItem("guestDeviceId", newId);
  return newId;
}
