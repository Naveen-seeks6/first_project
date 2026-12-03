/**
 * Vercel Serverless Function Handler
 * Automatically handles /api/* routing on Vercel
 */

const { handleRequest } = require('../server.js');

module.exports = async (req, res) => {
  return handleRequest(req, res);
};
