// Run the app in its test configuration, then explicitly start its HTTP server.
// This uses the relaxed test rate limits; production auth controls are covered
// separately by the security integration suite.
process.env.NODE_ENV = 'test';

const app = require('../../src/server');
const port = process.env.PORT || 3000;
app.listen(port, () => console.log(`E2E server ready on http://localhost:${port}`));
