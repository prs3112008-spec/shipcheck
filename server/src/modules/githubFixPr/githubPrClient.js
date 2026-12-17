import crypto from 'node:crypto';
import { ALLOWED_FIX_FILES, normalizeAndValidateFixPath } from './fixBuilder.js';

const GITHUB_API_BASE = 'https://api.github.com';
const OWNER_REPO_REGEX = /^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/;
const GITHUB_TIMEOUT_MS = 15000;

let fixPrTableEnsured = false;

/**
 * Ensures the fix_prs persistence table exists with UUID foreign keys matching users, projects, and scan_runs.
 */
export async function ensureFixPrTables(pool) {
  if (fixPrTableEnsured || !pool) return;

  await pool.query(`
    CREATE TABLE IF NOT EXISTS fix_prs (
      id UUID PRIMARY KEY DEFAULT gen_random_uuid(),
      user_id UUID NOT NULL REFERENCES users(id) ON DELETE CASCADE,
      project_id UUID REFERENCES projects(id) ON DELETE SET NULL,
      scan_id UUID REFERENCES scan_runs(id) ON DELETE SET NULL,
      repo_full_name TEXT NOT NULL,
      mode TEXT NOT NULL,
      branch_name TEXT NOT NULL,
      pr_number INTEGER NOT NULL,
      pr_url TEXT NOT NULL,
      title TEXT NOT NULL,
      files_changed JSONB NOT NULL DEFAULT '[]'::jsonb,
      finding_ids JSONB NOT NULL DEFAULT '[]'::jsonb,
      status TEXT NOT NULL DEFAULT 'open',
      created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
    );
  `);

  fixPrTableEnsured = true;
}

/**
 * Validates and returns an owner/repo slug, throwing a clean 400 error if malformed.
 */
export function assertValidOwnerRepo(ownerRepo) {
  const clean = String(ownerRepo || '').trim();
  if (!OWNER_REPO_REGEX.test(clean) || clean.includes('..')) {
    const err = new Error('Repository must be a valid owner/repo slug.');
    err.statusCode = 400;
    err.code = 'INVALID_REPO';
    throw err;
  }
  return clean;
}

/**
 * Builds a unique, non-colliding Git branch name under shipcheck/.
 */
export function buildFixBranchName({ mode = 'single', label = 'fix', now = new Date() } = {}) {
  const safeDate = now instanceof Date && !Number.isNaN(now.getTime()) ? now : new Date();
  const stamp = safeDate
    .toISOString()
    .replace(/[-:T]/g, '')
    .slice(0, 12);
  const rand = crypto.randomBytes(2).toString('hex');

  if (mode === 'consolidated') {
    return `shipcheck/security-fixes-${stamp}-${rand}`;
  }

  const slug = String(label || 'fix')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 28) || 'fix';

  return `shipcheck/fix-${slug}-${stamp}-${rand}`;
}

/**
 * Maps GitHub REST/Git Data API errors into structured HTTP errors without exposing tokens.
 */
export function mapGithubApiError(status, payload = null, fallbackMessage = 'GitHub API request failed.') {
  const ghMsg = typeof payload?.message === 'string' ? payload.message : '';
  const err = new Error(fallbackMessage);

  if (status === 401) {
    err.statusCode = 401;
    err.code = 'GITHUB_REAUTH_REQUIRED';
    err.message = 'GitHub authorization expired or was revoked. Please reconnect GitHub.';
    return err;
  }
  if (status === 403) {
    err.statusCode = 403;
    err.code = 'GITHUB_PERMISSION_DENIED';
    err.message =
      'Connected GitHub token needs write (repo) permission on this repository. Reconnect GitHub or choose a writable repo.';
    return err;
  }
  if (status === 404) {
    err.statusCode = 404;
    err.code = 'REPO_NOT_FOUND';
    err.message = 'Repository or default branch was not found on GitHub.';
    return err;
  }
  if (status === 422) {
    err.statusCode = 422;
    err.code = 'GITHUB_CONFLICT';
    err.message = ghMsg
      ? `GitHub rejected the branch or Pull Request request: ${ghMsg}`
      : 'GitHub conflict while creating branch or Pull Request.';
    return err;
  }
  if (status === 429) {
    err.statusCode = 429;
    err.code = 'GITHUB_RATE_LIMITED';
    err.message = 'GitHub API rate limit reached. Please retry in a few moments.';
    return err;
  }

  err.statusCode = 502;
  err.code = 'GITHUB_API_ERROR';
  err.message = ghMsg ? `GitHub error (${status}): ${ghMsg}` : fallbackMessage;
  return err;
}

async function githubFetchJson(token, apiPath, options = {}, fetchImpl = fetch) {
  const cleanToken = String(token || '').trim();
  if (!cleanToken) {
    const err = new Error('GitHub access token is required.');
    err.statusCode = 401;
    err.code = 'GITHUB_REAUTH_REQUIRED';
    throw err;
  }

  const url = `${GITHUB_API_BASE}${apiPath}`;
  const response = await fetchImpl(url, {
    method: options.method || 'GET',
    headers: {
      Authorization: `Bearer ${cleanToken}`,
      Accept: 'application/vnd.github+json',
      'X-GitHub-Api-Version': '2022-11-28',
      'User-Agent': 'ShipCheck',
      ...(options.body !== undefined ? { 'Content-Type': 'application/json' } : {}),
    },
    body: options.body !== undefined ? JSON.stringify(options.body) : undefined,
    signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
  });

  const payload = await response.json().catch(() => ({}));
  if (!response.ok) {
    throw mapGithubApiError(response.status, payload);
  }
  return payload;
}

/**
 * Inspects a GitHub repository's metadata, file tree paths, and existing allowlisted config files.
 */
export async function inspectTargetRepo(
  token,
  ownerRepo,
  candidatePaths = [...ALLOWED_FIX_FILES],
  { fetchImpl = fetch } = {}
) {
  const slug = assertValidOwnerRepo(ownerRepo);
  const repoMeta = await githubFetchJson(token, `/repos/${slug}`, {}, fetchImpl);

  const defaultBranch = String(repoMeta?.default_branch || 'main');
  const isPrivate = Boolean(repoMeta?.private);
  const canPush = Boolean(repoMeta?.permissions?.push || repoMeta?.permissions?.admin);

  const refData = await githubFetchJson(
    token,
    `/repos/${slug}/git/ref/heads/${encodeURIComponent(defaultBranch)}`,
    {},
    fetchImpl
  );
  const baseCommitSha = String(refData?.object?.sha || '');
  if (!baseCommitSha) {
    const err = new Error('Unable to resolve default branch HEAD commit.');
    err.statusCode = 502;
    throw err;
  }

  const commitData = await githubFetchJson(
    token,
    `/repos/${slug}/git/commits/${baseCommitSha}`,
    {},
    fetchImpl
  );
  const baseTreeSha = String(commitData?.tree?.sha || '');

  let repoPaths = [];
  if (baseTreeSha) {
    try {
      const treeData = await githubFetchJson(
        token,
        `/repos/${slug}/git/trees/${baseTreeSha}?recursive=1`,
        {},
        fetchImpl
      );
      if (Array.isArray(treeData?.tree)) {
        repoPaths = treeData.tree
          .map((item) => String(item?.path || ''))
          .filter(Boolean)
          .slice(0, 2000);
      }
    } catch {
      repoPaths = [];
    }
  }

  const repoPathSet = new Set(repoPaths);
  const existingFiles = {};
  const safeCandidates = (Array.isArray(candidatePaths) ? candidatePaths : [])
    .map((p) => normalizeAndValidateFixPath(p))
    .filter(Boolean);

  await Promise.all(
    safeCandidates.map(async (filePath) => {
      if (repoPathSet.size > 0 && !repoPathSet.has(filePath)) {
        return;
      }
      const encodedPath = filePath
        .split('/')
        .map((segment) => encodeURIComponent(segment))
        .join('/');
      const url = `${GITHUB_API_BASE}/repos/${slug}/contents/${encodedPath}?ref=${encodeURIComponent(
        defaultBranch
      )}`;
      const res = await fetchImpl(url, {
        method: 'GET',
        headers: {
          Authorization: `Bearer ${token}`,
          Accept: 'application/vnd.github+json',
          'X-GitHub-Api-Version': '2022-11-28',
          'User-Agent': 'ShipCheck',
        },
        signal: AbortSignal.timeout(GITHUB_TIMEOUT_MS),
      });

      if (res.status === 404) {
        return;
      }
      if (!res.ok) {
        const body = await res.json().catch(() => ({}));
        throw mapGithubApiError(res.status, body);
      }

      const fileData = await res.json().catch(() => null);
      if (fileData?.encoding === 'base64' && typeof fileData.content === 'string') {
        existingFiles[filePath] = Buffer.from(
          fileData.content.replace(/\s+/g, ''),
          'base64'
        ).toString('utf8');
      }
    })
  );

  return {
    ownerRepo: slug,
    defaultBranch,
    isPrivate,
    canPush,
    baseCommitSha,
    baseTreeSha,
    repoPaths,
    existingFiles,
  };
}

/**
 * Creates a single atomic commit on a new branch via GitHub Git Data API and opens a Pull Request.
 */
export async function openAtomicFixPr(
  {
    token,
    ownerRepo,
    defaultBranch,
    baseCommitSha,
    baseTreeSha,
    branchName,
    commitMessage,
    prTitle,
    prBody,
    changes,
  },
  { fetchImpl = fetch } = {}
) {
  const slug = assertValidOwnerRepo(ownerRepo);
  if (!Array.isArray(changes) || changes.length === 0) {
    const err = new Error('No file changes supplied for Pull Request.');
    err.statusCode = 400;
    throw err;
  }

  const treeEntries = [];
  for (const change of changes) {
    const safePath = normalizeAndValidateFixPath(change.path);
    if (!safePath) {
      const err = new Error(`Blocked disallowed path: ${change.path}`);
      err.statusCode = 400;
      throw err;
    }

    const blob = await githubFetchJson(
      token,
      `/repos/${slug}/git/blobs`,
      {
        method: 'POST',
        body: {
          content: change.content,
          encoding: 'utf-8',
        },
      },
      fetchImpl
    );

    treeEntries.push({
      path: safePath,
      mode: '100644',
      type: 'blob',
      sha: blob.sha,
    });
  }

  const tree = await githubFetchJson(
    token,
    `/repos/${slug}/git/trees`,
    {
      method: 'POST',
      body: {
        base_tree: baseTreeSha,
        tree: treeEntries,
      },
    },
    fetchImpl
  );

  const commit = await githubFetchJson(
    token,
    `/repos/${slug}/git/commits`,
    {
      method: 'POST',
      body: {
        message: commitMessage,
        tree: tree.sha,
        parents: [baseCommitSha],
      },
    },
    fetchImpl
  );

  await githubFetchJson(
    token,
    `/repos/${slug}/git/refs`,
    {
      method: 'POST',
      body: {
        ref: `refs/heads/${branchName}`,
        sha: commit.sha,
      },
    },
    fetchImpl
  );

  const pr = await githubFetchJson(
    token,
    `/repos/${slug}/pulls`,
    {
      method: 'POST',
      body: {
        title: prTitle,
        head: branchName,
        base: defaultBranch,
        body: prBody,
      },
    },
    fetchImpl
  );

  return {
    prNumber: Number(pr.number),
    prUrl: String(pr.html_url),
    title: String(pr.title || prTitle),
    branchName,
    status: String(pr.state || 'open'),
    commitSha: commit.sha,
  };
}
