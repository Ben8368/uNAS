import { fileURLToPath } from 'node:url';
import { compose } from '../system/compose.mjs';

const output = fileURLToPath(new URL('../../.product/', import.meta.url));
await compose(output, 1, { appDirectory: 1, instances: 1 });
