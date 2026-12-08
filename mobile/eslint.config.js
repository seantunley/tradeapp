// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ['dist/*'],
  },
  {
    files: ['**/*.ts', '**/*.tsx'],
    rules: {
      // Importing an icon by name from the package root pulls every Lucide icon into the web bundle (about 2 MB).
      // Import each icon from its own path instead. Type-only imports cost nothing and stay allowed.
      '@typescript-eslint/no-restricted-imports': ['error', {
        paths: [{
          name: 'lucide-react-native',
          message: 'Import each icon from its own path, e.g. import Car from "lucide-react-native/icons/car".',
          allowTypeImports: true,
        }],
      }],
    },
  },
]);
