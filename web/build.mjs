import { mkdir, copyFile } from 'node:fs/promises';
await mkdir(new URL('./vendor/', import.meta.url), { recursive: true });
for (const [source, target] of [
  ['three/build/three.module.js', 'three.module.js'],
  ['three/build/three.core.js', 'three.core.js'],
  ['three/examples/jsm/controls/OrbitControls.js', 'OrbitControls.js'],
  ['three/LICENSE', 'LICENSE-three.txt'],
]) await copyFile(new URL(`./node_modules/${source}`, import.meta.url), new URL(`./vendor/${target}`, import.meta.url));
console.log('Local Three.js viewer assets are ready.');
