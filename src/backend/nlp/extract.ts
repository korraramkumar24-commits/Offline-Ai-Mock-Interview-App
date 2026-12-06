import mammoth from 'mammoth';
import { getDocument, GlobalWorkerOptions } from 'pdfjs-dist';
import { AppError } from '../../contracts';

GlobalWorkerOptions.workerSrc = new URL(
  '../../../node_modules/pdfjs-dist/build/pdf.worker.min.mjs',
  import.meta.url,
).href;

export async function extractFileText(file: File): Promise<string> {
  const extension = file.name.split('.').pop()?.toLocaleLowerCase();
  try {
    if (extension === 'txt' || extension === 'md' || extension === 'markdown') {
      return await file.text();
    }
    if (extension === 'pdf') {
      const task = getDocument({ data: new Uint8Array(await file.arrayBuffer()) });
      try {
        const document = await task.promise;
        const pages: string[] = [];
        for (let pageNumber = 1; pageNumber <= document.numPages; pageNumber += 1) {
          const page = await document.getPage(pageNumber);
          const content = await page.getTextContent();
          pages.push(content.items
            .filter((item) => 'str' in item && typeof item.str === 'string')
            .map((item) => 'str' in item ? item.str : '')
            .join(' '));
        }
        return pages.join('\n\n');
      } finally {
        await task.destroy();
      }
    }
    if (extension === 'docx') {
      const result = await mammoth.extractRawText({ arrayBuffer: await file.arrayBuffer() });
      return result.value;
    }
    throw new AppError('VALIDATION', 'Choose a Markdown, text, PDF, or DOCX file');
  } catch (error) {
    if (error instanceof AppError) throw error;
    throw new AppError('VALIDATION', 'The selected document could not be read');
  }
}
