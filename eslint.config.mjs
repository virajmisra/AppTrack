import { defineConfig, globalIgnores } from "eslint/config";
import nextVitals from "eslint-config-next/core-web-vitals";
import nextTs from "eslint-config-next/typescript";

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    ".next/**",
    "out/**",
    "build/**",
    "next-env.d.ts",
    // Worktrees under .claude/ are full repo copies, each with its own build
    // output. The ".next/**" pattern above only matches the top-level one, and
    // flat config does not read .gitignore, so without this every worktree's
    // compiled chunks get linted — tens of thousands of phantom problems that
    // bury the real ones in src/.
    ".claude/worktrees/**",
    // Supabase Edge Functions run on Deno, with its own globals and type checker.
    "supabase/functions/**",
  ]),
]);

export default eslintConfig;
