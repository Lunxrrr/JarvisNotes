import { handleHealth, sendJson, type ApiRequest, type ApiResponse } from '../server/handlers.js';

export default function handler(req: ApiRequest, res: ApiResponse) {
  try {
    if (req.method !== 'GET') {
      res.setHeader('Allow', 'GET');
      sendJson(res, 405, { error: 'Metodo non consentito.' });
      return;
    }
    handleHealth(req, res);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Errore interno del server.';
    sendJson(res, 500, { error: message });
  }
}
