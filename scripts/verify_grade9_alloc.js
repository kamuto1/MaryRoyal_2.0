require('dotenv').config({ path: '.env.local' });
const fs = require('fs');
const path = require('path');
const { extractPagesFromPdf } = require('../src/lib/kicd-extractor');
(async () => {
  const pages = await extractPagesFromPdf(fs.readFileSync(path.resolve('docs/kicd/GRADE-9-AGRICULTURE-NUTRITION-1.pdf')));
  console.log('PAGE 6:', pages[5].text.split('\n'));
  for (const page of pages) {
    for (const l of page.text.split('\n')) {
      if (/^\d+\.\d+\s+\S/.test(l)) console.log('SUB page', page.num, JSON.stringify(l));
    }
  }
  process.exit(0);
})();
