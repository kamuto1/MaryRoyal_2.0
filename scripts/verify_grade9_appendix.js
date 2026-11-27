require('dotenv').config({ path: '.env.local' });
const fs = require('fs');
const path = require('path');
const { extractPagesFromPdf } = require('../src/lib/kicd-extractor');
(async () => {
  const pages = await extractPagesFromPdf(fs.readFileSync(path.resolve('docs/kicd/GRADE-9-AGRICULTURE-NUTRITION-1.pdf')));
  for (const n of [34, 35]) console.log('PAGE', n, pages[n - 1].text.split('\n'));
  process.exit(0);
})();
