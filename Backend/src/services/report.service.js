const PDFDocument = require('pdfkit');
const historyService = require('./history.service');
const { AppError } = require('../utils/errors');

async function streamReport(userId, sessionId, response) {
  const session = await historyService.detail(userId, sessionId);
  if (session.status !== 'completed') throw new AppError('PDF reports are available after the session is completed.', 409, 'SESSION_INCOMPLETE');
  const doc = new PDFDocument({ margin: 48, size: 'A4', bufferPages: true });
  response.setHeader('content-type', 'application/pdf');
  response.setHeader('content-disposition', `attachment; filename="interview-${session.id}.pdf"`);
  doc.pipe(response);
  doc.fontSize(20).text('Mock Interview Report');
  doc.moveDown(0.5).fontSize(11)
    .text(`Candidate: ${response.locals.candidateName}`)
    .text(`Role: ${session.role}`)
    .text(`Experience level: ${session.level}`)
    .text(`Interview type: ${session.type}`)
    .text(`Started: ${session.startedAt.toISOString()}`)
    .text(`Completed: ${session.endedAt ? session.endedAt.toISOString() : 'N/A'}`);

  const scores = session.answers.map((answer) => answer.evaluation)
    .filter(Boolean)
    .flatMap((evaluation) => [evaluation.relevance, evaluation.technicalAccuracy, evaluation.clarity, evaluation.completeness]);
  const overall = scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : null;
  doc.moveDown().fontSize(15).text(`Overall score: ${overall === null ? 'Not available' : `${overall.toFixed(1)} / 10`}`);

  const improvements = new Map();
  session.questions.forEach((question, index) => {
    const answer = session.answers.find((item) => String(item.questionId) === String(question._id));
    doc.moveDown().fontSize(13).text(`Question ${index + 1}: ${question.text}`);
    if (!answer) {
      doc.fontSize(10).text('No answer submitted.');
      return;
    }
    doc.fontSize(10).text(`Answer: ${answer.text}`);
    if (!answer.evaluation) return;
    const evaluation = answer.evaluation;
    doc.text(`Scores — Relevance ${evaluation.relevance}/10 | Accuracy ${evaluation.technicalAccuracy}/10 | Clarity ${evaluation.clarity}/10 | Completeness ${evaluation.completeness}/10`);
    doc.text(`Feedback: ${evaluation.feedback}`);
    doc.text(`Strengths: ${evaluation.strengths.join('; ') || 'None noted'}`);
    doc.text(`Improvements: ${evaluation.improvements.join('; ') || 'None noted'}`);
    for (const item of evaluation.improvements) improvements.set(item, (improvements.get(item) || 0) + 1);
  });
  doc.moveDown().fontSize(15).text('Top improvement areas');
  const top = [...improvements.entries()].sort((a, b) => b[1] - a[1]).slice(0, 5);
  if (top.length) top.forEach(([item]) => doc.fontSize(10).text(`• ${item}`));
  else doc.fontSize(10).text('No improvement areas recorded.');
  doc.end();
}

module.exports = { streamReport };
