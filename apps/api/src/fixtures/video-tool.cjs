// A real child process for the download tests. Each job has its own fixture directory.
const { spawn } = require("node:child_process");
const { copyFileSync, readFileSync, writeFileSync } = require("node:fs");
const { join } = require("node:path");

const args = process.argv.slice(2);
if (["--version", "-version"].includes(args[0])) {
  console.log("tool 1.0");
  return;
}
const here = (name) => join(__dirname, name);
const output = (name) => join(args[args.indexOf("-P") + 1], name);
writeFileSync(here("args"), args.join("\n"));
const mode = readFileSync(here("mode"), "utf8");
const size = readFileSync(here("media")).length;
switch (mode) {
  case "ok":
  case "approximate":
    console.log(mode === "ok" ? size : size - 0.4);
    writeFileSync(output("media.f140.m4a"), "track");
    copyFileSync(here("media"), output("media.mp4"));
    break;
  case "announced":
    console.log(5000);
    setTimeout(() => {}, 30000);
    break;
  case "skipped":
    break;
  case "broken":
    console.log("NA");
    writeFileSync(output("media.f137.mp4"), "track");
    process.exitCode = 1;
    break;
  case "text":
    console.log("NA");
    writeFileSync(output("media.mp4"), "not a video at all");
    break;
  case "growing":
    console.log("NA");
    writeFileSync(output("media.f137.mp4"), Buffer.alloc(400));
    setTimeout(() => {}, 30000);
    break;
  case "merging": {
    console.log("NA");
    const child = spawn(process.execPath, ["-e", "setTimeout(() => {}, 30000)"]);
    writeFileSync(here("child"), String(child.pid));
    break;
  }
  default:
    throw new Error("Unknown fixture mode");
}
