# MQTT triggers module

Server-owned MQTT trigger runtime for OpenChamber. An event task carries an
`mqtt` field and reuses the scheduled-tasks execution path through
`runtime.triggerTask(projectID, taskID, 'mqtt', payload, topic)`.

## Ownership

This module owns broker connections, topic subscriptions, trigger deduplication,
template rendering for MQTT prompts, and the broker test-connection route.
Scheduled-task persistence stays in `projects/project-config`, and execution
stays in `scheduled-tasks/runtime`. Broker configuration lives in
`<data-dir>/mqtt-brokers.json` behind `GET/PUT /api/openchamber/mqtt/brokers`;
the UI caches the list in localStorage and stores the selected broker's ID on
the task; the URL and credentials are resolved from the broker file at runtime.

## Task shape

A task may carry an `mqtt` field instead of a `schedule`:

- `topic` (required): MQTT topic, may include `+` / `#` wildcards.
- `qos`: 0/1/2 (default 0).
- `brokerId`: ID of a saved broker. The broker supplies the URL and credentials.
  Legacy tasks that still store `broker` and credentials are migrated to `brokerId`
  when read, by matching the stored URL to a saved broker.
- `payloadTemplate`: prompt template with `{{payload}}`, `{{topic}}`, `{{payload.key}}` or nested paths.
- `topicTemplate`: template for the topic value shown to the prompt.
- `handleRetained`: whether to fire on retained messages (default false).
- `minIntervalMs`: debounce between fires.
- `dedup`: deduplicate identical payloads within 60s (default true).

## Invariants

- Event tasks subscribe when they are created or saved, after a server restart,
  and on the reconcile tick that follows a runtime refresh.
- Retained messages are ignored by default, including the burst delivered when
  a subscription is restored.
- A task stores one trigger. Converting a task to an event clears its schedule,
  and converting it back clears its MQTT config.
- Subscriptions are grouped by broker, topic, and credentials. Tasks using the
  same topic under different identities subscribe separately, and the highest
  configured QoS wins for a group.
- Broker URL normalization preserves `ws://` and `wss://`. MQTT.js selects the
  WebSocket transport from the scheme, so no protocol change is needed.
- A WebSocket broker URL includes its path when the broker uses one, for example
  `wss://mqtt.example.com:8084/mqtt`. Without a path MQTT.js connects to `/`.
- Remote brokers behind a TLS reverse proxy use `wss://` with the proxy's
  WebSocket path. `mqtt://` needs a directly reachable TCP port, which a
  containerized instance may not have.
- A broker URL without a scheme gets `mqtt://` added.
- Removing a saved broker disables every enabled MQTT task that references its
  ID and records a “no MQTT broker configured” error on each task (status left
  idle, not failed). This covers the chats scope as well as the projects in
  settings. Saving an MQTT task whose broker is missing/unknown also keeps it
  disabled with the same error. Saving a task with a saved broker clears the
  error and re-enables it. The broker file is authoritative; a project that
  cannot be updated is logged and skipped without failing the broker write.
- Broker availability is derived on every config read, not only on save: an
  MQTT task whose `brokerId` is absent or not in `mqtt-brokers.json` reads back
  disabled with that error, and reads back enabled once the broker is saved
  again. This covers tasks written by an older build or while the broker store
  was unavailable.
- The runtime never falls back to a default broker URL. A task with no saved
  broker is skipped, and its missing-broker warning is logged once instead of
  on every reconcile tick.
- A broker connection reports one connection error per outage. MQTT.js keeps
  reconnecting every `reconnectPeriod`, but repeated failures stay silent until
  a connect succeeds and the state resets.
- Trigger deduplication is in memory and per process. Tasks and their stored
  credentials survive a container rebuild through the `openchamber_projects`
  volume mounted at the config projects directory.

## Decisions

### Why tasks reference a broker by ID

Tasks copy neither the URL nor the credentials. Editing a broker in Settings now
changes where existing tasks connect, and removing one leaves them unable to
subscribe, which is why removal disables the affected tasks. A legacy URL is
only used during migration to find the matching saved broker.

### Why there is no default broker

Earlier builds connected a task without a broker to `mqtt://localhost:1883`,
which produced an endless reconnect loop and log lines on every instance that
had no local broker. A task now connects only to a saved broker. Without one it
is disabled with the no-broker error, so the user is told to add or select a
broker instead of the server silently retrying a guess.

### Why broker availability is re-derived on read

The stored `enabled` flag is not enough. A task can have been written by an
older build, or while the broker store was unavailable, and still say enabled
with no resolvable broker. Deriving availability from `mqtt-brokers.json` on
every read keeps the task list honest without rewriting project files, and
saving a broker under the same ID re-enables the task on the next read.

The read alone would lose that re-enable: the sync that follows a read writes
the derived `state` back to the project file, and a state-only write used to
keep the stored `enabled: false` while dropping the broker-missing error, which
made the task disabled with no marker and kept it from ever re-enabling. A
state write now stores the derived `enabled` beside the derived state, so the
first read after the broker is saved persists the task as enabled.

### Why removing a broker disables its tasks instead of deleting them

The task keeps its prompt, targeting, and trigger settings so saving it with a
saved broker re-enables it. Deleting would lose that configuration, and leaving
it enabled would keep a subscription to a broker the user removed. The broker
write is committed first; per-project failures are logged so one bad project
cannot block the others or report a failed removal after the file changed.
Deleting a broker in Settings asks for confirmation because it disables tasks.

### Why the scheduler owns execution

The MQTT manager decides whether a message should fire and renders the prompt.
The scheduled-tasks runtime owns session creation, targeting, worktrees, and
run status, so an event run has the same execution contract as a scheduled run.

### Why WebSocket URLs keep their path

Normalizing a `ws://` or `wss://` URL to a TCP URL would drop the path a
WebSocket reverse proxy needs. Passing the URL through to MQTT.js keeps the
host, port, and path the user configured in Settings.

### Why remote brokers use wss://

A `wss://` URL connects through a TLS reverse proxy that exposes the MQTT
WebSocket endpoint on its configured path. `mqtt://` needs a separate TCP
listener that a hosted or containerized deployment may not expose. The deployed
instance connects to `wss://mqtt.start2make.it:443` this way.

### Why deduplication stays in memory

A shared broker can deliver a message to more than one OpenChamber process. A
persistent claim like the scheduled occurrence lock would be needed to make
deduplication cross-instance. That needs a product decision about which
instance owns an event, so this version keeps the claim local to a process.
