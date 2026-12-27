import { createApp } from './lib/server.js';

const { server, host, port, shutdown } = createApp(process.env);
server.listen(port, host, () => console.log(`lifelog-query listening on ${host}:${port}`));
for (const signal of ['SIGTERM', 'SIGINT']) process.once(signal, shutdown);
