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
        }, {
          name: 'react-native-svg',
          importNames: ['SvgXml', 'SvgUri', 'SvgFromXml', 'SvgFromUri', 'SvgAst', 'SvgCss', 'SvgCssUri', 'SvgCssFromXml', 'SvgCssFromUri', 'LocalSvg', 'WithLocalSvg', 'inlineStyles', 'parse'],
          message: 'Use SVG drawing primitives and validated geometry until the selector dependency is updated (#911).',
        }],
        patterns: [{
          group: ['css-select', 'css-select/**', 'css-what', 'css-what/**', 'react-native-svg/**'],
          message: 'Keep selector parsing and dynamic SVG loaders out of app imports (#911).',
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
