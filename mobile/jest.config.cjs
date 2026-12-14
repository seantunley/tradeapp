// Jest 29 and test-exclude 6 still load glob 7 (#578). Its absolute ignore rules can be unreliable
// under brace-containing roots. Check both paths before discovery, including symlink targets.
const { realpathSync } = require('node:fs');

for (const root of [module.path, process.cwd()]) {
  if (/[{}]/.test(root) || /[{}]/.test(realpathSync(root))) {
    throw new Error('Run mobile tests from a checkout and working directory without braces (#578).');
  }
}

module.exports = {
  "preset": "jest-expo",
  "testTimeout": 30000,
  "setupFiles": [
    "<rootDir>/jest.setup.js"
  ],
  "moduleNameMapper": {
    "^@/(.*)$": "<rootDir>/$1",
    "^lucide-react-native$": "<rootDir>/node_modules/lucide-react-native/dist/cjs/lucide-react-native.js",
    "^lucide-react-native/icons/(.*)$": "<rootDir>/node_modules/lucide-react-native/dist/cjs/icons/$1.js"
  },
  "testMatch": [
    "<rootDir>/__tests__/**/*.test.ts?(x)"
  ]
};
