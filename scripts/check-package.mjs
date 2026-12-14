import { readFileSync } from "node:fs";
import { execFileSync } from "node:child_process";
import { basename } from "node:path";

const manifest = JSON.parse(readFileSync("package.json", "utf8"));
const targets = (value) =>
  typeof value === "string" ? [value] : Object.values(value ?? {}).flatMap(targets);
const npmCli = process.env.npm_execpath;
const useNpmCli = typeof npmCli === "string" && basename(npmCli) === "npm-cli.js";
const packArgs = ["pack", "--ignore-scripts", "--dry-run", "--json"];
const packed = JSON.parse(
  execFileSync(useNpmCli ? process.execPath : "npm", useNpmCli ? [npmCli, ...packArgs] : packArgs, { encoding: "utf8" }),
);
const files = new Set(packed[0].files.map((file) => file.path));
for (const target of targets(manifest.exports)) {
  if (target.startsWith("./") && !files.has(target.slice(2)))
    throw new Error("PACKAGE_EXPORT_MISSING: " + target);
}
console.log("Package exports verified: " + manifest.name);
