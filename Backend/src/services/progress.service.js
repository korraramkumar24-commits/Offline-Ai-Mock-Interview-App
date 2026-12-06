const InterviewSession = require('../models/InterviewSession');
const criteria = ['relevance', 'technicalAccuracy', 'clarity', 'completeness'];

async function summarize(userId) {
  const sessions = await InterviewSession.find({ user: userId, status: 'completed' }).sort({ endedAt: 1 }).lean();
  const sums = Object.fromEntries(criteria.map((name) => [name, 0]));
  const topicScores = new Map();
  const typeScores = new Map();
  let evaluated = 0;
  const timeline = [];

  for (const session of sessions) {
    let sessionSum = 0;
    let sessionCount = 0;
    for (const answer of session.answers) {
      if (!answer.evaluation) continue;
      const score = criteria.reduce((total, key) => total + answer.evaluation[key], 0) / criteria.length;
      for (const key of criteria) sums[key] += answer.evaluation[key];
      evaluated += 1;
      sessionSum += score;
      sessionCount += 1;

      const question = session.questions.find((item) => String(item._id) === String(answer.questionId));
      const topic = question ? question.topic || 'General' : 'General';
      for (const [map, key] of [[topicScores, topic], [typeScores, question ? question.type : 'unknown']]) {
        const entry = map.get(key) || { score: 0, count: 0 };
        entry.score += score;
        entry.count += 1;
        map.set(key, entry);
      }
    }
    timeline.push({
      sessionId: String(session._id),
      date: session.endedAt || session.createdAt,
      averageScore: sessionCount ? Number((sessionSum / sessionCount).toFixed(2)) : null
    });
  }

  const weakAreas = [...topicScores.entries()]
    .map(([topic, value]) => ({ topic, averageScore: Number((value.score / value.count).toFixed(2)), questionCount: value.count }))
    .sort((a, b) => a.averageScore - b.averageScore)
    .slice(0, 5);
  return {
    sessionsCompleted: sessions.length,
    answersEvaluated: evaluated,
    averageScore: evaluated ? Number((Object.values(sums).reduce((a, b) => a + b, 0) / (evaluated * criteria.length)).toFixed(2)) : null,
    criterionAverages: Object.fromEntries(criteria.map((key) => [key, evaluated ? Number((sums[key] / evaluated).toFixed(2)) : null])),
    averageByQuestionType: Object.fromEntries([...typeScores.entries()].map(([key, value]) => [key, Number((value.score / value.count).toFixed(2))])),
    weakAreas,
    timeline
  };
}

module.exports = { summarize };
