import { handleHealth, sendJson, type ApiRequest, type ApiResponse } from '../server/apiApp';

export default function handler(req: ApiRequest, res: ApiResponse) {
  if (req.method !== 'GET') {
    res.setHeader('Allow', 'GET');
    sendJson(res, 405, { error: 'Metodo non consentito.' });
    return;
  }
  handleHealth(req, res);
}
