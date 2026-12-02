const fromEnv = (name) => process.env[name]?.trim() || undefined;
const names = {
  connect: fromEnv("T3CODE_CONNECT_NAME"),
  app: fromEnv("T3CODE_APP_NAME"),
  githubApp: fromEnv("T3CODE_GITHUB_APP_NAME"),
  account: fromEnv("T3CODE_ACCOUNT_NAME"),
};
const isRenaming = Object.values(names).some(Boolean);
const renameBrand = isRenaming
  ? require("../../scripts/lib/connect-brand-plugin.ts").renameBrand
  : (value) => value;
const rename = (value, moduleId) => renameBrand(value, names, moduleId);

const renameStrings = {
  StringLiteral(path, state) {
    path.node.value = rename(path.node.value, state.filename);
  },
  JSXText(path, state) {
    path.node.value = rename(path.node.value, state.filename);
  },
  TemplateElement(path, state) {
    path.node.value.raw = rename(path.node.value.raw, state.filename);
    if (path.node.value.cooked != null) {
      path.node.value.cooked = rename(path.node.value.cooked, state.filename);
    }
  },
};

// Forks rename the app and its relay service in every bundled string. The whole file is
// renamed on entry, before GT hashes any message in the same traversal.
const brandPlugin = () => ({
  visitor: {
    Program(path, state) {
      path.traverse(renameStrings, state);
    },
  },
});

const { precomputeMessages, lowerTaggedTemplates } = require("@generaltranslation/compiler/babel");

module.exports = function (api) {
  api.cache(!isRenaming);
  return {
    // GT's plugins run before the preset's compiler. The first hashes each message at build time,
    // which Hermes is slow to do on a phone. The second turns tagged templates into calls: React
    // Compiler skips a component that holds a tagged template with a value in it.
    plugins: [...(isRenaming ? [brandPlugin] : []), precomputeMessages, lowerTaggedTemplates],
    presets: [["babel-preset-expo", { unstable_transformImportMeta: true }]],
  };
};
