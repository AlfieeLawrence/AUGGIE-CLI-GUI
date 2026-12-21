const esbuild = require('esbuild');

esbuild
  .build({
    entryPoints: ['src/acpTransport.e2e.test.ts'],
    bundle: true,
    outfile: 'dist-test/acpTransport.e2e.test.js',
    format: 'cjs',
    platform: 'node',
    target: ['node22'],
    external: ['vscode'],
    logLevel: 'info',
  })
  .catch((err) => {
    console.error(err);
    process.exit(1);
  });
