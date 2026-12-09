'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { build, transform } = require('esbuild');

const root = path.resolve(__dirname, '..');
const assets = [
  ['public/css/style.css', 'css'],
  ['public/css/learning.css', 'css'],
  ['public/css/curriculum-workspace.css', 'css'],
  ['public/css/exams.css', 'css'],
  ['public/css/finance-documents.css', 'css'],
  ['public/css/scheme-review.css', 'css'],
  ['public/css/leave-mobile.css', 'css'],
  ['public/js/app.js', 'js'],
  ['public/js/global-search.js', 'js'],
  ['public/js/auth-slideshow.js', 'js'],
  ['public/js/learning-hub-preview.js', 'js'],
  ['public/js/welfare-member-status.js', 'js'],
  ['public/js/scheme-pdf-preview.js', 'js'],
  ['public/js/live-classroom.js', 'js']
];

async function main() {
  for (const [relativePath, loader] of assets) {
    const sourcePath = path.join(root, relativePath);
    const outputPath = sourcePath.replace(/\.(css|js)$/i, '.min.$1');
    if (relativePath === 'public/js/live-classroom.js') {
      await build({
        entryPoints: [sourcePath],
        outfile: outputPath,
        bundle: true,
        minify: true,
        platform: 'browser',
        format: 'iife',
        target: ['es2020'],
        legalComments: 'none'
      });
      continue;
    }
    const source = await fs.readFile(sourcePath, 'utf8');
    const result = await transform(source, { loader, minify: true, legalComments: 'none' });
    await fs.writeFile(outputPath, result.code);
  }
}

main().catch((error) => {
  console.error('Static asset build failed:', error.message);
  process.exitCode = 1;
});
