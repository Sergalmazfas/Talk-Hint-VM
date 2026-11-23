# Approved 682 bootstrap

`682-v2-bootstrap.json.gz.b64` contains the **complete accepted JSON proof**,
gzip-compressed and Base64-encoded. It is not a synthetic fixture or a replacement
model answer. No package installation or external download is needed.

The owner script resolves it relative to `import.meta.url`, decompresses it with
Node's built-in zlib and verifies its canonical semantic SHA-256:

`3a5208720f63a1c428e24bb38ee3fc819cd32f5abe42f472af6ca7a0accba45f`

The production operation independently verifies the same pinned hash and proof
structure. Clean-copy tests run both `--status` and `--activate` from an unrelated
working directory using only the tracked script and this file, with mocked HTTP.
Importing the proof does not pay Maria or Seva again.

To inspect locally, without credentials, HTTP or model calls:

```sh
node --input-type=module -e 'import {approved682Envelope} from "./script/approved-682-owner.mjs"; console.log(JSON.stringify(await approved682Envelope(), null, 2))'
```
