function escapePdfText(text: string): string {
  return text.replace(/\\/g, '\\\\').replace(/\(/g, '\\(').replace(/\)/g, '\\)');
}

/**
 * Generates a valid multi-page PDF Blob in memory so the JarvisNotes PDF viewer
 * works out-of-the-box for starter/demo documents.
 */
export function createSamplePdfBlob(title = 'JarvisNotes - Guida rapida', pages?: string[][]): Blob {
  const slides = pages ?? [
    [
      title,
      'Capitolo 1: Organizzazione delle slide universitarie',
      'Usa cartelle e sottocartelle per suddividere i corsi, gli appunti',
      'e le presentazioni delle lezioni in modo ordinato.',
    ],
    [
      'Capitolo 2: Gestione e trascinamento dei file',
      'Trascina i documenti direttamente sulle cartelle nella lista o',
      'nella barra laterale per spostarli senza duplicarli.',
    ],
    [
      'Capitolo 3: Studio assistito e Chat AI',
      'Apri il menu laterale nel visualizzatore per consultare',
      'l indice e preparare domande sul documento originale.',
    ],
  ];

  const objects: string[] = [];
  // 1: Catalog, 2: Pages, 3: Font
  const pageIds: number[] = [];
  const contentIds: number[] = [];

  for (let i = 0; i < slides.length; i++) {
    const pageObjId = 4 + i * 2;
    const contentObjId = 5 + i * 2;
    pageIds.push(pageObjId);
    contentIds.push(contentObjId);
  }

  objects.push('1 0 obj\n<< /Type /Catalog /Pages 2 0 R >>\nendobj\n');
  objects.push(
    `2 0 obj\n<< /Type /Pages /Kids [${pageIds.map((id) => `${id} 0 R`).join(' ')}] /Count ${slides.length} >>\nendobj\n`,
  );
  objects.push('3 0 obj\n<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>\nendobj\n');

  slides.forEach((lines, idx) => {
    const pageObjId = pageIds[idx];
    const contentObjId = contentIds[idx];

    const streamLines = [
      'BT',
      '/F1 20 Tf',
      '56 740 Td',
      `(${escapePdfText(lines[0] || '')}) Tj`,
      '/F1 13 Tf',
      ...lines.slice(1).map((line, lineIdx) => `0 ${lineIdx === 0 ? -36 : -22} Td (${escapePdfText(line)}) Tj`),
      '0 -60 Td',
      `/F1 11 Tf (Pagina ${idx + 1} di ${slides.length} - JarvisNotes) Tj`,
      'ET',
    ].join('\n');

    objects.push(
      `${pageObjId} 0 obj\n<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Resources << /Font << /F1 3 0 R >> >> /Contents ${contentObjId} 0 R >>\nendobj\n`,
    );
    objects.push(
      `${contentObjId} 0 obj\n<< /Length ${streamLines.length} >>\nstream\n${streamLines}\nendstream\nendobj\n`,
    );
  });

  let pdf = '%PDF-1.4\n';
  const offsets: number[] = [0];
  for (const obj of objects) {
    offsets.push(pdf.length);
    pdf += obj;
  }

  const xrefStart = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n`;
  pdf += '0000000000 65535 f \n';
  for (let i = 1; i < offsets.length; i++) {
    pdf += `${String(offsets[i]).padStart(10, '0')} 00000 n \n`;
  }
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xrefStart}\n%%EOF`;

  return new Blob([pdf], { type: 'application/pdf' });
}
