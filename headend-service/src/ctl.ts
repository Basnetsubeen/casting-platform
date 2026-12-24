import { execFile } from "node:child_process";
export type Asked = { code: number; text: string };
export type Identity = { uid: number; gid: number } | undefined;

/** Sends one command to a running engine and keeps its exit code, which carries meaning for card menus. */
export const ctl = (as: Identity) => (socket: string, ...command: string[]): Promise<Asked> => new Promise((done) => {
  execFile("dvblastctl", ["-r", socket, "-t", "3", "-x", "xml", ...command], { timeout: 5_000, maxBuffer: 16 * 1024 * 1024, ...as },
    (e, stdout) => done({ code: e ? (typeof e.code === "number" ? e.code : -1) : 0, text: String(stdout) }));
});
