const fs = require('node:fs');
const path = require('node:path');
const vm = require('node:vm');

let cached;
module.exports = function loadKernel() {
  if (cached) return cached;
  const dir = path.join(__dirname, 'node_modules', 'opencascade.js', 'dist');
  const file = path.join(dir, 'opencascade.wasm.js');
  // The published package targets bundlers and ends with an ESM export. Adapt
  // only its module wrapper; the vendor source and WASM stay unchanged on disk.
  const source = fs.readFileSync(file, 'utf8').replace(/export default opencascade;\s*$/, 'return opencascade;');
  const factory = vm.compileFunction(source, ['require', '__dirname', '__filename'], { filename: file })(require, dir, file);
  cached = factory({
    wasmBinary: fs.readFileSync(path.join(dir, 'opencascade.wasm.wasm')),
    print: (...args) => console.error(...args),
    printErr: (...args) => console.error(...args),
  });
  return cached;
};
