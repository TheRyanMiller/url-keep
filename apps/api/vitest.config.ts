import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    environment: "node",
    // Password hashing and library exports can take over 10s on GitHub's shared Intel Macs.
    ...(process.env.RUNNER_OS === "macOS" && process.env.RUNNER_ARCH === "X64" && {
      testTimeout: 20_000,
    }),
  },
});
