import { HttpError } from '../lib/httpError.js';
import { alerts } from '../lib/alertsInstance.js';

export function notFound(req, res) {
  res.status(404).json({ error: { code: 'NOT_FOUND', message: 'Route not found' } });
}

// eslint-disable-next-line no-unused-vars
export function errorHandler(err, req, res, next) {
  if (err instanceof HttpError) {
    return res.status(err.status).json({
      error: { code: err.code, message: err.message, ...(err.details ? { details: err.details } : {}) },
    });
  }
  if (err?.type === 'entity.parse.failed') {
    return res.status(400).json({ error: { code: 'BAD_JSON', message: 'Request body is not valid JSON' } });
  }
  if (err?.type === 'entity.too.large') {
    return res.status(413).json({ error: { code: 'TOO_LARGE', message: 'Request body is too large' } });
  }
  console.error(JSON.stringify({ level: 'error', msg: 'unhandled error', requestId: req.id, method: req.method, path: req.path, userId: req.user?.id ?? null, error: err?.message, code: err?.code, stack: err?.stack?.split('\n').slice(0, 6).join(' | ') }));
  alerts.alert('500 error', { route: `${req.method} ${req.path}`, error: err?.message, requestId: req.id });
  res.status(500).json({ error: { code: 'INTERNAL', message: 'Something went wrong on our side. Please try again.', requestId: req.id } });
}
