const { getDefaultConfig } = require("@react-native/metro-config")
const { resolve } = require("node:path")

const root = resolve(__dirname, "../..")

/** Bun links every package from the repository's root, so Metro has to see all of it. */
module.exports = { ...getDefaultConfig(__dirname), watchFolders: [root] }
