import {
  handleSummaryPhase,
  sendJson,
  type ApiRequest,
  type ApiResponse,
} from '../../server/handlers.js';

export default async function handler(req: ApiRequest, res: ApiResponse) {
  try {
    if (req.method !== 'POST') {
      res.setHeader('Allow', 'POST');
      sendJson(res, 405, { error: 'Metodo non consentito.' });
      return;
    }
    await handleSummaryPhase(req, res);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Errore interno del generatore di riassunti.';
    sendJson(res, 500, { error: message });
  }
}
