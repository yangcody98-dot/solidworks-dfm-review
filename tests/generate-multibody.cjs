// Regression fixture for the upload -> explicit body selection -> analysis flow.
const { fixtures, writeStep } = require('./model-fixtures.cjs');
const path = require('node:path');
fixtures().then(f => writeStep(f.oc, f.multipleSolids, path.join(__dirname, 'artifacts', 'two-bodies.step')))
  .catch(error => { console.error(error.message); process.exitCode = 1; });
