'use strict';

// All application pages and partials are resolved from the V2 template tree.
const nunjucks = require('nunjucks');

class FrontendLoader {
  constructor({ v2Dir, noCache }) {
    const loader = new nunjucks.FileSystemLoader(v2Dir, { noCache, watch: false });
    loader.cache = {};
    return loader;
  }
}

module.exports = { FrontendLoader };
