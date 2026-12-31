// luaparse resolution.
//
// npm installs bring their own copy. The GitHub Action runs the committed tree with no
// install step, so fall back to the vendored file (MIT, see vendor/LICENSE.luaparse).

import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { LuaParserModule } from './lua-ast.js';
import { PACKAGE_ROOT } from './root.js';

let mod: LuaParserModule;
try {
  const pkg = (await import('luaparse')) as { default: LuaParserModule };
  mod = pkg.default;
} catch {
  const vendored = (await import(pathToFileURL(join(PACKAGE_ROOT, 'vendor', 'luaparse.cjs')).href)) as {
    default: LuaParserModule;
  };
  mod = vendored.default;
}

export default mod;
