import { existsSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
/** Walk up from this module to the directory containing package.json (works from src/ and dist/src/). */
function findPackageRoot(moduleUrl) {
    let dir = dirname(fileURLToPath(moduleUrl));
    for (let i = 0; i < 4; i++) {
        if (existsSync(join(dir, 'package.json')))
            return dir;
        const parent = dirname(dir);
        if (parent === dir)
            break;
        dir = parent;
    }
    return dirname(dirname(fileURLToPath(moduleUrl)));
}
export const PACKAGE_ROOT = findPackageRoot(import.meta.url);
