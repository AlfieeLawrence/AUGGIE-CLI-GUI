const esbuild = require('esbuild');

const watch = process.argv.includes('--watch');
const production = process.argv.includes('--production');

/** @type {import('esbuild').BuildOptions[]} */
const builds = [
  {
    entryPoints: ['src/extension.ts'],
    bundle: true,
    outfile: 'dist/extension.js',
    format: 'cjs',
    platform: 'node',
    target: ['node22'],
    sourcemap: !production,
    minify: production,
    // vscode is provided by the extension host; bundle @augmentcode/auggie-sdk into the VSIX.
    external: ['vscode'],
    logLevel: 'info',
  },
  {
    entryPoints: ['webview/main.ts'],
    bundle: true,
    outfile: 'dist/webview.js',
    format: 'iife',
    platform: 'browser',
    target: ['es2022'],
    sourcemap: !production,
    minify: production,
    logLevel: 'info',
  },
];

async function main() {
  if (watch) {
    const contexts = await Promise.all(builds.map((options) => esbuild.context(options)));
    await Promise.all(contexts.map((ctx) => ctx.watch()));
    console.log('watching extension + webview…');
    return;
  }

  await Promise.all(builds.map((options) => esbuild.build(options)));
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
