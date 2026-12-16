import { createRequire } from "node:module";
import { configDefaults, defineConfig } from "vitest/config";

const require = createRequire(import.meta.url);

// React's test APIs require its development build.
process.env.NODE_ENV = "test";

export default defineConfig({
  resolve: {
    alias: [{ find: /^react-native$/, replacement: require.resolve("react-native-web") }],
  },
  test: {
    exclude: [...configDefaults.exclude, "e2e/**"],
    setupFiles: ["./client/testing/englishTranslations.ts"],
  },
});
