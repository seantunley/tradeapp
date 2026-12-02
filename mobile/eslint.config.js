// https://docs.expo.dev/guides/using-eslint/
const { defineConfig } = require('eslint/config');
const expoConfig = require('eslint-config-expo/flat');

module.exports = defineConfig([
  expoConfig,
  {
    ignores: ['dist/*'],
  },
  {
    // Owner decision (2 December 2026, issue #36 R3-4): a warning, not an error. The remaining sites load data or
    // reset a picker when a screen opens; that costs an extra render, not wrong behaviour. They stay visible in
    // the lint output and are fixed when those screens are next changed. Every other react-hooks rule is an error.
    rules: { 'react-hooks/set-state-in-effect': 'warn' },
  },
]);
