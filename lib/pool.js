// One pool per server/credential scope. Only approved, read-only SQL enters here.
// No background refresh. The retained size is measured in encoded response bytes.
export function createPool(
  execute,
  { parallel = 6, queued = 24, bytes = 2 * 1024 * 1024, ttl = 30_000, now = Date.now } = {},
) {
  const cache = new Map();
  const pending = new Map();
  const queue = new Set();
  let active = 0;
  let used = 0;

  function forget(key) {
    used -= cache.get(key).size;
    cache.delete(key);
  }
  function store(key, value) {
    if (!ttl || !bytes) return;
    const size = Buffer.byteLength(JSON.stringify(value));
    if (size > bytes) return;
    while (used + size > bytes) forget(cache.keys().next().value);
    cache.set(key, { size, value, expires: now() + ttl });
    used += size;
  }
  async function run(task) {
    active++;
    const { key, controller } = task;
    try {
      const value = await execute(key, controller.signal);
      controller.signal.throwIfAborted();
      store(key, value);
      for (const waiter of task.waiters) waiter.finish(null, value);
    } catch (err) {
      for (const waiter of task.waiters) waiter.finish(err);
    } finally {
      if (pending.get(key) === task) pending.delete(key);
      active--;
      const next = queue.values().next().value;
      if (next) {
        queue.delete(next);
        void run(next);
      }
    }
  }
  return async function load(key, signal) {
    signal?.throwIfAborted();
    const cached = cache.get(key);
    if (cached && cached.expires > now()) return cached.value;
    if (cached) forget(key);
    let task = pending.get(key);
    const fresh = !task;
    if (fresh) {
      if (active >= parallel && queue.size >= queued)
        throw Object.assign(Error('busy'), { code: 'BUSY' });
      task = { key, waiters: new Set(), controller: new AbortController() };
      pending.set(key, task);
    }
    return new Promise((resolve, reject) => {
      const waiter = {
        finish(err, value) {
          signal?.removeEventListener('abort', cancel);
          task.waiters.delete(waiter);
          if (err) reject(err);
          else resolve(value);
        },
      };
      function cancel() {
        waiter.finish(signal.reason);
        if (task.waiters.size) return;
        pending.delete(key);
        queue.delete(task);
        task.controller.abort();
      }
      task.waiters.add(waiter);
      signal?.addEventListener('abort', cancel, { once: true });
      if (!fresh) return;
      if (active < parallel) void run(task);
      else queue.add(task);
    });
  };
}
