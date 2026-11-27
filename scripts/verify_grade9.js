require('dotenv').config({ path: '.env.local' });
const fs = require('fs');
const path = require('path');
const { extractPagesFromPdf, extractKicdTree } = require('../src/lib/kicd-extractor');

(async () => {
  const file = path.resolve('docs/kicd/GRADE-9-AGRICULTURE-NUTRITION-1.pdf');
  const pages = await extractPagesFromPdf(fs.readFileSync(file));
  const tree = await extractKicdTree(pages, { grade: 9, subject: 'Agriculture and Nutrition' });
  console.log('pageCount', pages.length);
  for (const strand of tree.strands) {
    console.log('STRAND', JSON.stringify(strand.number), JSON.stringify(strand.title), 'page', strand.page_no,
      'printed', strand.printed_page, 'range', JSON.stringify(strand.page_range));
    for (const sub of strand.sub_strands) {
      console.log('  SUB', JSON.stringify(sub.number), JSON.stringify(sub.title), 'page', sub.page_no);
    }
  }
  const full = pages.map(p => p.text).join('\n');
  for (const label of ['Conserving Animal Feed', 'Hay', 'Conserving Leftover Foods', 'Integrated Farming',
    'Organic Gardening', 'Storage of Crop Produce', 'Cooking: Using Flour Mixtures',
    'Cleaning Waste Disposal Facilities', 'Disinfecting Clothing and Household Articles',
    'Grafting in Plants', 'Homemade Sun Dryer', 'lessons per week', 'periods per week',
    'APPENDIX 2', 'SUGGESTED ASSESSMENT']) {
    const idx = full.toLowerCase().indexOf(label.toLowerCase());
    console.log('FIND', label, idx < 0 ? 'NOT FOUND' : `at char ${idx}`);
  }
  for (const page of pages) {
    const t = page.text;
    if (/lesson|period/i.test(t) && /week/i.test(t)) {
      const lines = t.split('\n').filter(l => /lesson|period|week/i.test(l));
      if (lines.length) console.log('WEEK LINES page', page.num, lines.slice(0, 10));
    }
  }
  for (const page of pages) {
    if (/APPENDIX\s*(II|2)|SUGGESTED ASSESSMENT METHODS/i.test(page.text)) {
      console.log('APPENDIX page', page.num, page.text.split('\n').slice(0, 40));
    }
  }
  process.exit(0);
})();
