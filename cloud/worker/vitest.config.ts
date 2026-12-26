import { defineConfig } from "vitest/config";

export default defineConfig({
  test: {
    alias: {
      "cloudflare:workers": new URL("./tests/cloudflare-workers-mock.ts", import.meta.url).pathname,
    },
  },
});
