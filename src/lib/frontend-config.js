'use strict';

// V2 is the sole frontend in every environment.
const DEFAULT_FRONTEND = 'v2';
function normalize() { return DEFAULT_FRONTEND; }
function configuredFrontend() { return DEFAULT_FRONTEND; }
function currentFrontendVersion() { return DEFAULT_FRONTEND; }
function frontendVersionMiddleware(_req, res, next) {
  res.locals.frontendVersion = DEFAULT_FRONTEND;
  res.locals.frontendDefault = DEFAULT_FRONTEND;
  next();
}

module.exports = {
  DEFAULT_FRONTEND,
  configuredFrontend,
  currentFrontendVersion,
  frontendVersionMiddleware,
  normalize,
};
