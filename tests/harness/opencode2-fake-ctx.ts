// tests/harness/opencode2-fake-ctx.ts — a synthetic OpenCode V2 plugin
// context for adapter tests. Captures the hook registrations the adapter's
// setup()/createAdapter() makes (session.hook / tool.hook), records
// ctx.session.prompt injections, and supplies a controllable event stream
// with the wire shape `ctx.event.subscribe()` yields
// ({id, type, data:{...}} via AsyncIterable).
//
// No bun:test dependency — shared by t242 (packaging) and t243 (adapter).

export interface CapturedHook {
  name: string;
  domain: "session" | "tool";
  callback: (event: never) => Promise<void> | void;
}

export interface FakeAdapterCtxFixture {
  ctx: {
    location: { directory: string };
    session: {
      get: (opts: { sessionID: string }) => Promise<{ data?: { parentID?: string } }>;
      prompt: (opts: {
        sessionID: string;
        text: string;
        metadata?: Record<string, unknown>;
        delivery?: "steer" | "queue";
      }) => Promise<unknown>;
      hook: (
        name: string,
        callback: (event: never) => Promise<void> | void,
      ) => Promise<unknown>;
    };
    tool: {
      hook: (
        name: string,
        callback: (event: never) => Promise<void> | void,
      ) => Promise<unknown>;
    };
    event: {
      subscribe: () => AsyncIterable<{ type: string; data?: Record<string, unknown> }>;
    };
  };
  hooks: CapturedHook[];
  prompts: Array<{
    sessionID: string;
    text: string;
    metadata?: Record<string, unknown>;
    delivery?: "steer" | "queue";
  }>;
  /** Push one event into the adapter's subscription stream. */
  emit: (event: { type: string; data?: Record<string, unknown> }) => void;
  /** Force the stream's iterator to finish (cleanup path). */
  close: () => void;
}

export function fakeAdapterCtx(
  directory: string,
  parentBySession: Record<string, string | undefined> = {},
): FakeAdapterCtxFixture {
  const hooks: CapturedHook[] = [];
  const prompts: FakeAdapterCtxFixture["prompts"] = [];
  // A deferred queue: next() parks until emit()/close() resolves it, so the
  // adapter's pump blocks cleanly (no busy loop) and cleanup's return()
  // unblocks every parked next() with {done: true}.
  let closed = false;
  const parked: Array<(result: IteratorResult<{ type: string; data?: Record<string, unknown> }>) => void> = [];
  const queue: Array<{ type: string; data?: Record<string, unknown> }> = [];
  const settle = () => {
    while (parked.length > 0 && queue.length > 0) {
      parked.shift()?.({ done: false as const, value: queue.shift()! });
    }
    if (closed) {
      while (parked.length > 0) parked.shift()?.({ done: true as const, value: undefined });
    }
  };
  const iterable: AsyncIterable<{ type: string; data?: Record<string, unknown> }> = {
    [Symbol.asyncIterator]() {
      return {
        next: () => {
          if (queue.length > 0) {
            return Promise.resolve({ done: false as const, value: queue.shift()! });
          }
          if (closed) return Promise.resolve({ done: true as const, value: undefined });
          return new Promise((resolve) => {
            parked.push(resolve);
          });
        },
        return: async () => {
          closed = true;
          settle();
          return { done: true as const, value: undefined };
        },
      };
    },
  };
  const ctx: FakeAdapterCtxFixture["ctx"] = {
    location: { directory },
    session: {
      get: async ({ sessionID }) => ({
        data: parentBySession[sessionID]
          ? { parentID: parentBySession[sessionID] }
          : {},
      }),
      prompt: async (opts) => {
        prompts.push(opts);
        return {};
      },
      hook: async (name, callback) => {
        hooks.push({ name, domain: "session", callback });
        return { dispose: async () => {} };
      },
    },
    tool: {
      hook: async (name, callback) => {
        hooks.push({ name, domain: "tool", callback });
        return { dispose: async () => {} };
      },
    },
    event: { subscribe: () => iterable },
  };
  return {
    ctx,
    hooks,
    prompts,
    emit: (event) => {
      queue.push(event);
      settle();
    },
    close: () => {
      closed = true;
      settle();
    },
  };
}

/** The single callback registered under `<domain>.hook("<name>")`. */
export function singleHook<T>(
  fixture: FakeAdapterCtxFixture,
  domain: "session" | "tool",
  name: string,
): (event: T) => Promise<void> {
  const matches = fixture.hooks.filter(
    (hook) => hook.domain === domain && hook.name === name,
  );
  if (matches.length !== 1) {
    throw new Error(
      `expected exactly one ${domain} "${name}" hook, found ${matches.length}`,
    );
  }
  return matches[0].callback as unknown as (event: T) => Promise<void>;
}
