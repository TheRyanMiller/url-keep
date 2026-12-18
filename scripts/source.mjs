// Fail before loading TypeScript or SQLite so a new checkout gives an actionable message.
const [major, minor] = process.versions.node.split(".").map(Number);
if (!(major === 24 && minor >= 15) && major < 26) {
  console.error(`URL Keep needs Node 24.15+ (24.x) or 26+. You have ${process.version}.`);
  console.error("With nvm, run nvm install in the project root, then npm ci.");
  process.exit(1);
}

try {
  await import("tsx");
} catch (error) {
  if (error.code !== "ERR_MODULE_NOT_FOUND") throw error;
  console.error("Missing dependencies. Run npm ci in the project root, then try again.");
  process.exit(1);
}
