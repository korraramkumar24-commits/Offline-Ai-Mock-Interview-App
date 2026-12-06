import mammoth from 'mammoth';
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import { AppError } from '../../contracts';

GlobalWorkerOptions.workerSrc = new URL(
  '../../../node_modules/pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).href;

interface PositionedText {
  text: string;
  x: number;
  y: number;
}

export async function extractResumeText(file: File): Promise<string> {
  const extension = file.name.split('.').pop()?.toLocaleLowerCase();
  try {
    if (extension === 'txt' || extension === 'md' || extension === 'markdown') {
      return await file.text();
    }
    if (extension === 'docx') {
      const { value } = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
      return value;
    }
    if (extension !== 'pdf') {
      throw new AppError('VALIDATION', 'Choose a PDF, DOCX, text, or Markdown resume');
    }

    const loadingTask = getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
    try {
      const document = await loadingTask.promise;
      const pages: string[] = [];
      let textItemCount = 0;
      for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
        const page = await document.getPage(pageNumber);
        const content = await page.getTextContent();
        const positioned: PositionedText[] = content.items.flatMap((item) => {
          if (!('str' in item) || typeof item.str !== 'string' || !item.str.trim()) return [];
          textItemCount += 1;
          return [{ text: item.str.trim(), x: item.transform[4], y: item.transform[5] }];
        });
        positioned.sort((left, right) => right.y - left.y || left.x - right.x);
        const lines: { y: number; parts: PositionedText[] }[] = [];
        for (const item of positioned) {
          let line = lines.find((candidate) => Math.abs(candidate.y - item.y) <= 2);
          if (!line) {
            line = { y: item.y, parts: [] };
            lines.push(line);
          }
          line.parts.push(item);
        }
        pages.push(lines
          .sort((left, right) => right.y - left.y)
          .map((line) => line.parts
            .sort((left, right) => left.x - right.x)
            .map((part) => part.text)
            .join(' '))
          .join('\n'));
      }
      if (textItemCount === 0) {
        throw new AppError('VALIDATION', 'OCR needed: this PDF has no selectable text layer');
      }
      return pages.join('\n\n');
    } finally {
      await loadingTask.destroy();
    }
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('VALIDATION', 'The selected resume could not be read');
  }
}
