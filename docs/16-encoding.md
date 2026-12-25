# Encoding support

FXP intelligently handles many different character encodings, not just UTF‑8. 

## Quick usage

```js
// Auto-detect (default) — sniffs a BOM or an <?xml ... encoding="..."?>
// declaration; falls back to UTF-8 if neither is present.
new XMLParser().parseBytesArr(buffer);

// Explicit — skips detection entirely.
new XMLParser({ decoding: { encoding: 'utf16le' } }).parseBytesArr(buffer);

// Custom encoding FXP doesn't ship natively (e.g. Shift_JIS via iconv-lite).
new XMLParser({
  decoding: {
    encoding: 'shift_jis',
    customDecoders: {
      shift_jis: {
        createDecoder: () => iconv.getDecoder('shift_jis'),
        selfSynchronizing: false, // see "Adding an encoding" below
      },
    },
  },
});
```

## Rejecting malformed bytes

`decoding.fatal` defaults to `false`. Enable it to reject malformed UTF-8,
UTF-16LE, UTF-16BE and ASCII in byte input.

```js
import XMLParser, { ErrorCode } from '@nodable/flexible-xml-parser';

const parser = new XMLParser({ decoding: { fatal: true } });
try {
  parser.parse(Buffer.from([60, 114, 62, 255, 60, 47, 114, 62]));
} catch (error) {
  if (error.code !== ErrorCode.INVALID_ENCODED_SEQUENCE) throw error;
  console.error('Invalid bytes in the XML document');
}
```

The same option applies to `parseBytesArr()`, `feed()` with `end()`, and
`parseStream()`. Always finish a feed session. A trailing partial character
can only be diagnosed when the decoder flushes. A valid encoded U+FFFD
is allowed. Pass raw bytes to check encoding. JavaScript strings have
already been decoded and cannot reveal the original bytes.

| Byte encoding | Default behaviour | With `fatal: true` |
| --- | --- | --- |
| UTF-8 and UTF-16 | Decoding can substitute U+FFFD | Reject illegal or incomplete sequences |
| ASCII or US-ASCII | Preserve bytes above 0x7F as U+0080–U+00FF | Reject bytes above 0x7F |
| Latin-1 or ISO-8859-1 | Map each byte directly to its code point | Same mapping, all bytes are defined |

These rules cover decoding only. XML syntax and character checks still apply.
Latin-1 byte 0x80 now produces U+0080 in streams as well as buffers. Users
who need Windows-1252 should register a decoder for that encoding.
Custom decoder factories can read the optional `{ fatal }` argument and
must implement their own validation. The registry also calls the factory
without arguments to check its interface. Supply custom BOM signatures as
Buffers. The parser copies them when it builds its options.

## 1. Default Behaviour: Auto‑Detection

If you don’t specify anything, the parser figures out the encoding for you:

- It first looks for a **Byte Order Mark (BOM)** at the very beginning of the file/stream (e.g. `EF BB BF` for UTF‑8, `FF FE` for UTF‑16LE).
- It checks the leading XML declaration using the byte order indicated by the BOM. A UTF-16 BOM accepts generic `UTF-16` or the corresponding explicit byte order. A conflicting declaration raises `ENCODING_MISMATCH` even when `fatal` is false.
- Without a BOM, an ASCII-compatible declaration can select the encoding.
- If neither exists, it falls back to **UTF‑8** (the XML spec default).

All of this happens automatically – you just call `.parse()` or `.parseBytesArr()` as usual.

```js
const parser = new XMLParser();
const result = parser.parseBytesArr(buffer);   // auto‑detects
```

## 2. Explicitly Setting an Encoding

You can skip auto‑detection and tell the parser which encoding to use. This is useful when you already know the encoding or want to force a specific one.

```js
const parser = new XMLParser({
  decoding: { encoding: 'utf16le' } //'auto' (default)
});
const result = parser.parseBytesArr(buffer);
```

The parser then uses that encoding directly – no BOM/declaration sniffing.

Supported built‑in encodings:  
`'utf8'`, `'ascii'`, `'latin1'` (also `'iso‑8859‑1'`), `'utf16le'`, `'utf16be'` (Node.js doesn’t have a native UTF‑16BE decoder, so FXP implements one by byte‑swapping).

## 3. Custom Encodings (e.g. Shift_JIS, GBK)

If you need an encoding not built in (like Japanese Shift_JIS), you can register a custom decoder. The decoder must follow Node’s `StringDecoder` interface – it has `write(buffer)` and `end()` methods.

You supply it via the `customDecoders` option, scoped to a single parser instance:

```js
import iconv from 'iconv-lite';

const parser = new XMLParser({
  decoding: {
    encoding: 'shift_jis',
    customDecoders: {
      shift_jis: {
        createDecoder: () => iconv.getDecoder('shift_jis'),
        selfSynchronizing: false   // important – read below
      }
    }
  }
});
```

The `selfSynchronizing` flag tells the parser whether it’s safe to scan the raw bytes for angle brackets (`<`, `>`, `"`, `'`).  
**Most multi‑byte encodings are NOT self‑synchronizing** – an ASCII delimiter byte can accidentally appear inside a multi‑byte character, causing the parser to mis‑identify tag boundaries.  
**Only set `selfSynchronizing: true` if you are absolutely sure** – the default `false` is safe (it decodes everything first, which is slightly slower but correct).

## 4. How It Works Internally (Two Scanning Strategies)

The parser has two completely different ways to read your XML, chosen once per document based on the encoding:

- **Byte‑scanning (fast)** – used for self‑synchronizing encodings (UTF‑8, ASCII, Latin‑1).  
  It walks through the raw bytes, looking for delimiter bytes (`<`, `>`, etc.). This is extremely fast, but only works because we know those byte values can never appear as part of a longer character.

- **Character‑scanning (slower but safe)** – used for encodings that are *not* self‑synchronizing (UTF‑16, custom multi‑byte).  
  The parser first decodes the entire input into a JavaScript string, then scans that string character‑by‑character. This is the same algorithm used for `StringSource` input, so it’s proven correct.

You don’t have to choose – FXP picks the right one based on the encoding you’ve set or auto‑detected.

For streaming input (`feed()`/`end()` or `parseStream()`), the parser buffers a small amount of raw bytes until it can determine the encoding, then decodes and continues. This ensures auto‑detection works even when the declaration is split across chunks.

## 5. Important Limitations & Caveats

- **BOM vs declared encoding mismatch** – If the BOM says UTF‑8 but the XML declaration says `encoding="UTF‑16"`, the parser throws a hard error (`ENCODING_MISMATCH`). It does not silently pick one – that would be ambiguous and error‑prone.
- **Streaming auto-detection** – The parser holds partial BOMs and declarations across chunk boundaries. An unfinished declaration is subject to `feedable.maxBufferSize`.
- **Custom encoders must be correctly implemented** – If your `createDecoder()` doesn’t return an object with `write` and `end`, the parser throws immediately during registration, not later during parsing.
- **`selfSynchronizing: true` is an advanced opt‑in** – Only set it if you are 100% sure that no byte that looks like `<`, `>`, `"`, or `'` can appear inside a multi‑byte character in that encoding. Getting it wrong will cause silent data corruption, not a crash.
- **Input types** – The encoding features apply to `Buffer` or `Uint8Array` inputs. If you pass a JavaScript string already, no decoding is needed.
- **Performance** – Strict UTF-8 and ASCII validation adds one pass over buffer input, including attributes and skipped content. UTF-8 validation uses 64 KiB blocks. The default path skips this pass. Streams validate during decoding.

---

## 6. Summary

| Aspect | What FXP does |
|--------|---------------|
| **Auto‑detect** | BOM → XML declaration → UTF‑8 |
| **Explicit** | Set `decoding.encoding` to any supported/custom name |
| **Custom** | Register via `customDecoders` with a `StringDecoder`‑compatible factory |
| **Fast path** | Byte‑scanning for self‑synchronizing encodings (UTF‑8, ASCII, Latin‑1) |
| **Safe path** | Char‑scanning for everything else (UTF‑16, Shift_JIS, etc.) |
| **Error/position reporting** | Index-only (absolute offset) — no line/column tracking |
| **Conflict handling** | BOM vs declared encoding mismatch → throws error |

You can use the parser with any encoding you need, and the complexity is hidden behind a clean API. The default “just works” behaviour for UTF‑8 remains unchanged, while power users can plug in any encoding supported by the Node ecosystem.

---

Buffer/typed-array input to `parse()` is routed through the same encoding-aware
path as `parseBytesArr()` — it no longer does an unconditional UTF-8
`toString()` before FXP ever sees it.

## Why this needed more than "pick a decoder"

FXP has three input sources, and they don't all work the same way underneath:

- **`StringSource`** — input is already a JS string. Nothing to decode.
- **`FeedableSource` / `StreamSource`** — bytes are decoded to a JS string
  incrementally (`node:string_decoder`) *before* any scanning happens. All
  tag/attribute/text scanning already runs on decoded characters.
- **`BufferSource`** — scans the raw `Buffer` directly, byte by byte, for
  speed (`scanTagExpEnd`, `readUpto*`). This is only safe for
  **self-synchronizing** encodings — ones where an ASCII delimiter byte
  (`<`, `>`, `"`, `'`) can never occur as part of a different character's
  bytes. That's true for UTF-8 and any single-byte encoding, but **false**
  for UTF-16 and several legacy multi-byte encodings (Shift_JIS, GBK/GB18030,
  Big5, EUC-JP/KR all have byte ranges that collide with ASCII delimiter
  values).

So this isn't just a decoder swap — `BufferSource` has two genuinely different
ways to scan, chosen once per document, not per character.

## Architecture (`src/Encoding/`)

```
EncodingRegistry.js       — descriptors (utf8/ascii/latin1/utf16le/utf16be by
                             default) + register()/resolve(), fail-fast validated
EncodingDetector.js       — pure function: sniff(bytes, registry) -> {encoding, bomLength}
EncodingProfile.js        — the one place that turns "which encoding" into
                             concrete strategy objects, for BufferSource
ScanStrategy/
  ByteScanStrategy.js      — byte-indexed scanning, for self-synchronizing
                             encodings (utf8/ascii/latin1)
  CharScanStrategy.js      — char-indexed scanning on an eagerly-decoded
                             string, for everything else (utf16le/be, or a
                             custom encoding that isn't self-synchronizing)
```

`BufferSource` never branches on an encoding name. At construction it's handed
a resolved `profile` (from `EncodingProfile.buildProfileForBuffer`) and does
`Object.assign(this, profile.scanStrategy)` once — every `readCh`/`readStr`/
`scanTagExpEnd`/etc. call afterward just runs whichever strategy was assigned,
with zero per-call overhead or branching.

`FeedableSource`/`StreamSource` don't need a scan-strategy fork at all (they're
always decode-first) — they just need the right decoder, resolved the same way
via the registry, or via the auto-detect state machine described below.

## Auto-detection

Both input paths inspect a leading declaration through its closing `?>`,
including UTF-16 code units split across chunks. There is no fixed 200-byte
cutoff. Once the encoding is known, streaming decodes the held bytes and
continues with the same decoder for the rest of the input. Explicit
`decoding.encoding` bypasses auto-detection and BOM conflict checks.

## Position reporting (index-only)

FXP does not track line/column anywhere. Every source exposes a single
`startIndex` — a character offset for `StringSource`/`FeedableSource`/
`StreamSource`, or a byte offset for `BufferSource` (bytes, not characters,
since that source scans the raw buffer directly for speed). `errorPositionOf()`
in `util.js` just reads that field; there is no per-encoding correction step.

This used to be a two-counter system (`cols` counted in bytes, a second
`_charCol` counter maintained incrementally to correct it for multi-byte
UTF-8) with its own `PositionCorrector` module. It was removed because
nothing in the parser actually needs line/column — dropping the bookkeeping
that produced it, on every character and every bulk-read span, is a
straightforward speed win with no functional loss: a caller that wants
line/column can still derive it from `index` plus the original document
text.

## Adding a new encoding

```js
import EncodingRegistry, { defaultEncodingRegistry } from './src/Encoding/EncodingRegistry.js';

defaultEncodingRegistry.register({
  name: 'shift_jis',
  selfSynchronizing: false, // see below — default and safe unless proven otherwise
  variableWidth: true,
  createDecoder: () => iconv.getDecoder('shift_jis'), // { write(buf)->str, end()->str }
});
```

or scoped to one `XMLParser` instance via `decoding.customDecoders` (shown
above) — this builds a private registry for that instance so it doesn't leak
into other `XMLParser`s in the same process.

`createDecoder()` must return an object shaped like Node's own
`StringDecoder`: `{ write(buf): string, end(): string }`. Validated at
registration time — a broken shape throws immediately
(`ErrorCode.INVALID_DECODER`), not on first use three parses later.

**`selfSynchronizing`**: only set this to `true` if you've actually verified
an ASCII delimiter byte value can never appear as part of one of your
encoding's multi-byte sequences. Getting this wrong makes `BufferSource`
misidentify tag/attribute boundaries — a correctness bug, not a crash, which
is exactly why the default is `false` (safe, slightly slower decode-first
path) and speed is opt-in, not assumed.

## What this does *not* cover yet

- No dedicated regression spec isolating the `BufferSource` prerequisite fix
  (readCh/readChAt disagreeing with readStr on multi-byte content) — it's
  covered indirectly by the general encoding specs, but a standalone spec
  would pin it down more precisely if it ever regresses.
- `readPiExp()` (processing instructions) and `DocTypeReader.js` were
  investigated as a possible gap and found to already be encoding-safe: both
  only ever call `source.readCh()/.readChAt()/.canRead()`, never index the
  raw buffer directly, so whichever scan strategy `BufferSource` was
  constructed with already applies to them automatically. No changes were
  needed there. (A separate, encoding-*independent* inconsistency in
  `canRead(n)`'s offset formula on `BufferSource`/`StringSource` — unrelated
  to this feature — has since been fixed; see the main project map's
  architecture notes.)
