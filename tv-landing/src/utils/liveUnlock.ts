// Memory only: leaving Live TV or restarting the TV asks for the PIN again.
let token = "";
export const setUnlock = (value: string) => { token = value; };
export const unlockHeader = (): Record<string, string> => (token ? { "X-Live-Unlock": token } : {});
