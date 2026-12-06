import { deepStrictEqual, equal } from "node:assert/strict";
import { createLogger } from "../ha_logger.ts";
import { HomeAssistantWs } from "../ha_ws.ts";

type Message = Record<string, unknown>;

/**
 * A stand-in for Home Assistant's WebSocket API: it authenticates any token,
 * records what the client sends, and lets a test push events and drop the
 * connection.
 */
class FakeHomeAssistantSocket extends EventTarget {
  static readonly OPEN = 1;
  static readonly CLOSED = 3;
  static connections: FakeHomeAssistantSocket[] = [];

  readyState = FakeHomeAssistantSocket.OPEN;
  readonly sent: Message[] = [];

  constructor(readonly url: string) {
    super();
    FakeHomeAssistantSocket.connections.push(this);
    queueMicrotask(() => this.receive({ type: "auth_required" }));
  }

  send(data: string): void {
    const message = JSON.parse(data) as Message;
    this.sent.push(message);
    if (message.type === "auth") this.receive({ type: "auth_ok" });
  }

  close(): void {
    if (this.readyState === FakeHomeAssistantSocket.CLOSED) return;
    this.readyState = FakeHomeAssistantSocket.CLOSED;
    this.dispatchEvent(
      Object.assign(new Event("close"), {
        code: 1006,
        reason: "",
        wasClean: false,
      }),
    );
  }

  receive(message: Message): void {
    this.dispatchEvent(
      new MessageEvent("message", { data: JSON.stringify(message) }),
    );
  }

  /** Fire an event to every subscription the client has for `eventType`. */
  fire(eventType: string, data: unknown): void {
    for (const message of this.subscriptions(eventType)) {
      this.receive({
        id: message.id,
        type: "event",
        event: { event_type: eventType, data },
      });
    }
  }

  subscriptions(eventType: string): Message[] {
    return this.sent.filter((message) =>
      message.type === "subscribe_events" && message.event_type === eventType
    );
  }
}

async function withFakeSocket(
  test: () => Promise<void>,
): Promise<void> {
  const original = globalThis.WebSocket;
  FakeHomeAssistantSocket.connections = [];
  globalThis.WebSocket = FakeHomeAssistantSocket as unknown as typeof WebSocket;
  try {
    await test();
  } finally {
    globalThis.WebSocket = original;
  }
}

function connect(): Promise<HomeAssistantWs> {
  return HomeAssistantWs.connect({
    url: "ws://supervisor/core/websocket",
    token: "token",
    logger: createLogger("test", "silent"),
    reconnectMs: 0,
  });
}

async function waitFor(condition: () => boolean): Promise<void> {
  for (let i = 0; i < 100 && !condition(); i++) {
    await new Promise((resolve) => setTimeout(resolve, 5));
  }
}

Deno.test("onEvent delivers the data of each fired event of that type", () =>
  withFakeSocket(async () => {
    const ha = await connect();
    const received: unknown[] = [];

    ha.onEvent("typehass_deploy", (data) => received.push(data));
    const [socket] = FakeHomeAssistantSocket.connections;
    socket.fire("typehass_deploy", { accept_history_rewrite: true });
    socket.fire("some_other_event", { ignored: true });
    ha.close();

    deepStrictEqual(received, [{ accept_history_rewrite: true }]);
  }));

Deno.test("onEvent handlers for one event type share one subscription", () =>
  withFakeSocket(async () => {
    const ha = await connect();
    let calls = 0;

    ha.onEvent("typehass_deploy", () => calls++);
    ha.onEvent("typehass_deploy", () => calls++);
    const [socket] = FakeHomeAssistantSocket.connections;
    socket.fire("typehass_deploy", {});
    ha.close();

    equal(socket.subscriptions("typehass_deploy").length, 1);
    equal(calls, 2);
  }));

Deno.test("onEvent keeps delivering events after a reconnect", () =>
  withFakeSocket(async () => {
    const ha = await connect();
    const received: unknown[] = [];
    ha.onEvent("typehass_deploy", (data) => received.push(data));

    FakeHomeAssistantSocket.connections[0].close();
    await waitFor(() =>
      FakeHomeAssistantSocket.connections[1]?.subscriptions("typehass_deploy")
        .length === 1
    );
    FakeHomeAssistantSocket.connections[1].fire("typehass_deploy", { n: 2 });
    ha.close();

    deepStrictEqual(received, [{ n: 2 }]);
  }));

Deno.test("subscribing to state_changed through onEvent doesn't deliver state changes twice", () =>
  withFakeSocket(async () => {
    const ha = await connect();
    let stateChanges = 0;
    let events = 0;

    ha.onStateChanged("light.kitchen", () => stateChanges++);
    ha.onEvent("state_changed", () => events++);
    const [socket] = FakeHomeAssistantSocket.connections;
    socket.fire("state_changed", {
      entity_id: "light.kitchen",
      old_state: null,
      new_state: null,
    });
    ha.close();

    equal(socket.subscriptions("state_changed").length, 1);
    equal(stateChanges, 1);
    equal(events, 1);
  }));
