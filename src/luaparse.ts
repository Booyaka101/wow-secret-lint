// luaparse resolution.
//
// npm installs bring their own copy. The GitHub Action runs the committed tree with no
// install step, so fall back to the vendored file (MIT, see vendor/LICENSE.luaparse).

import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import type { LuaParserModule } from './lua-ast.js';
import { PACKAGE_ROOT } from './root.js';

type LuaparseImport = { default?: LuaParserModule } & Partial<LuaParserModule>;

function unwrap(imported: LuaparseImport): LuaParserModule {
  const candidate = imported.default ?? imported;
  if (!candidate || typeof candidate.parse !== 'function') {
    throw new Error('luaparse module does not export a parse() function');
  }
  return candidate as LuaParserModule;
}

let mod: LuaParserModule;
try {
  mod = unwrap((await import('luaparse')) as LuaparseImport);
} catch {
  mod = unwrap((await import(pathToFileURL(join(PACKAGE_ROOT, 'vendor', 'luaparse.cjs')).href)) as LuaparseImport);
}

export default mod;
