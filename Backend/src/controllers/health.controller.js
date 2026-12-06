const { success } = require('../utils/apiResponse');
const { checkLocalComponents } = require('../services/health.service');
exports.get = async (req, res) => {
  const components = await checkLocalComponents();
  const healthy = Object.values(components).every((item) => {
    if (item && item.status) return item.status === 'available';
    return Object.values(item).every((child) => child.status === 'available');
  });
  return success(res, { status: healthy ? 'ready' : 'degraded', offline: true, components }, 200);
};
