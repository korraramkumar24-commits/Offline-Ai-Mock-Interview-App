const reportService = require('../services/report.service');
exports.download = async (req, res) => {
  res.locals.candidateName = req.user.name;
  await reportService.streamReport(req.user.id, req.params.sessionId, res);
};
