// Only replace exact object URLs in explicitly configured image columns.
// No fetch on user input, no change to link targets, comments or the underlying database.
export function bindPublicAssets(load, manifest, fields) {
  const entries = Object.entries(manifest);
  if (!entries.length || !fields.length || fields.some(f => !/^[a-zA-Z][a-zA-Z0-9_]*$/.test(f))) {
    throw Error('Invalid public asset settings');
  }
  for (const [source, target] of entries) {
    if (!source.startsWith('https://') || typeof target !== 'string' ||
        !/^\/assets\/(?:[a-zA-Z0-9_-]+\/)*[a-zA-Z0-9_-]+\.(?:jpe?g|png|webp|avif)$/.test(target)) {
      throw Error('Unsafe public image mapping');
    }
  }
  const assets = new Map(entries);
  const selected = new Set(fields);
  return async (text, signal) => {
    const {schema, data} = await load(text, signal);
    const values = data.values.map((column, index) => selected.has(schema.fields[index]?.name)
      ? column.map(v => assets.get(v) ?? v)
      : column);
    return {schema, data:{values}};
  };
}

// Optional in-process publication of one authenticated public query set. Never used for the local profile.
export function createSnapshot(statements, fetchFrame, {
  parallel = 4, bytes = 2 * 1024 * 1024, interval = 3600000, maxAge = 86400000,
  deadline = 90000, now = Date.now, log = () => {}, prepare = () => new Map(),
} = {}) {
  let current, pending, timer, active, stopped = false, failures = 0;
  const ready = () => Boolean(current && now() - current.checked < maxAge);
  async function publish() {
    const start = now();
    const controller = new AbortController();
    active = controller;
    const signal = AbortSignal.any([controller.signal, AbortSignal.timeout(deadline)]);
    const frames = new Map();
    let size = 0;
    const todo = statements.values();
    async function worker() {
      for (;;) {
        signal.throwIfAborted();
        const {done, value: text} = todo.next();
        if (done) return;
        const frame = await fetchFrame(text, signal);
        signal.throwIfAborted();
        size += Buffer.byteLength(JSON.stringify(frame));
        if (size > bytes) throw Error('snapshot budget');
        frames.set(text, frame);
      }
    }
    try {
      await Promise.all(Array.from({length:Math.min(parallel, statements.length)},worker));
      signal.throwIfAborted();
      const documents = prepare(frames);
      // Preparation replaces archive frames; cap both input and retained output independently.
      size = 0;
      for (const frame of frames.values()) size += Buffer.byteLength(JSON.stringify(frame));
      for (const [key,value] of documents) {
        size += Buffer.byteLength(key) + Buffer.byteLength(value);
        if (size > bytes) throw Error('snapshot budget');
      }
      signal.throwIfAborted();
      current = { frames, documents, checked:now() };
      failures = 0;
      log({event:'public-published', count:statements.length, bytes:size, ms:now()-start});
      return true;
    } catch {
      controller.abort();
      if (!stopped) log({event:'public-retained', failures:++failures, ready:ready()});
      return false;
    } finally { active = undefined; }
  }
  function refresh() {
    if (stopped) return Promise.resolve(false);
    if (!pending) {
      clearTimeout(timer);
      pending = publish().finally(() => {
        pending = undefined;
        const delay = failures ? Math.min(interval, 30000 * 2 ** Math.min(failures - 1, 7)) : interval;
        if (!stopped) timer = setTimeout(refresh,delay).unref();
      });
    }
    return pending;
  }
  async function load(text,signal) {
    signal.throwIfAborted();
    if (!ready() || !current.frames.has(text)) throw Object.assign(Error('not ready'), {code:'BUSY'});
    return current.frames.get(text);
  }
  function document(path) { return ready() ? current.documents.get(path) : undefined; }
  return {refresh, ready, load, document, stop() { stopped = true; clearTimeout(timer); active?.abort(); }};
}
