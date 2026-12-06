import { z } from 'zod';

export const ZodTaskRole = z.enum([
  'fast',
  'long_context',
  'capable',
  'explain_short',
  'flashcards',
  'quiz',
]);

export const ZodStudyToolMode = z.enum(['quiz', 'flashcards', 'explain_short']);

export const ZodImagePart = z
  .object({
    mimeType: z.enum(['image/jpeg', 'image/png']),
    base64: z
      .string()
      .max(2_000_000, 'Immagine base64 troppo grande')
      .regex(/^[A-Za-z0-9+/=]+$/, 'Formato base64 non valido'),
    label: z.string().max(60).optional(),
  })
  .strict();

export const ZodClassifyUploadRequest = z
  .object({
    userId: z.string().min(1).max(160).optional(),
    files: z
      .array(
        z
          .object({
            name: z.string().min(1).max(255),
            mimeType: z.string().max(120),
            size: z.number().nonnegative().max(50_000_000),
            textExcerpt: z.string().max(6000).optional(),
            pdfBase64: z
              .string()
              .max(4_000_000)
              .regex(/^[A-Za-z0-9+/=]+$/, 'PDF base64 non valido')
              .optional(),
          })
          .strict(),
      )
      .min(1)
      .max(20),
    folders: z
      .array(
        z
          .object({
            id: z.string().min(1).max(120),
            name: z.string().min(1).max(200),
            path: z.string().max(400).optional(),
          })
          .strict(),
      )
      .max(200)
      .optional(),
  })
  .strict();

export const ZodSummaryPhaseRequest = z
  .object({
    userId: z.string().min(1).max(160).optional(),
    phase: z.enum(['analyze', 'elaborate', 'consolidate', 'verify']),
    isStart: z.boolean().optional(),
    documentName: z.string().max(200).optional(),
    documentKind: z.string().max(20).optional(),
    totalUnits: z.number().int().min(0).max(500).optional(),
    overviewText: z.string().max(28_000).optional(),
    lessonTitle: z.string().max(200).optional(),
    topic: z
      .object({
        id: z.string().max(120).optional(),
        title: z.string().max(200).optional(),
        subtopics: z.array(z.string().max(200)).max(30).optional(),
        sourceRefs: z.array(z.string().max(100)).max(30).optional(),
        keyElements: z.array(z.string().max(200)).max(30).optional(),
      })
      .strict()
      .optional(),
    topicTitle: z.string().max(200).optional(),
    blockId: z.string().max(120).optional(),
    rangeLabel: z.string().max(120).optional(),
    blockText: z.string().max(28_000).optional(),
    chunksText: z.string().max(28_000).optional(),
    prevContext: z.string().max(600).optional(),
    nextContext: z.string().max(600).optional(),
    escalate: z.boolean().optional(),
    sections: z
      .array(
        z
          .object({
            id: z.string().max(120).optional(),
            topicId: z.string().max(120).optional(),
            blockId: z.string().max(120).optional(),
            title: z.string().max(200),
            content: z.string().max(28_000),
            sourceRefs: z.array(z.string().max(100)).max(30).optional(),
          })
          .strict(),
      )
      .max(30)
      .optional(),
    outline: z
      .array(
        z
          .object({
            id: z.string().max(120),
            title: z.string().max(200),
            subtopics: z.array(z.string().max(200)).max(30),
            sourceRefs: z.array(z.string().max(100)).max(30).optional(),
            keyElements: z.array(z.string().max(200)).max(30).optional(),
          })
          .strict(),
      )
      .max(30)
      .optional(),
    images: z.array(ZodImagePart).max(6).optional(),
    preferredProvider: z.string().max(40).optional(),
    excludeProviders: z.array(z.string().max(40)).max(10).optional(),
  })
  .strict();

export const ZodStudyGenerateRequest = z
  .object({
    userId: z.string().min(1).max(160).optional(),
    mode: ZodStudyToolMode,
    documentName: z.string().max(200).optional(),
    sectionTitle: z.string().max(200).optional(),
    sourceText: z.string().max(14_000),
    question: z.string().max(600).optional(),
    count: z.number().int().min(3).max(10).optional(),
  })
  .strict();
