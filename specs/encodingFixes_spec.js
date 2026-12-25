import XMLParser from "../src/XMLParser.js";
import { ParseError, ErrorCode } from "../src/ParseError.js";
import { defaultEncodingRegistry } from "../src/Encoding/EncodingRegistry.js";

// Helpers ---------------------------------------------------------------

function parseFeed(options, chunks) {
  const parser = new XMLParser(options);
  for (const chunk of [].concat(chunks)) parser.feed(chunk);
  return parser.end();
}

/** Node has no native 'utf16be' Buffer encoding — build it by byte-swapping utf16le. */
function utf16be(str) {
  const le = Buffer.alloc(str.length * 2);
  le.write(str, 0, 'utf16le');
  const be = Buffer.alloc(le.length);
  for (let i = 0; i < le.length; i += 2) {
    be[i] = le[i + 1];
    be[i + 1] = le[i];
  }
  return be;
}

describe("GitHub #37 — Buffer-valued options survive buildOptions()", () => {

  it("preserves a Buffer bomBytes value (not mangled into a plain object) after option merging", () => {
    const parser = new XMLParser({
      decoding: {
        customDecoders: {
          mycustom: {
            bomBytes: Buffer.from([0x00, 0x01]),
            createDecoder: () => ({ write: (b) => b.toString('latin1'), end: () => '' }),
          },
        },
      },
    });
    const resolved = parser.options.decoding._registry.resolve('mycustom');
    expect(Buffer.isBuffer(resolved.bomBytes)).toBe(true);
    expect(resolved.bomBytes).toEqual(Buffer.from([0x00, 0x01]));
  });

  it("correctly auto-detects and strips a custom encoding's Buffer BOM, instead of silently falling through to utf8", () => {
    const parser = new XMLParser({
      decoding: {
        encoding: 'auto',
        customDecoders: {
          mycustom: {
            bomBytes: Buffer.from([0x00, 0x01]),
            selfSynchronizing: true,
            createDecoder: () => ({ write: (b) => b.toString('latin1'), end: () => '' }),
          },
        },
      },
    });
    const doc = Buffer.concat([Buffer.from([0x00, 0x01]), Buffer.from('<root>x</root>')]);
    const result = parser.parse(doc);
    expect(result.root).toBe('x');
  });

});

describe("GitHub #38 — decoding.fatal option", () => {

  const invalidUtf8 = Buffer.concat([Buffer.from('<root>'), Buffer.from([0xff, 0xfe]), Buffer.from('</root>')]);

  it("defaults to permissive decoding (fatal unset): invalid UTF-8 silently becomes U+FFFD via parse()", () => {
    const result = new XMLParser().parse(invalidUtf8);
    expect(result.root).toBe('\ufffd\ufffd');
  });

  it("defaults to permissive decoding (fatal unset): invalid UTF-8 silently becomes U+FFFD via feed()/end()", () => {
    const result = parseFeed({}, invalidUtf8);
    expect(result.root).toBe('\ufffd\ufffd');
  });

  it("fatal:true throws ParseError(INVALID_ENCODED_SEQUENCE) for invalid UTF-8 via parse()", () => {
    expect(() => new XMLParser({ decoding: { fatal: true } }).parse(invalidUtf8))
      .toThrowMatching((e) => e instanceof ParseError && e.code === ErrorCode.INVALID_ENCODED_SEQUENCE);
  });

  it("fatal:true throws ParseError(INVALID_ENCODED_SEQUENCE) for invalid UTF-8 via feed()/end()", () => {
    expect(() => parseFeed({ decoding: { fatal: true } }, invalidUtf8))
      .toThrowMatching((e) => e instanceof ParseError && e.code === ErrorCode.INVALID_ENCODED_SEQUENCE);
  });

  it("fatal:true does not affect valid UTF-8 content", () => {
    const result = new XMLParser({ decoding: { fatal: true } }).parse(Buffer.from('<root>héllo</root>', 'utf8'));
    expect(result.root).toBe('héllo');
  });

  it("fatal:true throws for an ASCII byte >=0x80, identically via parse() and feed()/end()", () => {
    const doc = Buffer.concat([Buffer.from('<root>'), Buffer.from([0xe9]), Buffer.from('</root>')]);
    const opts = { decoding: { encoding: 'ascii', fatal: true } };
    let parseErr, feedErr;
    try { new XMLParser(opts).parse(doc); } catch (e) { parseErr = e; }
    try { parseFeed(opts, doc); } catch (e) { feedErr = e; }
    expect(parseErr instanceof ParseError).toBe(true);
    expect(feedErr instanceof ParseError).toBe(true);
    expect(parseErr.code).toBe(ErrorCode.INVALID_ENCODED_SEQUENCE);
    expect(feedErr.code).toBe(ErrorCode.INVALID_ENCODED_SEQUENCE);
  });

  it("is a no-op for latin1 — every byte 0x00-0xFF is already a valid Latin-1 character", () => {
    const doc = Buffer.concat([Buffer.from('<root>'), Buffer.from([0x80]), Buffer.from('</root>')]);
    const result = new XMLParser({ decoding: { encoding: 'latin1', fatal: true } }).parse(doc);
    expect(result.root).toBe('\u0080');
  });

  it("fatal:true throws for a truncated (odd total length) utf16be sequence, via parse() and feed()/end()", () => {
    const bom = Buffer.from([0xfe, 0xff]);
    const body = utf16be('<root>x</root>');
    const withStray = Buffer.concat([bom, body, Buffer.from([0x41])]);
    const opts = { decoding: { encoding: 'utf16be', fatal: true } };
    expect(() => new XMLParser(opts).parse(withStray))
      .toThrowMatching((e) => e instanceof ParseError && e.code === ErrorCode.INVALID_ENCODED_SEQUENCE);
    expect(() => parseFeed(opts, withStray))
      .toThrowMatching((e) => e instanceof ParseError && e.code === ErrorCode.INVALID_ENCODED_SEQUENCE);
  });

});

describe("GitHub #39 — UTF-16 BOM vs. declared-encoding mismatch detection", () => {

  it("throws ENCODING_MISMATCH when a UTF-16LE BOM conflicts with encoding=\"UTF-8\" in the declaration", () => {
    const decl = Buffer.alloc(`<?xml version="1.0" encoding="UTF-8"?><root>x</root>`.length * 2);
    decl.write(`<?xml version="1.0" encoding="UTF-8"?><root>x</root>`, 0, 'utf16le');
    const full = Buffer.concat([Buffer.from([0xff, 0xfe]), decl]);
    expect(() => new XMLParser().parse(full))
      .toThrowMatching((e) => e instanceof ParseError && e.code === ErrorCode.ENCODING_MISMATCH);
  });

  it("throws ENCODING_MISMATCH when a UTF-16BE BOM conflicts with encoding=\"UTF-8\" in the declaration", () => {
    const decl = utf16be(`<?xml version="1.0" encoding="UTF-8"?><root>x</root>`);
    const full = Buffer.concat([Buffer.from([0xfe, 0xff]), decl]);
    expect(() => new XMLParser().parse(full))
      .toThrowMatching((e) => e instanceof ParseError && e.code === ErrorCode.ENCODING_MISMATCH);
  });

  it("does not throw when the UTF-16LE BOM matches an explicit encoding=\"UTF-16LE\" declaration", () => {
    const decl = Buffer.alloc(`<?xml version="1.0" encoding="UTF-16LE"?><root>x</root>`.length * 2);
    decl.write(`<?xml version="1.0" encoding="UTF-16LE"?><root>x</root>`, 0, 'utf16le');
    const full = Buffer.concat([Buffer.from([0xff, 0xfe]), decl]);
    expect(new XMLParser().parse(full).root).toBe('x');
  });

  it("does not throw when a generic encoding=\"UTF-16\" declaration matches a UTF-16LE BOM", () => {
    const decl = Buffer.alloc(`<?xml version="1.0" encoding="UTF-16"?><root>x</root>`.length * 2);
    decl.write(`<?xml version="1.0" encoding="UTF-16"?><root>x</root>`, 0, 'utf16le');
    const full = Buffer.concat([Buffer.from([0xff, 0xfe]), decl]);
    expect(new XMLParser().parse(full).root).toBe('x');
  });

  it("does not throw when a generic encoding=\"UTF-16\" declaration matches a UTF-16BE BOM", () => {
    const decl = utf16be(`<?xml version="1.0" encoding="UTF-16"?><root>x</root>`);
    const full = Buffer.concat([Buffer.from([0xfe, 0xff]), decl]);
    expect(new XMLParser().parse(full).root).toBe('x');
  });

  it("does not throw for a UTF-16 document with a BOM and no XML declaration at all (regression guard)", () => {
    const body = Buffer.alloc(`<root>hi</root>`.length * 2);
    body.write(`<root>hi</root>`, 0, 'utf16le');
    const full = Buffer.concat([Buffer.from([0xff, 0xfe]), body]);
    expect(new XMLParser().parse(full).root).toBe('hi');
  });

});

describe("GitHub #40 — ascii/latin1 decoding consistency", () => {

  it("decodes an ASCII byte >=0x80 identically for an attribute value and for text content, within one parse() call", () => {
    const doc = Buffer.concat([
      Buffer.from('<root a="'), Buffer.from([0xe9]), Buffer.from('">'),
      Buffer.from([0xe9]), Buffer.from('</root>'),
    ]);
    const result = new XMLParser({ decoding: { encoding: 'ascii' }, skip: { attributes: false } }).parse(doc);
    expect(result.root['@_a']).toBe(result.root['#text']);
    expect(result.root['@_a']).toBe('\u00e9');
  });

  it("decodes an ASCII byte >=0x80 identically via parse() and via feed()/end()", () => {
    const doc = Buffer.concat([Buffer.from('<root>'), Buffer.from([0xe9]), Buffer.from('</root>')]);
    const opts = { decoding: { encoding: 'ascii' } };
    const viaParse = new XMLParser(opts).parse(doc);
    const viaFeed = parseFeed(opts, doc);
    expect(viaParse.root).toBe(viaFeed.root);
    expect(viaParse.root).toBe('\u00e9');
  });

  it("decodes a Latin-1 byte in 0x80-0x9F as its own true Latin-1 code point via parse(), not windows-1252", () => {
    const doc = Buffer.concat([Buffer.from('<root>'), Buffer.from([0x80]), Buffer.from('</root>')]);
    const result = new XMLParser({ decoding: { encoding: 'latin1' } }).parse(doc);
    expect(result.root).toBe('\u0080'); // true Latin-1; windows-1252 would give '\u20ac' (€)
  });

  it("decodes the same Latin-1 byte identically via feed()/end() as via parse() (previously disagreed)", () => {
    const doc = Buffer.concat([Buffer.from('<root>'), Buffer.from([0x80]), Buffer.from('</root>')]);
    const opts = { decoding: { encoding: 'latin1' } };
    const viaParse = new XMLParser(opts).parse(doc);
    const viaFeed = parseFeed(opts, doc);
    expect(viaParse.root).toBe(viaFeed.root);
    expect(viaParse.root).toBe('\u0080');
  });

});

describe("Bonus fix — custom self-synchronizing single-byte encodings and bulk reads", () => {

  it("reads a multi-character attribute value (bulk read) from a custom self-synchronizing encoding without crashing", () => {
    const parser = new XMLParser({
      decoding: {
        encoding: 'mycustom',
        customDecoders: {
          mycustom: {
            selfSynchronizing: true,
            createDecoder: () => ({ write: (b) => b.toString('latin1'), end: () => '' }),
          },
        },
      },
      skip: { attributes: false },
    });
    const xml = `<root a="hello">world</root>`;
    const result = parser.parse(Buffer.from(xml, 'latin1'));
    expect(result.root['@_a']).toBe('hello');
    expect(result.root['#text']).toBe('world');
  });

});
