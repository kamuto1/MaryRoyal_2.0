require('dotenv').config({ path: '.env.local' });
const fs = require('fs');
const path = require('path');
const { extractPagesFromPdf } = require('../src/lib/kicd-extractor');
(async () => {
  const pages = await extractPagesFromPdf(fs.readFileSync(path.resolve('docs/kicd/GRADE-9-AGRICULTURE-NUTRITION-1.pdf')));
  for (let i = 0; i < pages.length; i++) {
    const hits = pages[i].text.split('\n').filter(l => /\(\d+ lessons?\)/i.test(l));
    if (!hits.length) continue;
    const prev = pages.slice(Math.max(0, i - 2), i + 1).map(p => p.text.split('\n')
      .filter(l => /^\d+\.\d+\s+\S|lessons?\)/i.test(l))).flat();
    console.log('page', pages[i].num, 'counts', hits, 'nearby', prev);
  }
  process.exit(0);
})();
