// A stand-in for the host: records requests and answers in order. No test reaches a network.
import { readFileSync } from 'node:fs';

export const fixture = (name) => JSON.parse(readFileSync(new URL(`../fixtures/providers/${name}`, import.meta.url), 'utf8'));

export function host(responses, terms = [], runs = []) {
  const seen = [], asked = [], ran = [];
  return {
    seen,
    asked,
    ran,
    program: async (request) => {
      ran.push(request);
      const next = typeof runs === 'function' ? runs(request, ran.length - 1) : runs[ran.length - 1];
      if (next === undefined || next instanceof Error) throw next ?? null;
      return next;
    },
    http: async (request) => {
      seen.push(request);
      const next = typeof responses === 'function' ? responses(request, seen.length - 1) : responses[seen.length - 1];
      // As in QuickJS: a provider that cannot be reached, or a dropped call, rejects the promise.
      if (next === undefined || next instanceof Error) throw next ?? null;
      return { status: next.status, body: typeof next.body === 'string' ? next.body : JSON.stringify(next.body) };
    },
    terminology: async (request) => {
      asked.push(request);
      return { terms };
    },
  };
}
export const failure = (code, item) => ({ status: 'error', error: { code, ...(item ? { location: { item } } : {}) } });
export const SECRETS = /sk-test|SECRET-TEXT/;
