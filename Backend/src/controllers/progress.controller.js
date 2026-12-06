const { success } = require('../utils/apiResponse');
const { summarize } = require('../services/progress.service');
exports.get = async (req, res) => success(res, await summarize(req.user.id));
