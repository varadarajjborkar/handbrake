import type { VerifierInput } from '@handbrake/core';
import { describe, expect, it, vi } from 'vitest';
import {
  extractJsonCandidates,
  modelSupportsVision,
  OllamaClient,
  OllamaError,
  OllamaVerifier,
  VERIFIER_SHAPE_EXAMPLE,
} from './ollama.js';

function client(fetchImpl: typeof fetch, overrides: Partial<{ minIntervalMs: number }> = {}) {
  return new OllamaClient({
    apiKey: 'oll-test',
    host: 'https://ollama.com',
    minIntervalMs: overrides.minIntervalMs ?? 0,
    maxOutputTokens: 700,
    maxRetries: 2,
    fetchImpl,
  });
}

function jsonResponse(body: unknown, init: { status?: number; headers?: HeadersInit } = {}) {
  return new Response(JSON.stringify(body), {
    status: init.status ?? 200,
    headers: { 'content-type': 'application/json', ...init.headers },
  });
}

const verdict = { message: { content: '{"verdict":"AGREE","reason":"the page matches"}' } };

describe('vision detection', () => {
  it('recognises the vision families in the cloud catalogue', () => {
    for (const model of ['qwen3.5:cloud', 'kimi-k3:cloud', 'gemma4:cloud', 'minimax-m3:cloud']) {
      expect(modelSupportsVision(model)).toBe(true);
    }
  });

  it('does not claim vision for text-only models', () => {
    for (const model of ['gpt-oss:120b-cloud', 'deepseek-v4-pro:cloud', 'nemotron-3-ultra']) {
      expect(modelSupportsVision(model)).toBe(false);
    }
  });
});

describe('request shaping', () => {
  it('sends the schema as the format, at temperature zero', () => {
    const request = client(vi.fn()).buildRequest({
      model: 'qwen3.5:cloud',
      system: 'sys',
      userText: 'user',
      schema: { type: 'object' },
      shapeExample: '{}',
    });

    expect(request.stream).toBe(false);
    expect(request.format).toEqual({ type: 'object' });
    // An audit verdict that changes between identical inputs is not one you
    // can act on.
    expect(request.options.temperature).toBe(0);
    expect(request.options.num_predict).toBe(700);
    expect(request.keep_alive).toBe('0');
  });

  it('attaches a screenshot only when one is given', () => {
    const withImage = client(vi.fn()).buildRequest({
      model: 'qwen3.5:cloud',
      system: 'sys',
      userText: 'user',
      schema: {},
      shapeExample: '{}',
      imageBase64: 'aGk=',
    });
    expect(withImage.messages[1]?.images).toEqual(['aGk=']);

    const without = client(vi.fn()).buildRequest({
      model: 'qwen3.5:cloud',
      system: 'sys',
      userText: 'user',
      schema: {},
      shapeExample: '{}',
    });
    expect(without.messages[1]?.images).toBeUndefined();
  });

  it('authenticates with a bearer token against /api/chat', async () => {
    const fetchImpl = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse(verdict)));
    await client(fetchImpl as unknown as typeof fetch).chat(
      client(vi.fn()).buildRequest({
        model: 'm',
        system: 's',
        userText: 'u',
        schema: {},
        shapeExample: '{}',
      }),
    );

    const [url, init] = fetchImpl.mock.calls[0] as [string, RequestInit];
    expect(url).toBe('https://ollama.com/api/chat');
    expect((init.headers as Record<string, string>).authorization).toBe('Bearer oll-test');
  });
});

describe('consumption controls', () => {
  it('retries a 429 and honours the server’s Retry-After', async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi
        .fn()
        .mockResolvedValueOnce(
          jsonResponse({ error: 'rate limited' }, { status: 429, headers: { 'retry-after': '1' } }),
        )
        .mockResolvedValueOnce(jsonResponse(verdict));

      const call = client(fetchImpl as unknown as typeof fetch).chat(
        client(vi.fn()).buildRequest({
          model: 'm',
          system: 's',
          userText: 'u',
          schema: {},
          shapeExample: '{}',
        }),
      );
      await vi.advanceTimersByTimeAsync(1500);

      await expect(call).resolves.toContain('AGREE');
      expect(fetchImpl).toHaveBeenCalledTimes(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives up after the retry budget and says why', async () => {
    vi.useFakeTimers();
    try {
      const fetchImpl = vi
        .fn()
        .mockImplementation(() => Promise.resolve(jsonResponse({}, { status: 429 })));
      const call = client(fetchImpl as unknown as typeof fetch).chat(
        client(vi.fn()).buildRequest({
          model: 'm',
          system: 's',
          userText: 'u',
          schema: {},
          shapeExample: '{}',
        }),
      );
      const assertion = expect(call).rejects.toThrow(/rate limit/i);
      await vi.advanceTimersByTimeAsync(120_000);
      await assertion;
      // Initial attempt plus maxRetries.
      expect(fetchImpl).toHaveBeenCalledTimes(3);
    } finally {
      vi.useRealTimers();
    }
  });

  it('does not retry a configuration error', async () => {
    const fetchImpl = vi
      .fn()
      .mockImplementation(() =>
        Promise.resolve(new Response('model "nope" not found', { status: 404 })),
      );
    await expect(
      client(fetchImpl as unknown as typeof fetch).chat(
        client(vi.fn()).buildRequest({
          model: 'nope',
          system: 's',
          userText: 'u',
          schema: {},
          shapeExample: '{}',
        }),
      ),
    ).rejects.toThrow(OllamaError);
    expect(fetchImpl).toHaveBeenCalledTimes(1);
  });

  it('spaces successive requests by the configured floor', async () => {
    const fetchImpl = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse(verdict)));
    const c = client(fetchImpl as unknown as typeof fetch, { minIntervalMs: 50 });
    const request = client(vi.fn()).buildRequest({
      model: 'm',
      system: 's',
      userText: 'u',
      schema: {},
      shapeExample: '{}',
    });

    const started = Date.now();
    await Promise.all([c.chat(request), c.chat(request), c.chat(request)]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(90);
  });
});

describe('extractJsonCandidates', () => {
  it('reads a bare object', () => {
    expect(extractJsonCandidates('{"a":1}')).toEqual([{ a: 1 }]);
  });

  it('reads an object out of a fenced block', () => {
    expect(extractJsonCandidates('```json\n{"a":1}\n```')).toEqual([{ a: 1 }]);
  });

  it('reads an object out of surrounding prose', () => {
    expect(extractJsonCandidates('Sure! {"a":1} hope that helps')).toEqual([{ a: 1 }]);
  });

  it('returns every object when the model emits more than one', () => {
    // Observed: minimax echoes the schema, then answers.
    const text =
      '{"type":"object","properties":{"verdict":{"type":"string"}}}\n\n{"verdict":"AGREE","reason":"ok"}';
    const candidates = extractJsonCandidates(text);
    expect(candidates).toContainEqual({ verdict: 'AGREE', reason: 'ok' });
  });

  it('unwraps an answer written into the schema envelope', () => {
    // Observed: gemma4 fills its answer into `properties`.
    const text =
      '{"type":"object","properties":{"verdict":"DISAGREE","reason":"the page shows the city picker"},"required":["verdict"]}';
    expect(extractJsonCandidates(text)).toContainEqual({
      verdict: 'DISAGREE',
      reason: 'the page shows the city picker',
    });
  });

  it('is not confused by braces inside strings', () => {
    expect(extractJsonCandidates('{"reason":"it said {not json} on screen"}')).toEqual([
      { reason: 'it said {not json} on screen' },
    ]);
  });

  it('throws rather than guessing when there is no object', () => {
    expect(() => extractJsonCandidates('no json here')).toThrow(OllamaError);
  });
});

describe('the shape is asked for by example', () => {
  it('shows a filled-in object rather than a schema', () => {
    // A schema is a description of an object, and a model asked to produce
    // "this" will sometimes produce the description.
    expect(VERIFIER_SHAPE_EXAMPLE).toContain('AGREE | DISAGREE | UNVERIFIABLE');
    expect(VERIFIER_SHAPE_EXAMPLE).not.toContain('"type"');
    expect(VERIFIER_SHAPE_EXAMPLE).not.toContain('properties');
  });
});

describe('the verifier never silently loses its evidence', () => {
  const input = (): VerifierInput => ({
    claim: 'the confirmation page is shown',
    url: 'http://fixture.test/done',
    elements: '[e1] button "Back"',
    pageText: 'Booking confirmed',
    screenshot: { base64: 'aGk=', mediaType: 'image/png' },
  });

  it('sends the screenshot to a vision model', async () => {
    const fetchImpl = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse(verdict)));
    const c = client(fetchImpl as unknown as typeof fetch);
    await new OllamaVerifier(c, 'qwen3.5:cloud').verify(input(), {} as never);

    const body = JSON.parse((fetchImpl.mock.calls[0]?.[1] as RequestInit).body as string);
    expect(body.messages[1].images).toEqual(['aGk=']);
    expect(body.messages[1].content).toContain('screenshot');
  });

  it('does not promise a screenshot to a text-only model', async () => {
    const fetchImpl = vi.fn().mockImplementation(() => Promise.resolve(jsonResponse(verdict)));
    const warn = vi.fn();
    const c = client(fetchImpl as unknown as typeof fetch);
    const verifier = new OllamaVerifier(c, 'gpt-oss:120b-cloud', {
      debug: vi.fn(),
      info: vi.fn(),
      warn,
      error: vi.fn(),
    });

    // The operator is told once, at construction, which check they are running.
    expect(warn).toHaveBeenCalledWith(
      expect.objectContaining({ model: 'gpt-oss:120b-cloud' }),
      expect.stringContaining('does not accept images'),
    );

    await verifier.verify(input(), {} as never);
    const body = JSON.parse((fetchImpl.mock.calls[0]?.[1] as RequestInit).body as string);
    expect(body.messages[1].images).toBeUndefined();
    // And the prompt does not tell it to look at one.
    expect(body.messages[1].content).not.toContain('screenshot is attached');
  });

  it('raises rather than returning AGREE when the call fails', async () => {
    const fetchImpl = vi
      .fn()
      .mockImplementation(() => Promise.resolve(new Response('nope', { status: 400 })));
    const verifier = new OllamaVerifier(client(fetchImpl as unknown as typeof fetch), 'qwen3.5');
    await expect(verifier.verify(input(), {} as never)).rejects.toThrow(/400/);
  });
});
