import { afterEach, describe, expect, it, vi } from 'vitest';
import { createMqttClientApi } from './client.ts';

const createFakeClient = () => {
  const handlers = new Map();
  return {
    on(event, handler) {
      const list = handlers.get(event) ?? [];
      list.push(handler);
      handlers.set(event, list);
      return this;
    },
    emit(event, ...args) {
      for (const handler of handlers.get(event) ?? []) handler(...args);
    },
    subscribe() { return this; },
    unsubscribe() { return this; },
    end() { return this; },
  };
};

const createHarness = () => {
  const clients = [];
  const api = createMqttClientApi(() => {
    const client = createFakeClient();
    clients.push(client);
    return client;
  });
  return { api, clients };
};

describe('mqtt client logging', () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  it('reports one connection error per outage instead of one per reconnect attempt', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => undefined);
    const log = vi.spyOn(console, 'log').mockImplementation(() => undefined);
    const { api, clients } = createHarness();

    api.subscribe('mqtt://localhost:1883', 'events/#', () => undefined);
    const client = clients.at(-1);
    for (let attempt = 0; attempt < 5; attempt += 1) {
      client.emit('error', new Error('connect ECONNREFUSED 127.0.0.1:1883'));
      client.emit('close');
    }

    const errors = () => warn.mock.calls.filter(([message]) => String(message).includes('connection error'));
    expect(errors()).toHaveLength(1);
    expect(errors()[0][0]).toContain('mqtt://localhost:1883');
    expect(log.mock.calls.filter(([message]) => String(message).includes('disconnected'))).toHaveLength(0);

    client.emit('connect');
    expect(log.mock.calls.filter(([message]) => String(message).includes('connected to'))).toHaveLength(1);

    client.emit('error', new Error('keepalive timeout'));
    expect(errors()).toHaveLength(2);

    client.emit('close');
    for (let attempt = 0; attempt < 3; attempt += 1) {
      client.emit('error', new Error('connect ECONNREFUSED 127.0.0.1:1883'));
    }
    expect(errors()).toHaveLength(3);
  });
});
