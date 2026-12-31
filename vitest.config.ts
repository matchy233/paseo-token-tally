import { createRequire } from "node:module";
import { fileURLToPath } from "node:url";
import { configDefaults, defineConfig } from "vitest/config";

const require = createRequire(import.meta.url);

// React's test APIs require its development build.
process.env.NODE_ENV = "test";

export default defineConfig({
  resolve: {
    alias: [
      { find: /^react-native$/, replacement: require.resolve("react-native-web") },
      {
        find: "@getpaseo/plugin/client/ui",
        replacement: fileURLToPath(new URL("client/paseoUi.fixtures.tsx", import.meta.url)),
      },
    ],
  },
  test: {
    exclude: [...configDefaults.exclude, "e2e/**", "dist/**"],
  },
});
