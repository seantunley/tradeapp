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
      // With asChild, a Link's own onPress replaces the router's on the web, so the browser reloads the page (#949).
      'no-restricted-syntax': ['error', {
        selector: 'JSXOpeningElement[name.name="Link"]:has(> JSXAttribute[name.name="asChild"]):has(> JSXAttribute[name.name="onPress"])',
        message: 'Put onPress on the child of <Link asChild>, not on the Link: on the web it stops the router and reloads the page.',
      }],
    },
  },
]);
