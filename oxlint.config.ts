import cloudflare from "@cloudflare/oxlint-config";

export default {
  extends: [cloudflare],
  options: { typeAware: true, reportUnusedDisableDirectives: "error" },
  env: { browser: true, builtin: true, es2024: true, node: true },
  // Bun 1.5 also checks non-promises in mixed arrays; it has no allowMixedPromiseArrays option.
  rules: { "@typescript-eslint/await-thenable": "error" },
  ignorePatterns: ["**/node_modules/**", "apps/web/src/routeTree.gen.ts"],
};
