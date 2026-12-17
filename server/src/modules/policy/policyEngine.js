import fs from 'node:fs/promises';
import path from 'node:path';

export const MAX_POLICY_BYTES = 16 * 1024;
const VALID_FAIL_ON_SEVERITIES = new Set(['critical', 'high', 'medium', 'low']);
const ALLOWED_TOP_LEVEL_KEYS = new Set([
  'version',
  'min_score',
  'fail_on',
  'ignore_findings',
  'checks',
]);
const ALLOWED_CHECK_KEYS = new Set(['require_env_example', 'require_seo_tags']);
const ALLOWED_IGNORE_KEYS = new Set(['rule', 'path', 'title', 'reason', 'expires']);

function stripCommentAndQuotes(raw) {
  let text = String(raw || '').trim();
  // Strip inline comment only outside quotes
  let inSingle = false;
  let inDouble = false;
  for (let i = 0; i < text.length; i += 1) {
    const ch = text[i];
    if (ch === "'" && !inDouble) inSingle = !inSingle;
    else if (ch === '"' && !inSingle) inDouble = !inDouble;
    else if (ch === '#' && !inSingle && !inDouble && (i === 0 || /\s/.test(text[i - 1]))) {
      text = text.slice(0, i).trim();
      break;
    }
  }
  if (
    (text.startsWith('"') && text.endsWith('"') && text.length >= 2) ||
    (text.startsWith("'") && text.endsWith("'") && text.length >= 2)
  ) {
    return text.slice(1, -1);
  }
  return text;
}

function parseBooleanValue(val) {
  const lower = String(val || '').trim().toLowerCase();
  if (lower === 'true') return true;
  if (lower === 'false') return false;
  return null;
}

function parseInlineArray(raw) {
  const trimmed = String(raw || '').trim();
  if (!trimmed.startsWith('[') || !trimmed.endsWith(']')) return null;
  const inner = trimmed.slice(1, -1).trim();
  if (!inner) return [];
  return inner
    .split(',')
    .map((part) => stripCommentAndQuotes(part))
    .filter(Boolean);
}

/**
 * Safely parses a strict line-based YAML subset for `.shipcheck.yml` without eval or anchors/tags.
 */
export function parseShipCheckPolicyYaml(rawText) {
  const text = String(rawText ?? '');
  const warnings = [];

  if (Buffer.byteLength(text, 'utf8') > MAX_POLICY_BYTES) {
    return {
      valid: false,
      policy: null,
      warnings: [`.shipcheck.yml exceeds the 16 KB limit and was ignored.`],
    };
  }

  if (/(?:^|\s)!![a-zA-Z0-9_-]+|(?:^|\s)[&*][A-Za-z0-9_-]+/.test(text)) {
    return {
      valid: false,
      policy: null,
      warnings: ['YAML tags (!!), anchors (&), and aliases (*) are disallowed in .shipcheck.yml.'],
    };
  }

  const lines = text.replace(/\r\n/g, '\n').split('\n');
  const policy = {
    version: 1,
    minScore: null,
    failOn: null,
    ignoreFindings: [],
    checks: {},
  };

  let currentSection = null;
  let currentIgnoreItem = null;

  const finalizeIgnoreItem = () => {
    if (!currentIgnoreItem) return;
    policy.ignoreFindings.push(currentIgnoreItem);
    currentIgnoreItem = null;
  };

  for (let i = 0; i < lines.length; i += 1) {
    const rawLine = lines[i];
    const trimmed = rawLine.trim();
    if (!trimmed || trimmed.startsWith('#')) continue;

    const indent = rawLine.match(/^\s*/)?.[0]?.length || 0;

    if (indent === 0) {
      finalizeIgnoreItem();
      currentSection = null;

      const kvMatch = trimmed.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
      if (!kvMatch) {
        warnings.push(`Line ${i + 1}: unable to parse top-level entry cleanly.`);
        continue;
      }

      const key = kvMatch[1].toLowerCase();
      const rawVal = kvMatch[2];

      if (!ALLOWED_TOP_LEVEL_KEYS.has(key)) {
        warnings.push(`Unknown top-level key "${kvMatch[1]}" in .shipcheck.yml.`);
        continue;
      }

      if (key === 'version') {
        const parsedVer = Number(stripCommentAndQuotes(rawVal));
        if (parsedVer !== 1) {
          warnings.push(`Unsupported .shipcheck.yml version "${stripCommentAndQuotes(rawVal)}"; expected 1.`);
        } else {
          policy.version = 1;
        }
      } else if (key === 'min_score') {
        const num = Number(stripCommentAndQuotes(rawVal));
        if (!Number.isFinite(num) || num < 0 || num > 100) {
          warnings.push(`Invalid min_score "${stripCommentAndQuotes(rawVal)}"; expected 0–100.`);
        } else {
          policy.minScore = Math.round(num);
        }
      } else if (key === 'fail_on') {
        const cleanVal = stripCommentAndQuotes(rawVal);
        if (!cleanVal) {
          currentSection = 'fail_on';
          policy.failOn = [];
        } else {
          const inlineArr = parseInlineArray(rawVal);
          if (!inlineArr) {
            warnings.push(`fail_on must be a YAML list (e.g., [critical, high]).`);
          } else {
            policy.failOn = [];
            for (const item of inlineArr) {
              const sev = item.toLowerCase();
              if (VALID_FAIL_ON_SEVERITIES.has(sev)) {
                policy.failOn.push(sev);
              } else {
                warnings.push(`Unknown severity "${item}" in fail_on.`);
              }
            }
          }
        }
      } else if (key === 'ignore_findings') {
        const cleanVal = stripCommentAndQuotes(rawVal);
        if (!cleanVal) {
          currentSection = 'ignore_findings';
        } else if (cleanVal === '[]') {
          policy.ignoreFindings = [];
        } else {
          warnings.push('ignore_findings must be a YAML sequence of rule objects.');
        }
      } else if (key === 'checks') {
        currentSection = 'checks';
      }
      continue;
    }

    // Nested items
    if (currentSection === 'fail_on') {
      const bulletMatch = trimmed.match(/^-\s+(.+)$/);
      if (!bulletMatch) {
        warnings.push(`Line ${i + 1}: expected "- <severity>" inside fail_on.`);
        continue;
      }
      const sev = stripCommentAndQuotes(bulletMatch[1]).toLowerCase();
      if (VALID_FAIL_ON_SEVERITIES.has(sev)) {
        policy.failOn.push(sev);
      } else {
        warnings.push(`Unknown severity "${sev}" in fail_on.`);
      }
    } else if (currentSection === 'checks') {
      const kvMatch = trimmed.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
      if (!kvMatch) {
        warnings.push(`Line ${i + 1}: invalid check toggle entry.`);
        continue;
      }
      const chkKey = kvMatch[1].toLowerCase();
      if (!ALLOWED_CHECK_KEYS.has(chkKey)) {
        warnings.push(`Unknown check toggle "${kvMatch[1]}" in checks.`);
        continue;
      }
      const boolVal = parseBooleanValue(stripCommentAndQuotes(kvMatch[2]));
      if (boolVal === null) {
        warnings.push(`Check "${kvMatch[1]}" requires a boolean true/false.`);
      } else {
        policy.checks[chkKey] = boolVal;
      }
    } else if (currentSection === 'ignore_findings') {
      if (trimmed.startsWith('-')) {
        finalizeIgnoreItem();
        currentIgnoreItem = {};
        const afterDash = trimmed.slice(1).trim();
        if (afterDash) {
          const kvMatch = afterDash.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
          if (kvMatch) {
            const subKey = kvMatch[1].toLowerCase();
            if (ALLOWED_IGNORE_KEYS.has(subKey)) {
              currentIgnoreItem[subKey] = stripCommentAndQuotes(kvMatch[2]);
            } else {
              warnings.push(`Unknown ignore_findings key "${kvMatch[1]}".`);
            }
          }
        }
      } else if (currentIgnoreItem) {
        const kvMatch = trimmed.match(/^([A-Za-z0-9_-]+)\s*:\s*(.*)$/);
        if (kvMatch) {
          const subKey = kvMatch[1].toLowerCase();
          if (ALLOWED_IGNORE_KEYS.has(subKey)) {
            currentIgnoreItem[subKey] = stripCommentAndQuotes(kvMatch[2]);
          } else {
            warnings.push(`Unknown ignore_findings key "${kvMatch[1]}".`);
          }
        }
      }
    }
  }

  finalizeIgnoreItem();

  return {
    valid: true,
    policy,
    warnings,
  };
}

function matchesIgnoreRule(finding, rule) {
  const titleText = String(finding?.title || '').toLowerCase();
  const locText = String(finding?.target_location || '').toLowerCase();
  const ruleText = `${finding?.cweId || ''} ${finding?.module || ''} ${finding?.title || ''}`.toLowerCase();

  let hasMatcher = false;
  if (rule.rule) {
    hasMatcher = true;
    if (!ruleText.includes(String(rule.rule).toLowerCase())) return false;
  }
  if (rule.path) {
    hasMatcher = true;
    if (!locText.includes(String(rule.path).toLowerCase())) return false;
  }
  if (rule.title) {
    hasMatcher = true;
    if (!titleText.includes(String(rule.title).toLowerCase())) return false;
  }

  return hasMatcher;
}

/**
 * Evaluates scan findings & readiness score against parsed `.shipcheck.yml` policy rules.
 * Never deletes findings; transparently marks ignored items with `policyIgnored` and `policyReason`.
 */
export function evaluatePolicy({
  findings = [],
  overallScore = 100,
  policyParseResult = null,
  now = new Date(),
} = {}) {
  const list = Array.isArray(findings) ? findings : [];
  if (!policyParseResult || !policyParseResult.valid || !policyParseResult.policy) {
    return {
      findings: list,
      policy: {
        found: Boolean(policyParseResult),
        passed: true,
        minScore: null,
        failOn: [],
        ignoredCount: 0,
        expiredIgnoresCount: 0,
        violations: [],
        warnings: policyParseResult?.warnings ? [...policyParseResult.warnings] : [],
        checks: {},
      },
    };
  }

  const { policy } = policyParseResult;
  const warnings = [...(policyParseResult.warnings || [])];
  const todayUtc = (now instanceof Date ? now : new Date(now)).toISOString().slice(0, 10);

  const activeIgnoreRules = [];
  let expiredIgnoresCount = 0;

  for (const rule of policy.ignoreFindings || []) {
    const reason = String(rule?.reason || '').trim();
    if (!reason) {
      warnings.push(
        `Skipped ignore_findings entry (${rule?.title || rule?.rule || rule?.path || 'unnamed'}) because a non-empty reason is required.`
      );
      continue;
    }

    if (!rule?.rule && !rule?.path && !rule?.title) {
      warnings.push(`Skipped ignore_findings entry "${reason}" because rule, path, or title matcher is required.`);
      continue;
    }

    if (rule.expires) {
      if (!/^\d{4}-\d{2}-\d{2}$/.test(rule.expires)) {
        warnings.push(`Invalid expires date "${rule.expires}" in ignore_findings; expected YYYY-MM-DD.`);
        continue;
      }
      if (rule.expires < todayUtc) {
        expiredIgnoresCount += 1;
        warnings.push(
          `Policy ignore expired on ${rule.expires} (${rule.title || rule.rule || rule.path}): finding is active again.`
        );
        continue;
      }
    }

    activeIgnoreRules.push({ ...rule, reason });
  }

  let ignoredCount = 0;
  const evaluatedFindings = list.map((finding) => {
    const matched = activeIgnoreRules.find((rule) => matchesIgnoreRule(finding, rule));
    if (!matched) return finding;
    ignoredCount += 1;
    return {
      ...finding,
      policyIgnored: true,
      policyReason: matched.reason,
    };
  });

  const violations = [];
  if (typeof policy.minScore === 'number' && overallScore < policy.minScore) {
    violations.push(
      `Readiness score ${overallScore}/100 is below .shipcheck.yml min_score ${policy.minScore}/100.`
    );
  }

  const failOnSet = new Set(Array.isArray(policy.failOn) ? policy.failOn : []);
  if (failOnSet.size > 0) {
    for (const sev of ['critical', 'high', 'medium', 'low']) {
      if (!failOnSet.has(sev)) continue;
      const matchingActive = evaluatedFindings.filter(
        (f) => !f.policyIgnored && String(f?.severity || '').toLowerCase() === sev
      );
      if (matchingActive.length > 0) {
        violations.push(
          `${matchingActive.length} active ${sev.toUpperCase()} finding${
            matchingActive.length === 1 ? '' : 's'
          } violated fail_on policy.`
        );
      }
    }
  }

  return {
    findings: evaluatedFindings,
    policy: {
      found: true,
      passed: violations.length === 0,
      minScore: policy.minScore,
      failOn: Array.isArray(policy.failOn) ? policy.failOn : [],
      ignoredCount,
      expiredIgnoresCount,
      violations,
      warnings,
      checks: policy.checks || {},
    },
  };
}

/**
 * Safely reads `.shipcheck.yml` from an extracted repository root and evaluates policy gates.
 */
export async function readAndEvaluateRepoPolicy({
  projectRoot,
  findings = [],
  overallScore = 100,
  now = new Date(),
} = {}) {
  if (!projectRoot) {
    return evaluatePolicy({ findings, overallScore, policyParseResult: null, now });
  }

  const policyPath = path.join(projectRoot, '.shipcheck.yml');
  try {
    const stat = await fs.stat(policyPath);
    if (!stat.isFile()) {
      return evaluatePolicy({ findings, overallScore, policyParseResult: null, now });
    }
    if (stat.size > MAX_POLICY_BYTES) {
      return evaluatePolicy({
        findings,
        overallScore,
        policyParseResult: {
          valid: false,
          policy: null,
          warnings: ['.shipcheck.yml exceeds the 16 KB file limit and was ignored.'],
        },
        now,
      });
    }
    const rawContent = await fs.readFile(policyPath, 'utf8');
    const parsed = parseShipCheckPolicyYaml(rawContent);
    return evaluatePolicy({ findings, overallScore, policyParseResult: parsed, now });
  } catch (err) {
    if (err?.code === 'ENOENT') {
      return evaluatePolicy({ findings, overallScore, policyParseResult: null, now });
    }
    return evaluatePolicy({
      findings,
      overallScore,
      policyParseResult: {
        valid: false,
        policy: null,
        warnings: [`Failed to read .shipcheck.yml: ${err.message}`],
      },
      now,
    });
  }
}
