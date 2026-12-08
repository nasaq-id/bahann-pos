import { defineConfig, globalIgnores } from 'eslint/config'
import nextVitals from 'eslint-config-next/core-web-vitals'
import nextTs from 'eslint-config-next/typescript'

const eslintConfig = defineConfig([
  ...nextVitals,
  ...nextTs,
  {
    // Keep CI green while the repo is still migrating toward stricter React compiler rules.
    rules: {
      '@typescript-eslint/no-empty-object-type': 'warn',
      '@typescript-eslint/no-explicit-any': 'warn',
      'react/no-unescaped-entities': 'warn',
      'react-hooks/immutability': 'warn',
      'react-hooks/refs': 'warn',
      'react-hooks/set-state-in-effect': 'warn',
    },
  },
  {
    // UI contract (docs/UX_POLISH_PLAN_2026-12-06.md §3.3): colours through the tokens in globals.css, no 9–11px
    // text, no dark: classes. Content and first-run pages with their own design are left out: superadmin, about,
    // help, setup, the auth screens and the camera scanner overlay.
    files: ['src/app/(app)/**/*.tsx', 'src/components/**/*.tsx'],
    ignores: [
      'src/app/(app)/admin/**',
      'src/components/admin/**',
      'src/app/(app)/about/**',
      'src/app/(app)/help/**',
      'src/app/(app)/setup/**',
      'src/components/auth/**',
      'src/components/barcode/BarcodeScanner.tsx',
    ],
    rules: {
      'no-restricted-syntax': [
        'error',
        {
          selector:
            "JSXAttribute[name.name='className'] :matches(Literal[value=/\\[#[0-9A-Fa-f]{3,8}\\]|text-\\[(9|10|11)px\\]|(^|\\s)dark:/], TemplateElement[value.raw=/\\[#[0-9A-Fa-f]{3,8}\\]|text-\\[(9|10|11)px\\]|(^|\\s)dark:/])",
          message:
            'Use the colour tokens (bg-primary, text-fg, text-muted, border-border…) and text-xs or larger; no dark: classes.',
        },
      ],
    },
  },
  {
    files: ['**/*.js', '**/*.cjs'],
    rules: {
      '@typescript-eslint/no-require-imports': 'off',
    },
  },
  // Override default ignores of eslint-config-next.
  globalIgnores([
    // Default ignores of eslint-config-next:
    '.next/**',
    'out/**',
    'build/**',
    'coverage/**',
    'next-env.d.ts',
  ]),
])

export default eslintConfig
