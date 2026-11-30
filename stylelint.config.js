const rationalOrder = require("stylelint-config-rational-order");

module.exports = {
  ignoreFiles: ["**/*.js", "**/*.ts"],
  extends: ["stylelint-config-recommended-vue/scss"],
  // Stylelint 18 requires a resolvable file rather than the preset's directory.
  plugins: rationalOrder.plugins.map((plugin) => require.resolve(plugin)),
  rules: rationalOrder.rules,
};
