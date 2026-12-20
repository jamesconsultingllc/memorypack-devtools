'use strict';

const runtime = require('./runtime');
const routes = require('./routes');

module.exports = { ...runtime, ...routes };
