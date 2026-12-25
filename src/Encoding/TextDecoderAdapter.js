/**
 * TextDecoderAdapter — gives a { write(buf): string, end(): string } shaped
 * stateful decoder, same contract every EncodingRegistry descriptor already
 * promises, but built on the global TextDecoder instead of Node's
 * node:string_decoder.
 *
 * Why this exists: node:string_decoder is Node-only. Bundling it for a
 * browser target fails outright (no browser polyfill is registered by
 * default). TextDecoder is available natively in every modern browser *and*
 * in Node (global since Node 11), and it already supports incremental,
 * chunk-safe decoding via { stream: true } — a multi-byte character split
 * across two write() calls is buffered internally and stitched together on
 * the next call, same safety guarantee StringDecoder gave.
 *
 * Scope: only replaces the five *built-in* encodings (utf8, ascii, latin1,
 * utf16le, utf16be). Fully custom Node-only decoders (e.g. iconv-lite based
 * Shift_JIS) registered via `decoding.customDecoders` are untouched — they
 * keep supplying their own createDecoder() and are expected to only run
 * under Node, same as before.
 */

import { ParseError, ErrorCode } from '../ParseError.js';

/**
 * @param {string} label - a valid TextDecoder label ('utf-8', 'utf-16le', ...)
 * @param {boolean} [fatal] - see GitHub #38. Default false preserves the
 *   original permissive behavior (invalid sequences silently become
 *   U+FFFD). true makes TextDecoder throw on an invalid sequence instead —
 *   surfaced here as a ParseError so callers only ever need to check
 *   `instanceof ParseError`, never a raw DOMException/TypeError.
 * @returns {{ write(buf: Uint8Array): string, end(): string }}
 */
export function createTextDecoderAdapter(label, fatal = false) {
  const decoder = new TextDecoder(label, { fatal, ignoreBOM: true });
  return {
    write(buf) {
      // stream:true holds back a trailing partial multi-byte sequence
      // instead of emitting U+FFFD for it, and prepends it on the next call.
      try {
        return decoder.decode(buf, { stream: true });
      } catch (err) {
        throw toEncodingError(err, label);
      }
    },
    end() {
      // Final call, no more bytes coming — flush anything held back.
      // Non-fatal: a non-empty result here means genuinely truncated
      // input; TextDecoder substitutes U+FFFD for it, matching
      // StringDecoder's prior behavior. Fatal: throws instead.
      try {
        return decoder.decode();
      } catch (err) {
        throw toEncodingError(err, label);
      }
    },
  };
}

function toEncodingError(err, label) {
  // fatal:true makes TextDecoder.decode() throw a TypeError, never a
  // ParseError of its own accord — normalize it so every error this
  // library throws is a ParseError, same guarantee as everywhere else.
  if (err instanceof ParseError) return err;
  return new ParseError(
    `Invalid ${label} byte sequence: ${err.message}`,
    ErrorCode.INVALID_ENCODED_SEQUENCE
  );
}

// Keep the existing byte-swap adapter for runtimes with limited UTF-16 support.
export function createUtf16BeAdapter(fatal = false) {
  const inner = createTextDecoderAdapter('utf-16le', fatal);
  let pending = null; // holds a single odd leftover byte across writes

  return {
    write(buf) {
      let work = pending ? concatBytes(pending, buf) : buf;
      pending = null;
      if (work.length % 2 === 1) {
        pending = Uint8Array.of(work[work.length - 1]);
        work = work.subarray(0, work.length - 1);
      }
      const swapped = swapBytePairs(work);
      return inner.write(swapped);
    },
    end() {
      const out = inner.end();
      // A genuinely odd total byte count is itself an invalid utf16be
      // sequence — the trailing lone byte can never form a complete code
      // unit. Non-fatal: surface it the same way TextDecoder would (a
      // trailing truncation becomes U+FFFD). Fatal: throw instead.
      if (pending) {
        if (fatal) {
          throw new ParseError(
            'Invalid utf-16be byte sequence: odd number of total bytes (incomplete trailing code unit)',
            ErrorCode.INVALID_ENCODED_SEQUENCE
          );
        }
        return out + '\ufffd';
      }
      return out;
    },
  };
}

/**
 * True single-byte Latin-1 (ISO-8859-1) decoder: a direct byte -> code-point
 * mapping, byte value 0x00-0xFF -> the Unicode code point of the same
 * value. No native TextDecoder label gives this — per the WHATWG Encoding
 * Standard, both the 'iso-8859-1' and 'latin1' labels are aliases of
 * 'windows-1252', which disagrees with true Latin-1 for bytes 0x80-0x9F
 * (see GitHub #40). Every byte 0x00-0xFF is already a valid Latin-1
 * character, so there is no "fatal" mode here — unlike ascii/utf-8/utf-16,
 * Latin-1 input can never contain an invalid byte sequence.
 *
 * Single-byte also means there's never a split character to carry across
 * write() calls (unlike utf16be's odd-byte carry above) — stateless,
 * trivial, and markedly faster than routing through TextDecoder.
 */
export function createLatin1Adapter() {
  return {
    write(buf) {
      return bytesToDirectMapping(buf);
    },
    end() {
      return '';
    },
  };
}

/**
 * True 7-bit ASCII decoder, sharing the same direct byte -> code-point
 * mapping as createLatin1Adapter() above for bytes 0x00-0x7F (identical to
 * real ASCII there) — see GitHub #40. This intentionally does *not* use
 * TextDecoder's 'windows-1252'/'iso-8859-1' labels for bytes 0x80-0xFF
 * (never legal ASCII) either, so that parse()/parseBytesArr() (which
 * already use this exact mapping via BufferSource's byte-scan fast path)
 * and feed()/parseStream() finally decode the same bytes the same way.
 *
 * @param {boolean} [fatal] - false (default): a byte >=0x80 is accepted
 *   permissively via the same direct mapping as Latin-1 — matches the
 *   registry's pre-existing "lenient" design intent for ASCII, just with a
 *   consistent mapping instead of an inconsistent windows-1252 one. true:
 *   reject any byte >=0x80 as invalid, per strict 7-bit ASCII.
 */
export function createAsciiAdapter(fatal = false) {
  return {
    write(buf) {
      if (fatal) validateAscii(buf);
      return bytesToDirectMapping(buf);
    },
    end() {
      return '';
    },
  };
}

/**
 * String.fromCharCode(byte) for every byte, chunked so a huge buffer never
 * blows the call-stack/argument-count limit of Function.prototype.apply.
 */
export function validateAscii(bytes, start = 0) {
  for (let i = start; i < bytes.length; i++) {
    if (bytes[i] > 0x7f) {
      throw new ParseError(
        `Invalid ASCII byte 0x${bytes[i].toString(16)}`,
        ErrorCode.INVALID_ENCODED_SEQUENCE
      );
    }
  }
}

function bytesToDirectMapping(bytes) {
  if (typeof Buffer !== 'undefined' && Buffer.isBuffer(bytes)) return bytes.toString('latin1');
  const CHUNK = 0x2000;
  let out = '';
  for (let i = 0; i < bytes.length; i += CHUNK) {
    out += String.fromCharCode.apply(null, bytes.subarray(i, Math.min(bytes.length, i + CHUNK)));
  }
  return out;
}

function concatBytes(a, b) {
  const out = new Uint8Array(a.length + b.length);
  out.set(a, 0);
  out.set(b, a.length);
  return out;
}

function swapBytePairs(bytes) {
  const swapped = new Uint8Array(bytes);
  for (let i = 0; i + 1 < swapped.length; i += 2) {
    const tmp = swapped[i];
    swapped[i] = swapped[i + 1];
    swapped[i + 1] = tmp;
  }
  return swapped;
}
