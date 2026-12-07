"use strict";
const { buildChatContext } = require("./buildChatContext");
const { HttpError } = require("../routes/auth");

function createChatGenerator(config, client) {
  let sdk = client;
  return async (context) => {
    if (!config.openaiApiKey || !config.openaiModel) throw new HttpError(503, "Chat is not configured.");
    const { instructions, input } = buildChatContext(context);
    try {
      if (!sdk) {
        const { default: OpenAI } = await import("openai");
        sdk = new OpenAI({ apiKey: config.openaiApiKey, timeout: 30000, maxRetries: 0 });
      }
      const response = await sdk.responses.create({ model: config.openaiModel, instructions, input, max_output_tokens: 400, store: false });
      const reply = response.output_text?.trim();
      if (response.status !== "completed" || !reply || reply.length > 4000) throw new Error();
      return reply;
    } catch { throw new HttpError(502, "Chat is temporarily unavailable. Please try again."); }
  };
}
function generateChatReply(context) {
  return createChatGenerator({ openaiApiKey: process.env.OPENAI_API_KEY?.trim(), openaiModel: process.env.OPENAI_MODEL?.trim() })(context);
}
module.exports = { createChatGenerator, generateChatReply };
