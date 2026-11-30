import { createRequire } from "node:module";
import { defineConfig } from "vitest/config";

const require = createRequire(import.meta.url);

// React's test APIs require its development build.
process.env.NODE_ENV = "test";

export default defineConfig({
  resolve: {
    alias: [{ find: /^react-native$/, replacement: require.resolve("react-native-web") }],
  },
});
