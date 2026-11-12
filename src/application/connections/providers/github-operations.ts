import { createHash } from 'node:crypto';
import { z } from 'zod';
import type { ConnectionHttpRequest } from '@limea/plugin-api';
import { ConnectionError, GITHUB_PLUGIN_ID } from '../../../shared/contracts/connections.ts';
import { pluginToolName } from '../../../harness/ports/plugin-tool-name.ts';

export const githubOrigin = 'https://api.github.com';
const writeTool = pluginToolName(GITHUB_PLUGIN_ID, 'write');
export const isGithubWriteTool = (name: string) => name === writeTool;
const segment = '[A-Za-z0-9_.-]+';
const repository = `/repos/${segment}/${segment}`;
const encodedRef = '(?:[A-Za-z0-9_.-]|%[0-9A-Fa-f]{2})+';
// Indices address decoded path segments after the leading slash.
const refReadRoutes = [
  [new RegExp(`^${repository}/branches/${encodedRef}$`), 4],
  [
    new RegExp(
      `^${repository}/commits/${encodedRef}(?:/(?:comments|pulls|status|statuses|check-runs))?$`,
    ),
    4,
  ],
  [new RegExp(`^${repository}/compare/${encodedRef}\\.\\.\\.${encodedRef}$`), 4],
  [new RegExp(`^${repository}/releases/tags/${encodedRef}$`), 5],
] as const;
const readRoutes = [
  /^\/user(?:\/installations(?:\/\d+\/repositories)?)?$/,
  /^\/search\/(?:repositories|issues|code|commits)$/,
  new RegExp(`^${repository}$`),
  new RegExp(`^${repository}/(?:contents(?:/.*)?|readme|branches|tags|commits)$`),
  new RegExp(
    `^${repository}/(?:issues(?:/\\d+(?:/(?:comments|events|labels))?|/comments/\\d+)?|pulls(?:/\\d+(?:/(?:files|commits|reviews|comments|requested_reviewers))?|/comments/\\d+)?|labels|milestones)$`,
  ),
  new RegExp(
    `^${repository}/actions/(?:runs(?:/\\d+(?:/(?:jobs|attempts/\\d+))?)?|workflows(?:/${segment}(?:/runs)?)?|jobs/\\d+)$`,
  ),
  new RegExp(
    `^${repository}/(?:releases(?:/(?:latest|\\d+))?|deployments(?:/\\d+(?:/statuses)?)?|environments(?:/${segment})?|pages)$`,
  ),
];
const writeRoutes = [
  ['POST', /^\/(?:user|orgs\/[A-Za-z0-9_-]+)\/repos$/],
  [
    'POST',
    new RegExp(
      `^${repository}/(?:issues|pulls|issues/\\d+/comments|pulls/\\d+/(?:reviews|comments)|releases|git/(?:refs|commits|trees)|actions/workflows/${segment}/dispatches|actions/runs/\\d+/(?:rerun|cancel)|deployments(?:/\\d+/statuses)?)$`,
    ),
  ],
  [
    'PATCH',
    new RegExp(
      `^${repository}/(?:issues/\\d+|pulls/\\d+|issues/comments/\\d+|pulls/comments/\\d+|releases/\\d+|git/refs/.+)$`,
    ),
  ],
  ['PUT', new RegExp(`^${repository}/(?:pulls/\\d+/merge|contents/.+)$`)],
  ['DELETE', new RegExp(`^${repository}/contents/.+$`)],
] as const;

function checkPath(path: string, refIndex?: number) {
  if (
    !path.startsWith('/') ||
    path.length > 1024 ||
    /[?#\\]/.test(path) ||
    [...path].some((c) => c.charCodeAt(0) <= 32)
  )
    throw new Error();
  for (const [index, part] of path.split('/').slice(1).entries()) {
    const value = decodeURIComponent(part);
    for (const component of index === refIndex ? value.split('/') : [value]) {
      if (
        !component ||
        component === '.' ||
        component === '..' ||
        /[%/\\?#]/.test(component) ||
        [...component].some((c) => c.charCodeAt(0) < 32 || c.charCodeAt(0) === 127)
      )
        throw new Error();
    }
  }
}
export function checkGithubRead(input: ConnectionHttpRequest): 'search' | 'page' {
  try {
    const url = new URL(input.url);
    if (
      input.provider !== 'github' ||
      input.method !== 'GET' ||
      input.body !== undefined ||
      Object.keys(input.headers ?? {}).length ||
      url.origin !== githubOrigin ||
      url.username ||
      url.password ||
      url.hash ||
      input.url.length > 4096
    )
      throw new Error();
    const refRoute = refReadRoutes.find(([route]) => route.test(url.pathname));
    checkPath(url.pathname, refRoute?.[1]);
    if (!refRoute && !readRoutes.some((route) => route.test(url.pathname))) throw new Error();
    const pairs = [...url.searchParams];
    if (pairs.length > 20 || new Set(pairs.map(([key]) => key)).size !== pairs.length)
      throw new Error();
    for (const [key, value] of pairs) {
      if (!/^[a-z_]+$/.test(key) || value.length > 1000) throw new Error();
      if (key === 'per_page' && !/^(?:[1-9]|[12][0-9]|30)$/.test(value)) throw new Error();
      if (key === 'page' && !/^[1-9][0-9]{0,4}$/.test(value)) throw new Error();
    }
    return url.pathname.startsWith('/search/') ? 'search' : 'page';
  } catch {
    throw new ConnectionError('connection-invalid-read');
  }
}
export function canonicalGithubWrite(raw: unknown) {
  try {
    const value = z
      .strictObject({
        method: z.enum(['POST', 'PATCH', 'PUT', 'DELETE']),
        path: z.string(),
        body: z.record(z.string(), z.unknown()).optional(),
      })
      .parse(raw);
    checkPath(value.path);
    if (!writeRoutes.some(([method, route]) => method === value.method && route.test(value.path)))
      throw new Error();
    const bodyText = value.body === undefined ? undefined : JSON.stringify(value.body);
    if (bodyText && Buffer.byteLength(bodyText) > 24000) throw new Error();
    const hash = createHash('sha256')
      .update(JSON.stringify([value.method, value.path, bodyText ?? null]))
      .digest('hex');
    return { ...value, bodyText, hash };
  } catch {
    throw new ConnectionError('connection-invalid-write');
  }
}
export function resolveGithubToolWrite(name: string, input: unknown) {
  if (!isGithubWriteTool(name)) throw new ConnectionError('connection-write-denied');
  return canonicalGithubWrite(input);
}
