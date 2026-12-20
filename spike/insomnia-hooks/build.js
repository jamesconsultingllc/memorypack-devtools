'use strict';

// Spike stand-in for `memorypack-devtools build`: bundles the generated
// (extensionless TypeScript) codecs and the route table into one CommonJS file.
const path = require('path');
const esbuild = require('esbuild');

esbuild.buildSync({
  entryPoints: [path.join(__dirname, 'bundle-entry.ts')],
  outfile: path.join(__dirname, 'dist', 'memorypack-bundle.cjs'),
  bundle: true,
  platform: 'node',
  format: 'cjs',
  target: 'node18',
  logLevel: 'warning',
});
console.log('bundle: ' + path.join(__dirname, 'dist', 'memorypack-bundle.cjs'));
