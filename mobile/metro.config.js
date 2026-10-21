// Lets the app bundle the web's pure rules (src/domain) and the API contract (src/contract), and
// nothing else from the web app. See docs/mobile-app.md section 2.
const path = require("node:path");
const { getDefaultConfig } = require("expo/metro-config");

const config = getDefaultConfig(__dirname);
const repo = path.resolve(__dirname, "..");
config.watchFolders = [path.join(repo, "src/domain"), path.join(repo, "src/contract")];

module.exports = config;
