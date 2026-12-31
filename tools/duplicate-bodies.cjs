// Run from the project root after installing backend dependencies.
const ts = require("../backend/node_modules/typescript");
const fs = require("node:fs");
const { execFileSync } = require("node:child_process");
const paths = execFileSync("git", ["ls-files", "-z", "--", "*.ts", "*.tsx"], { encoding: "utf8" }).split("\0");
const groups = new Map();
const printer = ts.createPrinter({ removeComments: true });
for (const file of paths) {
  if (!file || fs.lstatSync(file).isSymbolicLink() || /(?:^|\/)(?:__tests__|test|tests|vendor|generated|dist|node_modules)\/|\.(?:test|spec|d)\.tsx?$/.test(file)) continue;
  const source = ts.createSourceFile(file, fs.readFileSync(file, "utf8"), ts.ScriptTarget.Latest, true);
  function visit(node) {
    const callable = ts.isFunctionDeclaration(node) || ts.isMethodDeclaration(node)
      || (ts.isVariableDeclaration(node) && node.initializer && (ts.isArrowFunction(node.initializer) || ts.isFunctionExpression(node.initializer)));
    const body = ts.isClassDeclaration(node) ? node : callable && (node.body || node.initializer?.body);
    if (node.name && body) {
      const key = printer.printNode(ts.EmitHint.Unspecified, body, source);
      if (key.length >= 65) {
        const locations = groups.get(key) ?? [];
        locations.push(file + ":" + (source.getLineAndCharacterOfPosition(node.getStart()).line + 1) + " " + node.name.getText(source));
        groups.set(key, locations);
      }
    }
    ts.forEachChild(node, visit);
  }
  visit(source);
}
const repeated = [...groups].filter(([, sites]) => sites.length > 1).sort(([a], [b]) => b.length - a.length);
for (const [key, sites] of repeated) console.log(key.length, sites.join(" | "));
console.error(repeated.length + " repeated bodies. Review dependencies and boundaries before merging.");
