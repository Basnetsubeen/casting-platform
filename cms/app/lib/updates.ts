export type UpdateStep = "idle" | "downloading" | "installing" | "waiting" | "restarting" | "checking" | "done" | "returned" | "refused" | "paired" | "unsupported";
/** What each step of a system update is called, on the hub and at the hotel. */
export const UPDATE_STEP: Record<UpdateStep, [label: string, style: string]> = {
  idle: ["Up to date", "status-online"], downloading: ["Downloading", "status-degraded"], installing: ["Installing", "status-degraded"], waiting: ["Restarts at night", "status-degraded"],
  restarting: ["Restarting", "status-degraded"], checking: ["Checking itself", "status-degraded"], done: ["Updated", "status-online"], returned: ["Went back", "status-offline"],
  refused: ["Refused the file", "status-offline"], paired: ["Needs a visit", "status-offline"], unsupported: ["Only by hand", "status-unknown"],
};
