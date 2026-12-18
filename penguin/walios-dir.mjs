// Where walios's source folder is: $WALIOS, or the walios checkout this folder sits in (penguin/ is a folder of the walios repo, branch penguin).
import path from 'node:path'; import { fileURLToPath } from 'node:url';
export const WALIOS = (process.env.WALIOS || path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..')).replace(/\\/g, '/');
