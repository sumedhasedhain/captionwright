import js from '@eslint/js';
import tseslint from 'typescript-eslint';

const noHtml = 'Caption text is untrusted. Render it as text nodes only.';

export default tseslint.config(
  { ignores: ['dist', 'dist-cli', 'test-results', 'playwright-report'] },
  js.configs.recommended,
  ...tseslint.configs.strict,
  {
    files: ['**/*.ts', '**/*.tsx'],
    languageOptions: { parserOptions: { projectService: true } },
    rules: { '@typescript-eslint/no-floating-promises': 'error' },
  },
  {
    rules: {
      '@typescript-eslint/no-non-null-assertion': 'off',
      '@typescript-eslint/no-unused-vars': [
        'error',
        { argsIgnorePattern: '^_', varsIgnorePattern: '^_' },
      ],
      'no-restricted-properties': [
        'error',
        { property: 'innerHTML', message: noHtml },
        { property: 'outerHTML', message: noHtml },
        { property: 'insertAdjacentHTML', message: noHtml },
      ],
      'no-restricted-syntax': [
        'error',
        { selector: "JSXAttribute[name.name='dangerouslySetInnerHTML']", message: noHtml },
      ],
    },
  },
);
