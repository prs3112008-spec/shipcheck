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

/**
 * Generates structured JSON output using the first available Gemini model.
 */
export async function generateStructuredJson({ systemInstruction, prompt }) {
  if (!process.env.GEMINI_API_KEY) {
    throw new Error('GEMINI_API_KEY is not configured on the server');
  }

  let lastError;

  for (const modelName of MODEL_CANDIDATES) {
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
      // If this model ID isn't enabled for the API key (404), try the next candidate
      if (err?.status === 404 || String(err?.message).includes('404')) {
        continue;
      }
      throw err;
    }
  }

  throw lastError || new Error('No compatible Gemini model responded');
}
