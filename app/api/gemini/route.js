import { validResponse } from "@/utils/response.mjs";
import { NextResponse } from "next/server";
import { auth } from "@clerk/nextjs/server";
import { GoogleGenerativeAI } from "@google/generative-ai";
import { consumeAiRequest } from "@/utils/rateLimit";
import { interviewQuestionsSchema, answerFeedbackSchema } from "@/utils/geminiClient";

const MODEL_NAME = "gemini-flash-latest";
const SCHEMAS = { questions: interviewQuestionsSchema, feedback: answerFeedbackSchema };

// Thinking tokens are billed against maxOutputTokens, so leaving thinking on left
// only part of the budget for the answer and cut long JSON off mid-string.
const baseGenerationConfig = {
  temperature: 1,
  topP: 0.95,
  topK: 40,
  maxOutputTokens: 32768,
  responseMimeType: "application/json",
  thinkingConfig: { thinkingBudget: 0 },
};

const extractJson = (text) => {
  const withoutFences = text.replace(/```json/gi, "").replace(/```/g, "").trim();
  const firstBrace = withoutFences.search(/[{[]/);
  const lastBrace = Math.max(withoutFences.lastIndexOf("}"), withoutFences.lastIndexOf("]"));
  if (firstBrace === -1 || lastBrace === -1) throw new Error("The AI did not return any JSON.");
  return withoutFences.slice(firstBrace, lastBrace + 1);
};

const callOpenAiCompatible = async (endpoint, apiKey, model, prompt, responseSchema) => {
  const body = {
    model,
    messages: [
      {
        role: "user",
        content: `${prompt}\n\nReturn only valid JSON matching this exact shape: ${JSON.stringify(responseSchema)}`,
      },
    ],
    temperature: 1,
    top_p: 0.95,
    max_tokens: 16384,
    response_format: { type: "json_object" },
  };
  const post = () =>
    fetch(endpoint, {
      method: "POST",
      headers: { "content-type": "application/json", authorization: `Bearer ${apiKey}` },
      body: JSON.stringify(body),
      signal: AbortSignal.timeout(55000),
    });
  let res = await post();
  if (res.status === 400) {
    delete body.response_format;
    res = await post();
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  if (data.choices?.[0]?.finish_reason === "length") {
    const err = new Error("The AI response was cut off before it finished. Please try again.");
    err.cutOff = true;
    throw err;
  }
  const text = (data.choices || []).map((c) => c.message?.content || "").join("").trim();
  if (!text) throw new Error("empty response");
  return text;
};

const RETRYABLE = /\b(429|500|502|503|504)\b|overloaded|unavailable|fetch failed/i;
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

const generateWithRetry = async (model, prompt, attempts = 3) => {
  for (let attempt = 1; ; attempt++) {
    try {
      return await model.generateContent(prompt);
    } catch (err) {
      const retryable = RETRYABLE.test(err?.message || "");
      if (!retryable) throw err;
      if (attempt >= attempts) throw new Error("The AI service is busy right now. Please try again in a moment.");
      await sleep(1000 * 2 ** (attempt - 1));
    }
  }
};

export async function POST(req) {
  try {
    const { userId } = await auth();
    if (!userId) return NextResponse.json({ error: "Unauthorized" }, { status: 401 });

    const apiKey = process.env.GEMINI_API_KEY;
    if (!apiKey && !process.env.GROQ_API_KEY && !process.env.OPENROUTER_API_KEY) {
      return NextResponse.json({ error: "AI service is not configured." }, { status: 500 });
    }

    const quota = await consumeAiRequest(userId);
    if (!quota.allowed) {
      return NextResponse.json(
        { error: quota.global ? "The AI service is at today's capacity. Please try again tomorrow." : "Hourly AI limit reached. Please try again later." },
        { status: 429, headers: { "Retry-After": String(quota.retryAfterSeconds) } }
      );
    }

    const { kind, prompt } = await req.json();
    const responseSchema = Object.hasOwn(SCHEMAS, kind) ? SCHEMAS[kind] : null;
    if (!responseSchema || typeof prompt !== "string" || !prompt.trim()) {
      return NextResponse.json({ error: "Bad request." }, { status: 400 });
    }
    if (prompt.length > 20000) {
      return NextResponse.json({ error: "Prompt too long." }, { status: 400 });
    }

    const attempts = [];
    if (apiKey) {
      attempts.push({
        name: "gemini",
        run: async () => {
          const genAI = new GoogleGenerativeAI(apiKey);
          const model = genAI.getGenerativeModel({
            model: MODEL_NAME,
            generationConfig: { ...baseGenerationConfig, responseSchema },
          });
          const result = await generateWithRetry(model, prompt);
          const candidate = result.response?.candidates?.[0];
          if (candidate?.finishReason === "MAX_TOKENS") {
            const err = new Error("The AI response was cut off before it finished. Please try again.");
            err.cutOff = true;
            throw err;
          }
          if (candidate?.finishReason && !["STOP", "MAX_TOKENS"].includes(candidate.finishReason)) {
            throw new Error(`The AI stopped early (${candidate.finishReason}). Please try again.`);
          }
          return result.response.text();
        },
      });
    }
    for (const [envKey, endpoint, fallbackModel] of [
      ["GROQ_API_KEY", "https://api.groq.com/openai/v1/chat/completions", process.env.GROQ_MODEL || "openai/gpt-oss-120b"],
      ["OPENROUTER_API_KEY", "https://openrouter.ai/api/v1/chat/completions", process.env.OPENROUTER_MODEL || "google/gemma-4-31b-it:free"],
    ]) {
      const key = process.env[envKey];
      if (key) {
        attempts.push({
          name: envKey.toLowerCase().replace(/_api_key$/, ""),
          run: () => callOpenAiCompatible(endpoint, key, fallbackModel, prompt, responseSchema),
        });
      }
    }

    let text = null;
    let lastError = null;
    for (const attempt of attempts) {
      try {
        text = await attempt.run();
        break;
      } catch (err) {
        console.error(`[api/gemini] ${attempt.name} failed: ${err?.message || err}`);
        lastError = err;
        if (err?.cutOff) break;
      }
    }
    if (text == null) {
      return NextResponse.json(
        { error: lastError?.message || "The AI service is busy right now. Please try again in a moment." },
        { status: lastError?.cutOff ? 502 : 503 }
      );
    }
    try {
      const parsed = JSON.parse(extractJson(text));
      if (!validResponse(kind, parsed, interviewQuestionsSchema.properties.questions.minItems)) {
        return NextResponse.json({ error: "The AI returned incomplete feedback or questions. Please try again." }, { status: 502 });
      }
      return NextResponse.json(parsed);
    } catch {
      return NextResponse.json({ error: "The AI returned a malformed response. Please try again." }, { status: 502 });
    }
  } catch (err) {
    return NextResponse.json({ error: err?.message || "The AI service failed. Please try again." }, { status: 500 });
  }
}
