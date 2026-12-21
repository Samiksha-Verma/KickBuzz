const HttpError = require('../utils/httpError');

function authorizeAdmin(req, _res, next) {
  if (!req.user) {
    return next(new HttpError(401, 'Authentication required'));
  }
  if (req.user.role !== 'admin') {
    return next(new HttpError(403, 'Admin privileges required'));
  }
  return next();
}

module.exports = { authorizeAdmin };
