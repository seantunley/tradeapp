// metro.config.js
const { getDefaultConfig } = require("expo/metro-config");
const path = require('path');
const { FileStore } = require('metro-cache');

const config = getDefaultConfig(__dirname);
// Avoid the icon catalogue for app imports. Leave native and third-party resolution untouched.
const resolveDefault = config.resolver.resolveRequest;
const appRoots = ["app", "src"].map(dir => path.join(__dirname, dir) + path.sep);
config.resolver.resolveRequest = (context, name, platform) => {
  if (platform === "web" && name === "@expo/vector-icons" &&
      appRoots.some(root => context.originModulePath.startsWith(root))) {
    return { type: "sourceFile", filePath: path.join(__dirname, "scripts/web-icons.js") };
  }
  return (resolveDefault || context.resolveRequest)(context, name, platform);
};

// Bundle the wall's variable font locally for both Expo DOM and web.
config.resolver.assetExts.push('woff2');

// Use a stable on-disk store (shared across web/android)
const root = process.env.METRO_CACHE_ROOT || path.join(__dirname, '.metro-cache');
config.cacheStores = [
  new FileStore({ root: path.join(root, 'cache') }),
];


// // Exclude unnecessary directories from file watching
// config.watchFolders = [__dirname];
// config.resolver.blacklistRE = /(.*)\/(__tests__|android|ios|build|dist|.git|node_modules\/.*\/android|node_modules\/.*\/ios|node_modules\/.*\/windows|node_modules\/.*\/macos)(\/.*)?$/;

// // Alternative: use a more aggressive exclusion pattern
// config.resolver.blacklistRE = /node_modules\/.*\/(android|ios|windows|macos|__tests__|\.git|.*\.android\.js|.*\.ios\.js)$/;

// Reduce the number of workers to decrease resource usage
config.maxWorkers = 2;

module.exports = config;
