import { Readable } from 'node:stream';
import XMLParser from '../src/XMLParser.js';
import { ParseError, ErrorCode } from '../src/ParseError.js';

const oneByte = b => Array.from(b, n => Buffer.from([n]));
const modes = {
  parse: (p, b) => p.parse(b),
  parseBytesArr: (p, b) => p.parseBytesArr(new Uint8Array(b)),
  feed(p, b) {
    for (const part of oneByte(b)) p.feed(part);
    return p.end();
  },
  parseStream: (p, b) => p.parseStream(Readable.from(oneByte(b))),
};

for (const [name, parse] of Object.entries(modes)) {
  describe('Encoding parity — ' + name, () => {
    const run = async (b, options = {}) => parse(new XMLParser({
      skip: { attributes: false }, decoding: { fatal: true, ...options },
    }), b);
    const reject = async (promise, code = ErrorCode.INVALID_ENCODED_SEQUENCE) => {
      try { await promise; } catch (error) {
        expect(error instanceof ParseError).toBeTrue();
        expect(error.code).toBe(code);
        return;
      }
      fail('Expected ' + code);
    };
    for (const seq of [[0xc0, 0xaf], [0xe0, 0x80, 0x80], [0xed, 0xa0, 0x80],
      [0xf4, 0x90, 0x80, 0x80], [0xf5, 0x80, 0x80, 0x80], [0x80]]) {
      it('rejects invalid UTF-8 ' + seq.join(','), async () => {
        await reject(run(Buffer.concat([Buffer.from('<r>'), Buffer.from(seq), Buffer.from('</r>')])));
      });
    }
    it('flushes incomplete UTF-8', async () => {
      await reject(run(Buffer.from([60, 114, 47, 62, 226, 130])));
    });
    it('accepts encoded replacement and supplementary characters', async () => {
      expect((await run(Buffer.from('<r>�अ😀</r>'))).r).toBe('�अ😀');
    });
    for (const xml of ['<r a="é"/>', '<r>é</r>', '<r><!--é--></r>', '<r><![CDATA[é]]></r>']) {
      it('checks every ASCII byte in ' + xml, async () => {
        await reject(run(Buffer.from('<?xml version="1.0" encoding="US-ASCII"?>' + xml, 'latin1')));
      });
    }
    it('preserves all Latin-1 C1 bytes in text and attributes', async () => {
      const value = String.fromCharCode(...Array.from({ length: 32 }, (_, i) => i + 128));
      const b = Buffer.from('<?xml version="1.0" encoding="ISO-8859-1"?><r a="' + value + '">' + value + '</r>', 'latin1');
      const result = await run(b);
      expect(result.r['@_a']).toBe(value);
      expect(result.r['#text']).toBe(value);
    });
    for (const be of [true, false]) {
      const utf16 = s => {
        const bytes = Buffer.from('\ufeff' + s, 'utf16le');
        return be ? bytes.swap16() : bytes;
      };
      const label = be ? 'BE' : 'LE';
      const prefix = '<?xml version="1.0"' + ' '.repeat(240);
      it('checks long UTF-16' + label + ' declarations', async () => {
        await reject(run(utf16(prefix + 'encoding="UTF-8"?><r/>')), ErrorCode.ENCODING_MISMATCH);
        expect((await run(utf16(prefix + 'encoding="UTF-16"?><r>ह😀</r>'))).r).toBe('ह😀');
      });
      it('rejects truncated UTF-16' + label, async () => {
        await reject(run(Buffer.concat([utf16('<r/>'), Buffer.from([0])])));
        await reject(run(utf16('<r>\ud800</r>')));
      });
    }
    it('recognizes custom BOM bytes after the original buffer changes', async () => {
      const bomBytes = Buffer.from([14, 254, 255]);
      const bytes = Buffer.concat([bomBytes, Buffer.from('<r>x</r>')]);
      const p = new XMLParser({ decoding: { customDecoders: { x: {
        bomBytes, createDecoder: () => ({ write: b => b.toString('latin1'), end: () => '' }),
      } } } });
      bomBytes.fill(0);
      expect((await parse(p, bytes)).r).toBe('x');
    });
  });
}
it('validates UTF-8 across the internal block boundary', () => {
  const value = 'x'.repeat(65532) + '😀';
  const parser = new XMLParser({ decoding: { fatal: true } });
  expect(parser.parse(Buffer.from('<r>' + value + '</r>')).r).toBe(value);
});
