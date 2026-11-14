import Anthropic from '@anthropic-ai/sdk';
import type { PlaceSuggestion } from '@joj/shared';
import { describe, expect, it, vi } from 'vitest';
import { ClaudeTouristAssistant } from './claude-tourist-assistant';

const TODAY = new Date('2026-11-07T09:00:00.000Z');
const today = () => TODAY;
const conversation = [
  { role: 'user' as const, content: 'je suis à Diamniadio, il est 11 h 30, mon match est à 17 h' },
];

/** Faux client SDK : seules les deux méthodes appelées par l'assistant existent. */
function fakeClient(messages: { parse?: unknown; create?: unknown }): Anthropic {
  return { beta: { messages } } as unknown as Anthropic;
}

const goree: PlaceSuggestion = {
  id: '0199f5c2-0000-7000-8000-000000000101',
  name: 'Île de Gorée',
  district: 'Gorée',
  visitMinutes: 120,
  travelMinutes: 60,
  backAt: '2026-11-07T15:30:00.000Z',
  location: null,
};

describe('ClaudeTouristAssistant', () => {
  it('001-AS9: turns an SDK failure into ASSISTANT_UNAVAILABLE', async () => {
    const parse = vi
      .fn<(params: unknown) => Promise<unknown>>()
      .mockRejectedValue(new Anthropic.APIConnectionError({ message: 'down' }));
    const assistant = new ClaudeTouristAssistant(fakeClient({ parse }), today);

    await expect(assistant.understand(conversation)).rejects.toMatchObject({
      code: 'ASSISTANT_UNAVAILABLE',
      kind: 'UNAVAILABLE',
    });
  });

  it('001-AS9: answers ASSISTANT_UNAVAILABLE when no API key is configured', async () => {
    const assistant = new ClaudeTouristAssistant(null, today);

    await expect(assistant.understand(conversation)).rejects.toMatchObject({
      code: 'ASSISTANT_UNAVAILABLE',
    });
    await expect(
      assistant.reply({
        messages: conversation,
        request: { site: null, eventTime: null, now: null },
        places: [],
        missing: ['site'],
      }),
    ).rejects.toMatchObject({ code: 'ASSISTANT_UNAVAILABLE' });
  });

  it('001-AS9: answers ASSISTANT_UNAVAILABLE when Claude declines', async () => {
    const parse = vi
      .fn<(params: unknown) => Promise<unknown>>()
      .mockResolvedValue({ stop_reason: 'refusal', parsed_output: null, content: [] });
    const assistant = new ClaudeTouristAssistant(fakeClient({ parse }), today);

    await expect(assistant.understand(conversation)).rejects.toMatchObject({
      code: 'ASSISTANT_UNAVAILABLE',
    });
  });

  it('001-AS1: turns the times Claude read into dates of the day, at Dakar time', async () => {
    const parse = vi.fn<(params: unknown) => Promise<unknown>>().mockResolvedValue({
      stop_reason: 'end_turn',
      parsed_output: { site: 'diamniadio', eventTime: '17:00', now: '11:30' },
      content: [],
    });
    const assistant = new ClaudeTouristAssistant(fakeClient({ parse }), today);

    await expect(assistant.understand(conversation)).resolves.toEqual({
      site: 'diamniadio',
      eventTime: new Date('2026-11-07T17:00:00.000Z'),
      now: new Date('2026-11-07T11:30:00.000Z'),
    });
    expect(parse.mock.calls[0]?.[0]).toMatchObject({
      model: 'claude-opus-5-5',
      messages: [{ role: 'user', content: conversation[0]?.content }],
    });
  });

  it('001-AS4: keeps null for what the supporter did not say', async () => {
    const parse = vi.fn<(params: unknown) => Promise<unknown>>().mockResolvedValue({
      stop_reason: 'end_turn',
      parsed_output: { site: null, eventTime: 'vers 17h', now: null },
      content: [],
    });
    const assistant = new ClaudeTouristAssistant(fakeClient({ parse }), today);

    await expect(assistant.understand(conversation)).resolves.toEqual({
      site: null,
      eventTime: null,
      now: null,
    });
  });

  it('001-AS1: writes the reply from the places it is given', async () => {
    const create = vi.fn<(params: unknown) => Promise<unknown>>().mockResolvedValue({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: 'Tu as le temps de visiter Gorée.' }],
    });
    const assistant = new ClaudeTouristAssistant(fakeClient({ create }), today);

    await expect(
      assistant.reply({
        messages: conversation,
        request: { site: 'diamniadio', eventTime: new Date('2026-11-07T17:00:00.000Z'), now: null },
        places: [goree],
        missing: [],
      }),
    ).resolves.toBe('Tu as le temps de visiter Gorée.');
    expect(JSON.stringify(create.mock.calls[0]?.[0])).toContain('Île de Gorée');
  });

  it('001-AS7: tells Claude to say that no place fits when the list is empty', async () => {
    const create = vi.fn<(params: unknown) => Promise<unknown>>().mockResolvedValue({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: 'Aucun lieu ne tient avant ton épreuve.' }],
    });
    const assistant = new ClaudeTouristAssistant(fakeClient({ create }), today);

    await assistant.reply({
      messages: conversation,
      request: { site: 'diamniadio', eventTime: new Date('2026-11-07T11:50:00.000Z'), now: null },
      places: [],
      missing: [],
    });

    const params = create.mock.calls[0]?.[0] as { system: string; messages: { content: string }[] };
    expect(params.system).toContain('aucun lieu ne tient avant son épreuve');
    expect(JSON.parse(params.messages[0]!.content)).toMatchObject({ places: [], missing: [] });
  });

  it('001-AS4: tells Claude to ask where the supporter is, naming Dakar, Diamniadio and Saly', async () => {
    const create = vi.fn<(params: unknown) => Promise<unknown>>().mockResolvedValue({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: 'Où es-tu : Dakar, Diamniadio ou Saly ?' }],
    });
    const assistant = new ClaudeTouristAssistant(fakeClient({ create }), today);

    await assistant.reply({
      messages: conversation,
      request: { site: null, eventTime: new Date('2026-11-07T17:00:00.000Z'), now: null },
      places: [],
      missing: ['site'],
    });

    const params = create.mock.calls[0]?.[0] as { system: string; messages: { content: string }[] };
    expect(params.system).toMatch(
      /Si "missing" contient "site", demande-lui où il se trouve : Dakar, Diamniadio ou Saly/,
    );
    expect(JSON.parse(params.messages[0]!.content)).toMatchObject({
      missing: ['site'],
      places: [],
    });
  });

  it('001-AS5: sends the conversation to Claude when it writes the reply', async () => {
    const create = vi.fn<(params: unknown) => Promise<unknown>>().mockResolvedValue({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: "Touba n'est pas un site des Jeux." }],
    });
    const assistant = new ClaudeTouristAssistant(fakeClient({ create }), today);
    const messages = [
      { role: 'user' as const, content: 'bonjour' },
      { role: 'assistant' as const, content: 'Où es-tu : Dakar, Diamniadio ou Saly ?' },
      { role: 'user' as const, content: 'je suis à Touba' },
    ];

    await assistant.reply({
      messages,
      request: { site: null, eventTime: null, now: null },
      places: [],
      missing: ['site', 'eventTime'],
    });

    const params = create.mock.calls[0]?.[0] as { messages: { content: string }[] };
    expect(JSON.parse(params.messages[0]!.content)).toMatchObject({ conversation: messages });
  });

  it('001-AS4: tells Claude to greet once, answer a side question briefly and say when a place is not a Games site', async () => {
    const create = vi.fn<(params: unknown) => Promise<unknown>>().mockResolvedValue({
      stop_reason: 'end_turn',
      content: [{ type: 'text', text: "Touba n'est pas un site des Jeux." }],
    });
    const assistant = new ClaudeTouristAssistant(fakeClient({ create }), today);

    await assistant.reply({
      messages: conversation,
      request: { site: null, eventTime: null, now: null },
      places: [],
      missing: ['site'],
    });

    const params = create.mock.calls[0]?.[0] as {
      system: string;
      output_config: { effort: string };
    };
    expect(params.system).toContain('Ne salue que dans ta première réponse');
    expect(params.system).toContain('réponds-y en une phrase');
    expect(params.system).toContain("n'est pas un site des Jeux");
    // Rédiger demande plus de réflexion que lire trois informations.
    expect(params.output_config.effort).toBe('medium');
  });
});
