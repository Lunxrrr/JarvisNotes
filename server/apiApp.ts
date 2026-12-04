import express from 'express';
import {
  checkSummaryRateLimit,
  handleClassifyUpload,
  handleHealth,
  handleStudyGenerate,
  handleSummaryPhase,
  hasServerSupabaseConfig,
  readJsonBody,
  resolveAuthenticatedUserId,
  sendJson,
  type ApiRequest,
  type ApiResponse,
} from './handlers.js';

export {
  checkSummaryRateLimit,
  handleClassifyUpload,
  handleHealth,
  handleStudyGenerate,
  handleSummaryPhase,
  hasServerSupabaseConfig,
  readJsonBody,
  resolveAuthenticatedUserId,
  sendJson,
  type ApiRequest,
  type ApiResponse,
};

export function createApiApp(): express.Express {
  const app = express();
  app.use(express.json({ limit: '12mb' }));
  app.get('/api/health', (req, res) => handleHealth(req, res));
  app.post('/api/ai/classify-upload', (req, res) => {
    void handleClassifyUpload(req, res);
  });
  app.post('/api/summaries/phase', (req, res) => {
    void handleSummaryPhase(req, res);
  });
  app.post('/api/study/generate', (req, res) => {
    void handleStudyGenerate(req, res);
  });
  return app;
}
