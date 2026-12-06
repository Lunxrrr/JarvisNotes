import {
  applySecurityHeaders,
  enforceApiBurstRateLimit,
  handleStudyGenerate,
  sendJson,
  type ApiRequest,
  type ApiResponse,
} from '../../server/apiApp.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  applySecurityHeaders(res);
  if (!enforceApiBurstRateLimit(req, res)) {
    return;
  }
  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      sendJson(res, 405, { error: 'Metodo non consentito.' });
      return;
    }
    await handleStudyGenerate(req, res);
  } catch {
    sendJson(res, 500, { error: 'Errore interno negli strumenti di studio.' });
  }
}
