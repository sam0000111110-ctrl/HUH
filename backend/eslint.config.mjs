// Backend linting. The point is to catch broken code, not to argue about style:
// every rule here is one that found a real defect in this tree or that guards a
// defect class the test suite cannot see (a name that does not resolve only
// throws on the code path that reads it, and nothing exercises `node src/server.js`
// past the HTTP 200 the container check waits for).
import js from '@eslint/js';

export default [
  { ignores: ['node_modules/**', 'data/**', 'coverage/**'] },
  js.configs.recommended,
  {
    files: ['**/*.js', '**/*.mjs'],
    languageOptions: {
      ecmaVersion: 2024,
      sourceType: 'module',
      globals: {
        console: 'readonly', process: 'readonly', Buffer: 'readonly', URL: 'readonly',
        URLSearchParams: 'readonly', TextEncoder: 'readonly', TextDecoder: 'readonly',
        setTimeout: 'readonly', clearTimeout: 'readonly', setInterval: 'readonly',
        clearInterval: 'readonly', setImmediate: 'readonly', queueMicrotask: 'readonly',
        structuredClone: 'readonly', performance: 'readonly', fetch: 'readonly',
        AbortController: 'readonly', AbortSignal: 'readonly', crypto: 'readonly',
        Response: 'readonly', Request: 'readonly', Headers: 'readonly', FormData: 'readonly',
        Blob: 'readonly', File: 'readonly', WebSocket: 'readonly', atob: 'readonly', btoa: 'readonly'
      }
    },
    rules: {
      'no-unused-vars': ['error', { argsIgnorePattern: '^_', caughtErrors: 'none' }],
      'no-undef': 'error',
      'no-dupe-keys': 'error',
      'no-dupe-class-members': 'error',
      'no-unreachable': 'error',
      'no-self-assign': 'error',
      'no-self-compare': 'error',
      'no-const-assign': 'error',
      'no-unsafe-negation': 'error',
      'no-unsafe-optional-chaining': 'error',
      'no-async-promise-executor': 'error',
      'no-constant-binary-expression': 'error'
    }
  }
];
