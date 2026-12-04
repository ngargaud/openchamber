import express from 'express';
import { asNonEmptyString, isRecord, isString } from '../shared/guards.js';
import type { Application, Request, Response } from '../shared/http-contracts.js';
import type { MqttClientApi } from './types.js';
import type { MqttBroker, MqttBrokerStore } from './broker-store.js';
import { brokerSchema } from './broker-store.js';

import { MQTT_BROKER_REMOVED_ERROR } from './types.js';

export { MQTT_BROKER_REMOVED_ERROR };

type MqttTestBody = {
  url?: unknown;
  username?: unknown;
  password?: unknown;
};

type ScheduledTaskLike = {
  id: string;
  enabled: boolean;
  mqtt?: { brokerId?: string; broker?: string } | undefined;
  state?: Record<string, unknown> | undefined;
  [key: string]: unknown;
};

type MqttRouteDependencies = {
  mqttClient?: MqttClientApi | null;
  mqttBrokerStore?: MqttBrokerStore | null;
  readSettingsFromDiskMigrated?: () => Promise<{ projects?: unknown } | null>;
  sanitizeProjects?: (projects: unknown) => Array<{ id: string }>;
  chatsScopeID?: string | null;
  projectConfigRuntime?: {
    listScheduledTasks: (projectID: string) => Promise<ScheduledTaskLike[]>;
    upsertScheduledTask: (projectID: string, task: Record<string, unknown>) => Promise<unknown>;
  } | null;
  scheduledTasksRuntime?: {
    syncProject: (projectID: string) => Promise<unknown>;
  } | null;
};

export const registerMqttRoutes = (app: Application, dependencies: MqttRouteDependencies): void => {
  const { mqttClient, mqttBrokerStore } = dependencies;

  app.post('/api/openchamber/mqtt/test', express.json({ limit: '16kb' }), async (req: Request<MqttTestBody>, res: Response) => {
    const body = isRecord(req.body) ? req.body : {};
    const url = asNonEmptyString(body.url);
    if (!url) return res.status(400).json({ ok: false, error: 'url is required' });
    if (!mqttClient) return res.status(503).json({ ok: false, error: 'MQTT client not available' });
    try {
      const result = await mqttClient.testConnection(url, {
        username: isString(body.username) ? body.username : undefined,
        password: isString(body.password) ? body.password : undefined,
      });
      return res.json(result);
    } catch (error) {
      return res.status(500).json({ ok: false, error: String(error) });
    }
  });

  app.get('/api/openchamber/mqtt/brokers', async (_req: Request, res: Response) => {
    if (!mqttBrokerStore) return res.status(503).json({ ok: false, error: 'broker store unavailable' });
    try {
      const brokers = await mqttBrokerStore.readBrokers();
      return res.json(brokers);
    } catch (error) {
      return res.status(500).json({ ok: false, error: String(error) });
    }
  });

  app.put('/api/openchamber/mqtt/brokers', express.json({ limit: '256kb' }), async (req: Request, res: Response) => {
    if (!mqttBrokerStore) return res.status(503).json({ ok: false, error: 'broker store unavailable' });
    const body = req.body;
    const parsed = Array.isArray(body)
      ? body
      : (isRecord(body) && Array.isArray(body.brokers) ? body.brokers : null);
    if (!parsed) return res.status(400).json({ ok: false, error: 'brokers array is required' });
    const brokers: MqttBroker[] = [];
    for (const entry of parsed) {
      const result = brokerSchema.safeParse(entry);
      if (!result.success) return res.status(400).json({ ok: false, error: 'invalid broker entry' });
      brokers.push(result.data);
    }
    let previous: MqttBroker[] = [];
    try {
      previous = await mqttBrokerStore.readBrokers();
    } catch (error) {
      return res.status(500).json({ ok: false, error: String(error) });
    }

    const nextIDs = new Set(brokers.map((broker) => broker.id.trim()).filter(Boolean));
    const nextUrls = new Set(brokers.map((broker) => broker.url.trim()).filter(Boolean));
    const removedIDs = new Set(
      previous
        .map((broker) => broker.id.trim())
        .filter((id) => id && !nextIDs.has(id)),
    );
    const removedUrls = new Set(
      previous
        .map((broker) => broker.url.trim())
        .filter((url) => url && !nextUrls.has(url)),
    );

    try {
      await mqttBrokerStore.writeBrokers(brokers);
    } catch (error) {
      return res.status(500).json({ ok: false, error: String(error) });
    }

    if ((removedIDs.size > 0 || removedUrls.size > 0) && dependencies.projectConfigRuntime && dependencies.readSettingsFromDiskMigrated && dependencies.sanitizeProjects) {
      try {
        const settings = await dependencies.readSettingsFromDiskMigrated();
        const projects = dependencies.sanitizeProjects(settings?.projects || []);
        const scopeIDs = new Set(projects.map((project) => project.id));
        if (dependencies.chatsScopeID) scopeIDs.add(dependencies.chatsScopeID);
        let disabledCount = 0;
        for (const projectID of scopeIDs) {
          try {
            const tasks = await dependencies.projectConfigRuntime.listScheduledTasks(projectID);
            let changed = false;
            for (const task of tasks) {
              const brokerID = asNonEmptyString(task.mqtt?.brokerId);
              const brokerUrl = asNonEmptyString(task.mqtt?.broker);
              const removed = brokerID ? removedIDs.has(brokerID) : Boolean(brokerUrl && removedUrls.has(brokerUrl));
              if (!task.mqtt || !removed) continue;
              if (task.enabled === false && task.state?.lastError === MQTT_BROKER_REMOVED_ERROR) continue;
              await dependencies.projectConfigRuntime.upsertScheduledTask(projectID, {
                ...task,
                enabled: false,
                state: {
                  ...(task.state || {}),
                  lastStatus: 'error',
                  lastError: MQTT_BROKER_REMOVED_ERROR,
                  updatedAt: Date.now(),
                },
              });
              changed = true;
              disabledCount += 1;
            }
            if (changed && dependencies.scheduledTasksRuntime) {
              await dependencies.scheduledTasksRuntime.syncProject(projectID);
            }
          } catch (error) {
            console.warn('[MQTT] failed to disable tasks for removed broker', {
              projectId: projectID,
              error: error instanceof Error ? error.message : String(error),
            });
          }
        }
        if (disabledCount > 0) {
          console.info('[MQTT] disabled tasks for removed brokers', {
            brokerIds: [...removedIDs],
            brokers: [...removedUrls],
            tasks: disabledCount,
          });
        }
      } catch (error) {
        console.warn('[MQTT] failed to disable tasks for removed brokers', {
          error: error instanceof Error ? error.message : String(error),
        });
      }
    }

    return res.json(brokers);
  });
};
