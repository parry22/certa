import js from "@eslint/js";
import tseslint from "typescript-eslint";

/** Shared flat config for every WeaveOS package. */
export default tseslint.config(
  { ignores: ["dist/**", ".next/**", "coverage/**", "**/generated/**", "next-env.d.ts"] },
  js.configs.recommended,
  ...tseslint.configs.recommended,
  {
    rules: {
      "@typescript-eslint/no-unused-vars": ["error", { argsIgnorePattern: "^_" }],
      // Money must never pass through floating point. Use @certa/money.
      "no-restricted-globals": [
        "error",
        { name: "parseFloat", message: "Use @certa/money for amounts and rates." },
      ],
    },
  },
);
