import * as compiler from "vue/compiler-sfc";
import ts from "typescript-vue";

// Vue SFC compilation still needs the JavaScript compiler for imported types.
compiler.registerTS(() => ts);
export default compiler;
