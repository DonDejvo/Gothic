# Basis Universal transcoder (third-party code)

`basis_transcoder.js` + `basis_transcoder.wasm`: the official Basis Universal transcoder build, copied unchanged
from the `three` npm package (version 0.180.0, `examples/jsm/libs/basis/`). Used by `engine/gpu/ktx2.js` to turn
the tools' `.ktx2` textures into the GPU's compressed format (ASTC / BC7 / ETC2) when the game loads them.

License: Apache License 2.0 — https://www.apache.org/licenses/LICENSE-2.0

```
Basis Universal™ Supercompressed GPU Texture Compression Library

Copyright © 2016–2026 Binomial LLC.
All rights reserved except as granted under the Apache 2.0 license
(https://github.com/BinomialLLC/basis_universal/blob/master/LICENSE).
"Basis Universal" is a trademark of Binomial LLC.
```

The encoder used by the tools comes from the `ktx2-encoder` npm package (MIT; it bundles the Basis Universal encoder,
Apache-2.0, see its THIRD_PARTY_NOTICES.md).
