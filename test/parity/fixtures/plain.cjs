'use strict';
const fs = require('fs');
function readAll(p) { return fs.readFileSync(p, 'utf8') }
exports.readAll = readAll;
