// Feed a unique first-boot passphrase from a secret manager over a pipe.
import { hashPassword } from "./passwords.js";

if (process.stdin.isTTY) throw Error("Pipe one password on stdin. Do not put passwords in command arguments.");
process.stdin.setEncoding("utf8");
let input = "";
for await (const chunk of process.stdin) {
  input += chunk;
  if (input.length > 130) throw Error("Password too long.");
}
const password = input.replace(/\r?\n$/, "");
if (password.trim().length < 15 || password.length > 128 || /[\x00\r\n]/.test(password)) {
  throw Error("Provide one password with 15 to 128 characters.");
}
const [, salt, hash] = (await hashPassword(password)).split("$");
process.stdout.write("ADMIN_SCRYPT=" + salt + ":" + hash + "\n");
