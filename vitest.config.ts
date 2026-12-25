import { defineConfig } from "vitest/config";

export default defineConfig({
  // Node, because the package has to work without a browser. The one module that
  // uses a canvas when there is one asks for jsdom in its own test file.
  test: { globals: true },
});
