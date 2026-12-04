import {
  handleStudyGenerate,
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
    await handleStudyGenerate(req, res);
  } catch (err: unknown) {
    const message = err instanceof Error ? err.message : 'Errore interno negli strumenti di studio.';
    sendJson(res, 500, { error: message });
  }
}
