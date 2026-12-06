import {
  applySecurityHeaders,
  enforceApiBurstRateLimit,
  handleHealth,
  sendJson,
  type ApiRequest,
  type ApiResponse,
} from '../server/apiApp.js';

export default function handler(req: ApiRequest, res: ApiResponse) {
  applySecurityHeaders(res);
  if (!enforceApiBurstRateLimit(req, res)) {
    return;
  }
  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      sendJson(res, 405, { error: 'Metodo non consentito.' });
      return;
    }
    handleHealth(req, res);
  } catch {
    sendJson(res, 500, { error: 'Errore interno del server.' });
  }
}
