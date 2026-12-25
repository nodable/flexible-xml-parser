import { XMLParser, ErrorCode } from '@nodable/flexible-xml-parser';
new XMLParser({ decoding: { fatal: true, encoding: 'us-ascii' } });
const code: 'INVALID_ENCODED_SEQUENCE' = ErrorCode.INVALID_ENCODED_SEQUENCE;
// @ts-expect-error fatal requires a boolean
new XMLParser({ decoding: { fatal: 'true' } });
