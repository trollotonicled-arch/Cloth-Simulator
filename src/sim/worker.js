import { createHost } from './host.js';
const handle = createHost((m, t) => self.postMessage(m, t || []));
let queue = Promise.resolve();
self.onmessage = (e) => { queue = queue.then(() => handle(e.data)); };
