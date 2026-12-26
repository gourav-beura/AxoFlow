// Lint rules for the worker (docs/engineering-rules.md, TypeScript).
import js from "@eslint/js";
import tseslint from "typescript-eslint";

export default tseslint.config(
  { ignores: ["node_modules/**", "test/**"] },
  { linterOptions: { reportUnusedDisableDirectives: "error" } },
  {
    files: ["src/**/*.ts"],
    extends: [js.configs.recommended, tseslint.configs.strictTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    rules: {
      // The worker makes no request of its own: it serves HTTP and drives the browser.
      "no-restricted-globals": ["error", "fetch", "EventSource", "XMLHttpRequest", "WebSocket"],
    },
  },
);
