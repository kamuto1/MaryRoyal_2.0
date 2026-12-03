'use strict';

const fs = require('node:fs/promises');
const path = require('node:path');
const { transform } = require('esbuild');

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
  ['public/js/scheme-pdf-preview.js', 'js']
];

async function main() {
  for (const [relativePath, loader] of assets) {
    const sourcePath = path.join(root, relativePath);
    const source = await fs.readFile(sourcePath, 'utf8');
    const result = await transform(source, { loader, minify: true, legalComments: 'none' });
    const outputPath = sourcePath.replace(/\.(css|js)$/i, '.min.$1');
    await fs.writeFile(outputPath, result.code);
  }
}

main().catch((error) => {
  console.error('Static asset build failed:', error.message);
  process.exitCode = 1;
});
