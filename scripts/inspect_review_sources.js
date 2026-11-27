require('dotenv').config({ path: '.env.local' });
const { Pool } = require('pg');
const ids = [
  '12578319-a089-4f69-b838-2e241967fa31','c9101199-c393-4984-8f85-9bd594e19bc6',
  '35802edd-fa54-4a72-9d6a-34e7355d8efb','c40157f2-956a-45cd-b419-a71270c46cd9',
  'c341e7a0-2599-47a9-9de3-c8dd7ddb7569','16ccb9fa-2144-48e8-b763-dd2efce500e8',
  '2d248be7-d030-47b3-b9fe-9f9b236b4426','90a782bc-3372-4610-a0a8-7738b5fec587',
  '2ea86d58-f3f3-4236-b778-84a1caf6c7e5','a30e91cf-1da7-4d6e-9c57-22957d7c325c',
  '379b9fce-95bf-4365-beb4-0cd30a79cee7','39d6be0d-15fe-4780-9d5c-32e751c815c0',
  '4534c0ec-b04d-4cf0-9693-056114653b53'
];
(async () => {
  const p = new Pool({ connectionString: process.env.DATABASE_URL });
  console.log((await p.query(
    `SELECT id, grade, subject, status, source_type, pdf_path, uploaded_by, processing_status
     FROM curriculum_sources WHERE id = ANY($1::uuid[])`, [ids]
  )).rows);
  await p.end();
})();
