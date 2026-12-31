import cloudflare from "@cloudflare/oxlint-config";

export default {
  extends: [cloudflare],
  options: { typeAware: true, reportUnusedDisableDirectives: "error" },
  env: { browser: true, builtin: true, es2024: true, node: true },
  // Bun 1.5 also checks non-promises in mixed arrays; it has no allowMixedPromiseArrays option.
  rules: { "@typescript-eslint/await-thenable": "error" },
  overrides: [
    {
      files: ["apps/web/src/**/*.{ts,tsx}"],
      rules: {
        "no-restricted-imports": ["error", {
          patterns: [{ regex: "^@(ui-sdk|base-ui)/", message: "Import widgets from @bangent/ui." }],
        }],
      },
    },
    {
      files: ["apps/web/src/{routes,chat,settings}/**/*.tsx"],
      rules: {
        "no-restricted-syntax": ["error", {
          selector: "JSXOpeningElement[name.name=/^(button|input|select|textarea|dialog)$/], JSXAttribute[name.name='role'][value.value=/^(menu|listbox|dialog)$/]",
          message: "Use the interactive widget from @bangent/ui instead.",
        }],
      },
    },
  ],
  ignorePatterns: ["**/node_modules/**", "apps/web/src/routeTree.gen.ts"],
};
