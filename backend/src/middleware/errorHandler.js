const HttpError = require('../utils/httpError');

function errorHandler(err, _req, res, _next) {
  if (err instanceof HttpError) {
    const body = { error: err.message };
    if (err.details) body.details = err.details;
    return res.status(err.status).json(body);
  }

  // MongoDB duplicate key error
  if (err && err.code === 11000) {
    return res.status(409).json({
      error: 'Duplicate resource conflict',
    });
  }

  // Mongoose validation error
  if (err && err.name === 'ValidationError') {
    return res.status(400).json({
      error: Object.values(err.errors)
        .map((e) => e.message)
        .join(', '),
    });
  }

  // Mongoose cast error
  if (err && err.name === 'CastError') {
    return res.status(400).json({
      error: 'Invalid identifier format',
    });
  }

  // Express JSON parse error
  if (err && err.type === 'entity.parse.failed') {
    return res.status(400).json({
      error: 'Malformed JSON request body',
    });
  }

  console.error('[ErrorHandler]', err);
  return res.status(500).json({
    error: 'Internal server error',
  });
}

module.exports = { errorHandler };
