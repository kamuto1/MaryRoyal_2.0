require('dotenv').config({ path: '.env.local' });
const fs = require('fs');
const path = require('path');
const { extractPagesFromPdf } = require('../src/lib/kicd-extractor');
(async () => {
  const pages = await extractPagesFromPdf(fs.readFileSync(path.resolve('docs/kicd/GRADE-9-AGRICULTURE-NUTRITION-1.pdf')));
  for (const page of pages) {
    const lines = page.text.split('\n');
    const hits = lines.filter(l => /lessons?|periods? per week|time allocation|weekly/i.test(l));
    if (hits.length) console.log('PAGE', page.num, JSON.stringify(hits));
  }
  process.exit(0);
})();
