import type { CommandRunner, RunResult } from "../src/runner.js";

/** Records every command; answers can be scripted per command prefix. */
export class FakeRunner implements CommandRunner {
  calls: string[] = [];
  failOn: ((cmd: string) => boolean) | null = null;
  answers: { prefix: string; stdout: string }[] = [];

  async run(cmd: string, args: string[]): Promise<RunResult> {
    const line = [cmd, ...args].join(" ");
    this.calls.push(line);
    const failed = this.failOn?.(line) ?? false;
    const answer = this.answers.find((a) => line.startsWith(a.prefix));
    return {
      code: failed ? 1 : 0,
      stdout: Buffer.from(answer?.stdout ?? ""),
      stderr: failed ? "failed" : "",
      timedOut: false,
      missing: false,
    };
  }

  take(): string[] {
    const out = this.calls;
    this.calls = [];
    return out;
  }
}
