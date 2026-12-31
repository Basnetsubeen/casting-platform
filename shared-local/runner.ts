import { execFile } from "node:child_process";

export interface RunResult {
  code: number;
  stdout: Buffer;
  stderr: string;
  /** True when the process was killed for running past the timeout. */
  timedOut: boolean;
  /** True when the binary itself is missing (ENOENT). */
  missing: boolean;
}

export interface CommandRunner {
  run(cmd: string, args: string[], options?: { timeoutMs?: number }): Promise<RunResult>;
}

export class SystemCommandRunner implements CommandRunner {
  constructor(private readonly maxBuffer = 32 * 1024 * 1024) {}
  run(cmd: string, args: string[], options: { timeoutMs?: number } = {}): Promise<RunResult> {
    return new Promise((resolve) => {
      execFile(
        cmd,
        args,
        { encoding: "buffer", timeout: options.timeoutMs ?? 10_000, maxBuffer: this.maxBuffer },
        (error, stdout, stderr) => {
          const err = error as (NodeJS.ErrnoException & { killed?: boolean; code?: unknown }) | null;
          resolve({
            code: err ? (typeof err.code === "number" ? err.code : 1) : 0,
            stdout: stdout ?? Buffer.alloc(0),
            stderr: (stderr ?? Buffer.alloc(0)).toString("utf8"),
            timedOut: Boolean(err?.killed),
            missing: err?.code === "ENOENT",
          });
        },
      );
    });
  }
}

export function text(result: RunResult): string {
  return result.stdout.toString("utf8");
}
