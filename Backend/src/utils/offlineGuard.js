const fs = require('node:fs');
const path = require('node:path');
const config = require('../config');

function assertNoExternalUrls() {
  const sourceRoot = path.join(config.projectRoot, 'src');
  const urlPattern = /https?:\/\/([^\s"'`]+)/gi;
  const allowedHosts = new Set(['127.0.0.1', 'localhost', '::1']);

  function inspectFile(file) {
    const content = fs.readFileSync(file, 'utf8');
    for (const match of content.matchAll(urlPattern)) {
      try {
        const url = new URL(match[0].replace(/[),;]+$/, ''));
        if (!allowedHosts.has(url.hostname.toLowerCase())) {
          throw new Error(`External URL is prohibited in runtime source: ${path.relative(config.projectRoot, file)}`);
        }
      } catch (error) {
        if (error.message.startsWith('External URL is prohibited')) throw error;
      }
    }
  }

  function inspect(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        if (!['node_modules', 'data', 'logs'].includes(entry.name)) inspect(path.join(directory, entry.name));
      } else if (entry.name.endsWith('.js')) {
        inspectFile(path.join(directory, entry.name));
      }
    }
  }
  inspectFile(path.join(config.projectRoot, 'server.js'));
  inspect(sourceRoot);
}

module.exports = { assertNoExternalUrls };
