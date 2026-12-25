import { ParseError, ErrorCode } from '../ParseError.js';

// Return the first byte after the declaration, 0 if absent, or -1 if
// additional bytes are needed. Resume at the previous chunk boundary.
function declarationEnd(bytes, bom, previous = 0) {
  const offset = bom?.bomLength || 0;
  const name = bom?.descriptor.name;
  const wide = name === 'utf16le' || name === 'utf16be';
  const width = wide ? 2 : 1;
  const low = name === 'utf16be' ? 1 : 0;
  const read = i => wide && bytes[i + 1 - low] !== 0 ? -1 : bytes[i + low];
  const start = '<?xml';
  for (let k = 0; k < start.length; k++) {
    const i = offset + k * width;
    if (i + width > bytes.length) return -1;
    if (read(i) !== start.charCodeAt(k)) return 0;
  }
  const space = offset + start.length * width;
  if (space + width > bytes.length) return -1;
  if (![9, 10, 13, 32].includes(read(space))) return 0; // e.g. xml-stylesheet
  const resume = previous - (wide ? (previous - offset) % 2 : 0);
  for (let i = Math.max(space + width, resume); i + width <= bytes.length; i += width) {
    if (read(i) === 62) return read(i - width) === 63 ? i + width : 0;
  }
  return -1;
}

export function needsMoreBytes(bytes, registry, previous) {
  const candidates = registry.bomCandidates();
  // Wait for partial signatures before selecting a shorter matching BOM.
  for (const { bomBytes } of candidates) {
    if (bytes.length < bomBytes.length && bomBytes.subarray(0, bytes.length).equals(bytes)) return true;
  }
  return declarationEnd(bytes, matchBom(bytes, registry), previous) === -1;
}

export function sniff(bytes, registry) {
  const bomMatch = matchBom(bytes, registry);
  const end = declarationEnd(bytes, bomMatch);
  let declaredEncoding = null;
  if (end > 0) {
    const declaration = bytes.subarray(bomMatch?.bomLength || 0, end);
    const name = bomMatch?.descriptor.name;
    const prefix = name === 'utf16le' || name === 'utf16be'
      ? new TextDecoder(name === 'utf16le' ? 'utf-16le' : 'utf-16be').decode(declaration)
      : declaration.toString('latin1');
    const match = prefix.match(/encoding\s*=\s*["']([^"']+)["']/i);
    if (match) declaredEncoding = match[1].toLowerCase();
  }

  if (bomMatch && declaredEncoding && !sameEncoding(bomMatch.descriptor.name, declaredEncoding, registry)) {
    throw new ParseError(
      `Byte-order mark indicates "${bomMatch.descriptor.name}" but the XML declaration says encoding="${declaredEncoding}"`,
      ErrorCode.ENCODING_MISMATCH
    );
  }

  if (bomMatch) {
    return { encoding: bomMatch.descriptor.name, bomLength: bomMatch.bomLength, declaredEncoding };
  }
  if (declaredEncoding) {
    return { encoding: declaredEncoding, bomLength: 0, declaredEncoding };
  }
  return { encoding: 'utf8', bomLength: 0, declaredEncoding: null };
}

function matchBom(bytes, registry) {
  for (const descriptor of registry.bomCandidates()) {
    const sig = descriptor.bomBytes;
    if (bytes.length >= sig.length && sig.equals(bytes.subarray(0, sig.length))) {
      return { descriptor, bomLength: sig.length };
    }
  }
  return null;
}

function sameEncoding(a, b, registry) {
  // A declared "UTF-16" with no byte-order suffix is valid XML (the BOM is
  // what settles the byte order) and must be treated as agreeing with
  // whichever UTF-16 variant the BOM actually found — it's not registered
  // as its own resolvable encoding (resolving it without BOM context would
  // be genuinely ambiguous), so it needs this explicit special case rather
  // than falling through to registry.resolve() below.
  const bare = String(b).toLowerCase().replace(/[-_]/g, '');
  if (bare === 'utf16' && (a === 'utf16le' || a === 'utf16be')) return true;
  try {
    return registry.resolve(a).name === registry.resolve(b).name;
  } catch {
    return false;
  }
}
