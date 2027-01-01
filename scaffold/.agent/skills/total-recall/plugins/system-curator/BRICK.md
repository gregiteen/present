# System Curator Brick

Assistant-Teacher SSSS, Rules, and CLI metadata curator across Present brains and post-preflight receipts.

## Standalone Usage

Copy or vendor `capability/index.mjs` into any ESM JavaScript or TypeScript application:

```js
import { createClient, describeCapability } from './capability/index.mjs';

const info = describeCapability();
const client = createClient({ fetchImpl: globalThis.fetch });
```

## Contract

- Explicit function parameters only (no implicit environment reads or host CLI dependencies).
- Injectable `fetchImpl` for offline testing and custom HTTP transports.
- Returns structured plain data and throws explicit errors on failure.
