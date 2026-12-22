// Lint rules for the dashboard (docs/engineering-rules.md, TypeScript). The check script runs this on the app
// and, in its tests, on temporary copies of it.
import js from "@eslint/js";
import path from "node:path";
import boundaries from "eslint-plugin-boundaries";
import reactHooks from "eslint-plugin-react-hooks";
import tseslint from "typescript-eslint";

const NETWORK_GLOBALS = ["fetch", "EventSource", "XMLHttpRequest", "WebSocket"];
const NETWORK_MESSAGE = "The network is reached only from src/api (docs/engineering-rules.md).";

export default tseslint.config(
  // Build output and installed packages at the app root only; a folder named dist inside src/ is linted.
  { ignores: ["dist/**", "node_modules/**"] },
  { linterOptions: { reportUnusedDisableDirectives: "error" } },
  {
    files: ["src/**/*.{ts,tsx}"],
    extends: [js.configs.recommended, tseslint.configs.strictTypeChecked],
    languageOptions: {
      parserOptions: { projectService: true, tsconfigRootDir: import.meta.dirname },
    },
    plugins: { "react-hooks": reactHooks, boundaries },
    settings: {
      "boundaries/root-path": import.meta.dirname,
      // Every script file counts, whatever its extension, so an import of a file outside src/ is checked too: the
      // plugin skips targets it does not include. Only src/ is linted. The check refuses .js, .mts and the rest in
      // src/ itself, and these patterns stop them being imported from outside it.
      "boundaries/include": ["**/*.{ts,tsx,mts,cts,js,jsx,mjs,cjs}"],
      "import/resolver": { typescript: { project: path.join(import.meta.dirname, "tsconfig.json") } },
      "boundaries/elements": [
        { type: "app", pattern: "src/app" },
        // A feature is a folder under src/features. A file placed directly there matches no element.
        { type: "feature", pattern: "src/features/*/**", capture: ["featureName"] },
        { type: "components", pattern: "src/components" },
        { type: "api", pattern: "src/api" },
      ],
    },
    rules: {
      ...reactHooks.configs["recommended-latest"].rules,
      "no-restricted-globals": ["error", ...NETWORK_GLOBALS],
      // window.fetch, globalThis.fetch, new window.WebSocket and so on: any property with a network name.
      "no-restricted-properties": ["error", ...NETWORK_GLOBALS.map((property) => ({ property, message: NETWORK_MESSAGE }))],
      "boundaries/no-unknown-files": "error",
      // An import of a local file that no element covers, such as ../../lib/x.mts, is an error: that file is outside
      // the four folders and is not linted. Packages from node_modules are not local and are not checked here.
      "boundaries/no-unknown-dependencies": ["error", { require: "element" }],
      "boundaries/dependencies": [
        "error",
        {
          default: "disallow",
          policies: [
            { from: { element: { type: "app" } }, allow: { to: { element: { types: ["app", "feature", "components", "api"] } } } },
            { from: { element: { type: "feature" } }, allow: { to: { element: { types: ["components", "api"] } } } },
            {
              from: { element: { type: "feature" } },
              allow: { to: { element: { type: "feature", captured: { featureName: "{{ from.element.captured.featureName }}" } } } },
            },
            { from: { element: { type: "components" } }, allow: { to: { element: { types: ["components"] } } } },
            { from: { element: { type: "api" } }, allow: { to: { element: { types: ["api"] } } } },
          ],
        },
      ],
    },
  },
  {
    // The network is reached only from src/api (docs/engineering-rules.md).
    files: ["src/api/**/*.{ts,tsx}"],
    rules: { "no-restricted-globals": "off", "no-restricted-properties": "off" },
  },
);
