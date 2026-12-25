import { createTextDecoderAdapter, validateAscii } from './TextDecoderAdapter.js';
import {
  createByteScanStrategy,
  decodeCharAtFixedWidth1,
  decodeCharAtUtf8,
} from './ScanStrategy/ByteScanStrategy.js';
import { createCharScanStrategy } from './ScanStrategy/CharScanStrategy.js';
import { sniff } from './EncodingDetector.js';
import { defaultEncodingRegistry } from './EncodingRegistry.js';

/**
 * buildProfileForBuffer(bytes, decodingOptions, registry) -> { descriptor, bomLength, scanStrategy }
 *
 * The ONE place encoding decisions are made for BufferSource. Called once
 * per parseBytesArr() call, never per-token — every field on the returned
 * object is a concrete, already-resolved strategy, so BufferSource itself
 * never branches on an encoding name again (Dependency Inversion: BufferSource
 * depends on the ScanStrategy interface, not on "which encoding is this").
 */
export function buildProfileForBuffer(bytes, decodingOptions = {}, registry = defaultEncodingRegistry) {
  const requested = decodingOptions.encoding || 'auto';
  let name, bomLength;
  if (requested === 'auto') {
    const detected = sniff(bytes, registry);
    name = detected.encoding;
    bomLength = detected.bomLength;
  } else {
    name = requested;
    bomLength = 0;
  }
  const descriptor = registry.resolve(name);
  // Validate all bytes, including skipped content and bulk attribute reads.
  // Bound temporary strings and let TextDecoder handle split sequences.
  const fatal = decodingOptions.fatal === true;
  if (fatal && descriptor.name === 'utf8') {
    const validator = createTextDecoderAdapter('utf-8', true);
    const blockSize = 64 * 1024;
    for (let i = bomLength; i < bytes.length; i += blockSize) {
      validator.write(bytes.subarray(i, i + blockSize));
    }
    validator.end();
  } else if (fatal && descriptor.name === 'ascii') {
    validateAscii(bytes, bomLength);
  }
  // Use latin1 for fixed-width reads so ASCII's high bit is never masked.
  const decodeCharAt = descriptor.name === 'utf8' ? decodeCharAtUtf8 : decodeCharAtFixedWidth1;
  const scanStrategy = descriptor.selfSynchronizing
    ? createByteScanStrategy(decodeCharAt, descriptor.name === 'utf8' ? 'utf8' : 'latin1')
    : createCharScanStrategy();

  // scanTagExpEnd() records quote positions as offsets into the *raw
  // buffer* it's scanning. AttributeProcessor.parseAttributes() wants to
  // reuse those offsets directly as indices into the *decoded* attrStr
  // string it receives from readStr(). Those two only line up when one
  // buffer unit == one decoded character:
  //   - CharScanStrategy: always safe — it scans the already-decoded string,
  //     same string readStr() hands back.
  //   - ByteScanStrategy + fixed-width decode (ascii/latin1, and any custom
  //     self-synchronizing single-byte encoding): safe — 1 byte == 1 char.
  //   - ByteScanStrategy + utf8: NOT safe — non-ASCII characters are 2-4
  //     bytes each, so a byte offset recorded mid-scan can land in the
  //     middle of a character once decoded. AttributeProcessor falls back to
  //     its own quote scan in this case (see `quotePairsUsable`).
  const quotePairsUsable = !descriptor.selfSynchronizing || descriptor.name !== 'utf8';

  return {
    descriptor,
    bomLength,
    scanStrategy,
    decodeFirst: !descriptor.selfSynchronizing,
    quotePairsUsable,
    fatal, // carried through for BufferSource's decodeFirst path — see #38
  };
}

/**
 * buildDecoderForStream(decodingOptions, registry) -> descriptor's stateful
 * decoder, for FeedableSource/StreamSource. These two are already decode-
 * first architecturally (see CharScanStrategy's doc comment) so they only
 * ever need the decoder half of a profile, never a scan strategy.
 *
 * Streaming auto-detection (peeking enough of the first feed() chunk before
 * a decoder can even be constructed) is NOT implemented in this pass — see
 * the companion doc's "Known follow-ups" section. Until then, 'auto' on a
 * streaming source falls back to utf8, same as today's hardcoded behavior.
 */
export function buildDecoderForStream(decodingOptions = {}, registry = defaultEncodingRegistry) {
  const requested = decodingOptions.encoding && decodingOptions.encoding !== 'auto'
    ? decodingOptions.encoding
    : 'utf8';
  return registry.resolve(requested).createDecoder({ fatal: decodingOptions.fatal === true });
}
