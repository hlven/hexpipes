import { describe, expect, it } from 'vitest';
import { serializePipe } from '@hexpipes/engine';
import { extractRecords, importPipeText, looksLikePipe } from '../src/io/importJson';
import { HN_ALGOLIA_URL, fetchHnHits } from '../src/io/liveFetch';
import { PRESETS } from '../src/presets';

describe('extractRecords', () => {
  it('accepts an array of objects', () => {
    const result = extractRecords('[{"a":1},{"a":2}]', 'rows.json');
    expect(result).toEqual({ ok: true, records: [{ a: 1 }, { a: 2 }], from: 'rows.json' });
  });

  it('accepts an object with exactly one array-of-objects property', () => {
    const result = extractRecords('{"meta":{"page":1},"total":2,"hits":[{"id":1}],"tags":["x"]}', 'api.json');
    expect(result).toEqual({ ok: true, records: [{ id: 1 }], from: 'api.json → hits' });
  });

  it('names the file when the JSON is invalid', () => {
    const result = extractRecords('{nope', 'broken.json');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toMatch(/^broken\.json is not valid JSON: /);
  });

  it('names the file when there is no array of objects', () => {
    expect(extractRecords('[1,2,3]', 'numbers.json')).toEqual({ ok: false, message: 'numbers.json contains no array of objects.' });
    expect(extractRecords('{"a":1}', 'object.json')).toEqual({ ok: false, message: 'object.json contains no array of objects.' });
  });

  it('rejects ambiguous objects with more than one record array', () => {
    const result = extractRecords('{"a":[{"x":1}],"b":[{"y":2}]}', 'two.json');
    expect(result.ok).toBe(false);
    if (!result.ok) expect(result.message).toContain('two.json has more than one array of objects (a, b)');
  });
});

describe('importPipeText', () => {
  it('round-trips a preset through the serializer with zero validation errors', () => {
    const graph = PRESETS[0]?.graph;
    if (!graph) throw new Error('missing preset');
    const result = importPipeText(serializePipe(graph), 'triage.hexpipe.json');
    expect(result).toEqual({ ok: true, graph, errors: [] });
  });

  it('reports serializer errors with the file name', () => {
    const bad = importPipeText('not json', 'bad.hexpipe.json');
    expect(bad.ok).toBe(false);
    if (!bad.ok) expect(bad.message).toMatch(/^bad\.hexpipe\.json: /);
    const v2 = importPipeText('{"version":2,"nodes":[],"edges":[]}', 'v2.hexpipe.json');
    expect(v2.ok).toBe(false);
  });

  it('reports validator errors for structurally broken pipes', () => {
    const text = JSON.stringify({ version: 1, id: 'p', name: 'p', description: '', nodes: [], edges: [] });
    const result = importPipeText(text, 'empty.hexpipe.json');
    expect(result.ok).toBe(true);
    if (result.ok) expect(result.errors.map((e) => e.code)).toEqual(['OUTPUT_COUNT']);
  });

  it('detects pipe files by name or shape', () => {
    expect(looksLikePipe('[]', 'x.hexpipe.json')).toBe(true);
    expect(looksLikePipe('{"version":1,"nodes":[],"edges":[]}', 'x.json')).toBe(true);
    expect(looksLikePipe('[{"a":1}]', 'x.json')).toBe(false);
  });
});

describe('fetchHnHits', () => {
  it('returns the hits array as records', async () => {
    let calledWith = '';
    const result = await fetchHnHits(async (url) => {
      calledWith = url;
      return { ok: true, status: 200, json: async () => ({ hits: [{ objectID: '1', title: 'Hello' }] }) };
    });
    expect(calledWith).toBe(HN_ALGOLIA_URL);
    expect(result).toEqual({ ok: true, records: [{ objectID: '1', title: 'Hello' }] });
  });

  it('reports HTTP failures', async () => {
    const result = await fetchHnHits(async () => ({ ok: false, status: 503, json: async () => ({}) }));
    expect(result).toEqual({ ok: false, message: 'HN Algolia returned HTTP 503' });
  });

  it('reports a response without hits', async () => {
    const result = await fetchHnHits(async () => ({ ok: true, status: 200, json: async () => ({ items: [] }) }));
    expect(result).toEqual({ ok: false, message: 'HN Algolia response has no hits array' });
  });

  it('aborts and reports a timeout', async () => {
    const neverResolves = (_url: string, init?: { signal?: AbortSignal }) =>
      new Promise<never>((_resolve, reject) => {
        init?.signal?.addEventListener('abort', () => reject(new Error('aborted')));
      });
    const result = await fetchHnHits(neverResolves, 20);
    expect(result).toEqual({ ok: false, message: 'HN Algolia fetch timed out after 0.02 s' });
  });

  it('times out even when the transport ignores the abort signal and the body stalls', async () => {
    const stalledBody = async () => ({ ok: true, status: 200, json: () => new Promise<unknown>(() => undefined) });
    const result = await fetchHnHits(stalledBody, 20);
    expect(result).toEqual({ ok: false, message: 'HN Algolia fetch timed out after 0.02 s' });
  });

  it('reports network failures', async () => {
    const result = await fetchHnHits(async () => {
      throw new Error('getaddrinfo ENOTFOUND');
    });
    expect(result).toEqual({ ok: false, message: 'HN Algolia fetch failed: getaddrinfo ENOTFOUND' });
  });
});
