import AdmZip from 'adm-zip';
import { generateStructuredJson } from '../../config/gemini.js';

const REQUIRED_DOCS = ['prd', 'architecture', 'rules', 'phases', 'design', 'memory'];

const DOC_FILENAMES = {
  prd: 'PRD.md',
  architecture: 'Architecture.md',
  rules: 'Rules.md',
  phases: 'Phases.md',
  design: 'Design.md',
  memory: 'Memory.md',
};

const SYSTEM_INSTRUCTION = `You are a Principal Full-Stack Architect and DevSecOps Engineer.
Your job is to generate a complete, production-ready 6-document project blueprint for developers using AI coding assistants.

Return ONLY valid JSON with these exact 6 string keys:
- "prd": Complete PRD.md (Problem statement, target users, user stories, functional & non-functional requirements, out-of-scope V1 boundaries).
- "architecture": Complete Architecture.md (Folder structure, tech stack choices, REST/API route contracts, PostgreSQL database schema with indexes and foreign keys, data flow).
- "rules": Complete Rules.md (Strict coding standards and non-negotiable security guardrails: parameterized SQL queries only, Zod/schema input validation on every endpoint, JWT auth & ownership checks to prevent IDOR, rate limiting, SSRF & path-traversal defenses, zero hardcoded secrets).
- "phases": Complete Phases.md (Step-by-step build roadmap broken into V1 MVP milestones, verification commands, and V2 future enhancements).
- "design": Complete Design.md (Utility-first, authentic developer-crafted UI/UX system—avoid generic AI-template clutter; define color tokens, typography, responsive mobile/desktop layout, plus explicit Loading, Empty, and Error states for every screen).
- "memory": Complete Memory.md (Living AI context file with Project Identity, Locked Stack Decisions, Database Schema Summary, Current Build Status checklist, and Known Constraints so AI editors stay aligned across sessions).

Write thorough, concrete, implementation-ready Markdown inside each JSON field. Never use placeholder text like "TBD" or "TODO".`;

/**
 * Calls Gemini 2.5 Flash to generate all 6 structured Markdown blueprint documents.
 */
export async function generateBlueprintDocs({ appName, description, stack = '', features = [] }) {
  const featureList =
    Array.isArray(features) && features.length > 0
      ? features.map((f, i) => `${i + 1}. ${f}`).join('\n')
      : 'Standard authentication, core CRUD workflow, responsive dashboard, and security hardening.';

  const prompt = `Generate the 6-document Markdown engineering blueprint for this application:

- **Application Name:** ${appName}
- **Core Idea & Description:** ${description}
- **Preferred Tech Stack:** ${stack || 'Modern full-stack web architecture (React + Node.js/Express + PostgreSQL)'}
- **Required Features:**
${featureList}

Make sure every document references "${appName}" specifically, includes concrete schemas/endpoints/rules tailored to these exact features, and enforces production security from day one.`;

  const docs = await generateStructuredJson({
    systemInstruction: SYSTEM_INSTRUCTION,
    prompt,
    temperature: 0.25,
  });

  // Verify all 6 documents were returned as non-empty strings
  for (const key of REQUIRED_DOCS) {
    if (typeof docs?.[key] !== 'string' || docs[key].trim().length < 50) {
      throw new Error(`Gemini returned an incomplete "${key}" document. Please try again.`);
    }
  }

  return {
    prd: docs.prd.trim(),
    architecture: docs.architecture.trim(),
    rules: docs.rules.trim(),
    phases: docs.phases.trim(),
    design: docs.design.trim(),
    memory: docs.memory.trim(),
  };
}

/**
 * Bundles the 6 Markdown strings into an in-memory ZIP Buffer.
 */
export function buildBlueprintZip(appName, docs) {
  const zip = new AdmZip();

  for (const key of REQUIRED_DOCS) {
    const filename = DOC_FILENAMES[key];
    const content = docs[key] || '';
    zip.addFile(filename, Buffer.from(content, 'utf8'));
  }

  const safeSlug =
    appName
      .toLowerCase()
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-+|-+$/g, '') || 'project';

  return {
    filename: `${safeSlug}-blueprint.zip`,
    buffer: zip.toBuffer(),
  };
}
