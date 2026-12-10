// Start a release: node tools/release.mjs 0.2.0   (or: npm run release -- 0.2.0)
//
// Sets the version everywhere it's recorded, commits, and tags v0.2.0.
// Pushing the tag (the command is printed at the end) makes GitHub build and
// sign the installer and publish the release (.github/workflows/release.yml).
// Running copies of 2ndScreen then see it within a few hours and show the
// "Update & restart" banner.

import { readFileSync, writeFileSync } from "node:fs";
import { execFileSync } from "node:child_process";

const v = process.argv[2]?.replace(/^v/, "");
if (!/^\d+\.\d+\.\d+$/.test(v ?? "")) {
  console.error("Usage: npm run release -- <version>   e.g. npm run release -- 0.2.0");
  process.exit(1);
}
const git = (...args) => execFileSync("git", args, { encoding: "utf8" }).trim();
if (git("status", "--porcelain")) {
  console.error("Commit or stash your changes first; the release commit should only bump the version.");
  process.exit(1);
}
const conf = JSON.parse(readFileSync("src-tauri/tauri.conf.json", "utf8"));
const newer = (a, b) => { const [x, y] = [a, b].map((s) => s.split(".").map(Number)); for (let i = 0; i < 3; i++) if (x[i] !== y[i]) return x[i] > y[i]; return false; };
if (!newer(v, conf.version)) {
  console.error(`${v} isn't newer than the current version ${conf.version}. Updates only go to higher versions.`);
  process.exit(1);
}
if (!conf.plugins?.updater?.pubkey) {
  console.error("tauri.conf.json has no updater public key yet. See README → Releasing updates.");
  process.exit(1);
}

const edit = (file, fn) => {
  const before = readFileSync(file, "utf8");
  const after = fn(before);
  if (after === before) throw new Error(`Couldn't find the version in ${file}`);
  writeFileSync(file, after);
};
edit("src-tauri/tauri.conf.json", (s) => s.replace(/("version":\s*")[^"]+(")/, `$1${v}$2`));
edit("package.json", (s) => s.replace(/("version":\s*")[^"]+(")/, `$1${v}$2`));
edit("package-lock.json", (s) => s.replace(/("name": "2ndscreen",\s*"version": ")[^"]+(")/g, `$1${v}$2`));
edit("src-tauri/Cargo.toml", (s) => s.replace(/^version = "[^"]+"/m, `version = "${v}"`));
edit("src-tauri/Cargo.lock", (s) => s.replace(/(name = "second-screen"\r?\nversion = ")[^"]+(")/, `$1${v}$2`));

git("add", "src-tauri/tauri.conf.json", "package.json", "package-lock.json", "src-tauri/Cargo.toml", "src-tauri/Cargo.lock");
git("commit", "-m", `Release v${v}`);
git("tag", `v${v}`);
console.log(`Tagged v${v}. Publish it with:\n\n  git push origin HEAD v${v}\n`);
