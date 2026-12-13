import { describe, expect, it } from 'vitest';
import { createMqttTriggerManager } from './trigger-manager.js';
import type { MqttBroker } from './broker-store.js';
import type {
  MqttClientApi,
  MqttSubscriptionOptions,
  MqttTaskConfig,
  MqttTaskEntry,
} from './types.js';

type SubscribeCall = {
  brokerUrl: string;
  topic: string;
  options: MqttSubscriptionOptions;
};

const createHarness = (tasks: MqttTaskEntry[], brokers: MqttBroker[] = []) => {
  const calls: SubscribeCall[] = [];
  const warnings: unknown[][] = [];
  const mqttClient: MqttClientApi = {
    isAvailable: () => true,
    subscribe: (brokerUrl, topic, _handler, options) => {
      calls.push({ brokerUrl, topic, options: options ?? {} });
      return () => undefined;
    },
    testConnection: async () => ({ ok: true }),
  };
  const scheduledTasksRuntime: Parameters<typeof createMqttTriggerManager>[0]['scheduledTasksRuntime'] = {
    listMqttTasks: () => tasks,
    triggerTask: async () => ({ ok: true }),
  };
  const logger: Pick<Console, 'log' | 'warn'> = {
    log: () => undefined,
    warn: (...args: unknown[]) => { warnings.push(args); },
  };
  const manager = createMqttTriggerManager({
    mqttClient,
    scheduledTasksRuntime,
    logger,
    mqttBrokerStore: { readBrokers: async () => brokers },
  });
  return { calls, warnings, manager };
};

const broker = (overrides: Partial<MqttBroker> & Pick<MqttBroker, 'id'>): MqttBroker => ({
  name: overrides.id,
  url: `ws://${overrides.id}:1883`,
  username: '',
  password: '',
  ...overrides,
});

const taskEntry = (id: string, mqtt: MqttTaskConfig): MqttTaskEntry => ({
  projectID: 'project-1',
  task: { id, name: id, mqtt },
});

describe('mqtt trigger manager subscriptions', () => {
  it('groups tasks that share a broker, topic and identity and uses the highest QoS', async () => {
    const { calls, manager } = createHarness(
      [
        taskEntry('task-1', { topic: 'events/#', brokerId: 'broker-1', qos: 0 }),
        taskEntry('task-2', { topic: 'events/#', brokerId: 'broker-1', qos: 2 }),
      ],
      [broker({ id: 'broker-1', url: 'ws://mqtt:1883', username: 'reader', password: 'test' })],
    );
    await manager.reconcile();
    expect(calls).toHaveLength(1);
    expect(calls[0]).toMatchObject({
      brokerUrl: 'ws://mqtt:1883',
      topic: 'events/#',
      options: { username: 'reader', password: 'test', qos: 2 },
    });
  });

  it('does not reuse one task identity for another task on the same topic', async () => {
    const { calls, manager } = createHarness(
      [
        taskEntry('task-1', { topic: 'events/#', brokerId: 'reader' }),
        taskEntry('task-2', { topic: 'events/#', brokerId: 'writer' }),
      ],
      [
        broker({ id: 'reader', url: 'ws://mqtt:1883', username: 'reader', password: 'test' }),
        broker({ id: 'writer', url: 'ws://mqtt:1883', username: 'writer', password: 'other' }),
      ],
    );
    await manager.reconcile();
    expect(calls).toHaveLength(2);
    expect(calls.map((call) => call.options.username)).toEqual(['reader', 'writer']);
    expect(calls.map((call) => call.options.password)).toEqual(['test', 'other']);
  });

  it('does not connect a task whose broker is not saved', async () => {
    const { calls, warnings, manager } = createHarness([
      taskEntry('task-1', { topic: 'events/#', brokerId: 'gone' }),
      taskEntry('task-2', { topic: 'events/#', broker: 'mqtt://localhost:1883' }),
    ]);
    await manager.reconcile();
    expect(calls).toHaveLength(0);
    expect(warnings.filter(([message]) => String(message).includes('no saved broker'))).toHaveLength(2);
  });
});
