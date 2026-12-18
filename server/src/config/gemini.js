import { GoogleGenerativeAI } from '@google/generative-ai';
import dotenv from 'dotenv';

dotenv.config();

if (!process.env.GEMINI_API_KEY) {
  console.warn('WARNING: GEMINI_API_KEY is missing in .env. AI features will fail until configured.');
}

const genAI = new GoogleGenerativeAI(process.env.GEMINI_API_KEY || '');

// Active free-tier Gemini models in priority order (handles key-specific model availability)
const MODEL_CANDIDATES = [
  process.env.GEMINI_MODEL,
  'gemini-3.5-flash-lite',
  'gemini-3.6-flash',
  'gemini-3.8-flash',
  'gemini-2.5-flash-lite',
].filter(Boolean);

function isTransientGeminiError(err) {
  const status = Number(err?.status || err?.statusCode);
  if (status === 502 || status === 503 || status === 504) return true;
  const msg = String(err?.message || '');
  return /\b(?:502|503|504)\b|service unavailable|high demand|overloaded|temporarily unavailable|try again/i.test(
    msg
  );
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/**
 * Generates structured JSON output using the first available Gemini model.
 */
export async function generateStructuredJson({ systemInstruction, prompt, retryDelayMs = 500 }) {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY is not configured on the server');
  }

  let lastError;

  for (const modelName of MODEL_CANDIDATES) {
    for (let attempt = 0; attempt < 2; attempt += 1) {
      try {
        const model = genAI.getGenerativeModel({
          model: modelName,
          systemInstruction,
          generationConfig: {
            responseMimeType: 'application/json',
          },
        });

        const result = await model.generateContent(prompt);
        const text = result.response.text();

        try {
          return JSON.parse(text);
        } catch {
          const cleaned = text.replace(/^```json\s*/i, '').replace(/```\s*$/i, '').trim();
          return JSON.parse(cleaned);
        }
      } catch (err) {
        lastError = err;
        console.error(
          `[Gemini] Request failed on ${modelName} (attempt ${attempt + 1}):`,
          err?.message || err
        );

        // If this model ID isn't enabled for the API key (404), immediately try next candidate
        if (err?.status === 404 || String(err?.message).includes('404')) {
          break;
        }

        if (isTransientGeminiError(err)) {
          if (attempt === 0) {
            await sleep(retryDelayMs);
            continue;
          }
          // After quick retry on transient 5xx, try next fallback model candidate
          break;
        }

        throw err;
      }
    }
  }

  throw lastError || new Error('No compatible Gemini model responded');
}
