import XMLParser from "../src/XMLParser.js";
import { runAcrossAllInputSources } from "./helpers/testRunner.js";

// https://github.com/nodable/flexible-xml-parser/issues/28
// Attributes of a skipped <?xml ... ?> declaration or processing instruction
// must not leak onto the next element.
describe("Issue #28 — skipped declaration/PI attributes", function () {

  runAcrossAllInputSources(
    "should drop declaration attributes when skip.declaration is true",
    `<?xml version="1.0" encoding="UTF-8"?><root id="1"><child/></root>`,
    (result) => {
      expect(result).toEqual({ root: { "@_id": 1, child: "" } });
    },
    { skip: { attributes: false, declaration: true } }
  );

  runAcrossAllInputSources(
    "should drop declaration attributes when the root element has none",
    `<?xml version="1.0" encoding="UTF-8"?><root/>`,
    (result) => {
      expect(result).toEqual({ root: "" });
    },
    { skip: { attributes: false, declaration: true } }
  );

  runAcrossAllInputSources(
    "should drop attributes of a skipped processing instruction before the root",
    `<?xml-stylesheet href="style.css" type="text/xsl"?><root id="1"/>`,
    (result) => {
      expect(result).toEqual({ root: { "@_id": 1 } });
    },
    { skip: { attributes: false, pi: true } }
  );

  runAcrossAllInputSources(
    "should drop attributes of a skipped processing instruction inside an element",
    `<root id="1"><?proc a="x"?><child b="2"/></root>`,
    (result) => {
      expect(result).toEqual({ root: { "@_id": 1, child: { "@_b": 2 } } });
    },
    { skip: { attributes: false, pi: true } }
  );

  runAcrossAllInputSources(
    "should drop attributes of both a skipped declaration and a skipped PI",
    `<?xml version="1.0"?><?xml-stylesheet href="s"?><root id="1"/>`,
    (result) => {
      expect(result).toEqual({ root: { "@_id": 1 } });
    },
    { skip: { attributes: false, declaration: true, pi: true } }
  );

  runAcrossAllInputSources(
    "should still keep declaration and PI attributes when they are not skipped",
    `<?xml version="1.0" encoding="UTF-8"?><?xml-stylesheet href="s"?><root id="1"/>`,
    (result) => {
      expect(result).toEqual({
        "?xml": { "@_version": 1, "@_encoding": "UTF-8" },
        "?xml-stylesheet": { "@_href": "s" },
        root: { "@_id": 1 }
      });
    },
    { skip: { attributes: false } }
  );

  runAcrossAllInputSources(
    "should keep the declaration when only skip.pi is true",
    `<?xml version="1.0"?><?xml-stylesheet href="s"?><root id="1"/>`,
    (result) => {
      expect(result).toEqual({ "?xml": { "@_version": 1 }, root: { "@_id": 1 } });
    },
    { skip: { attributes: false, pi: true } }
  );
});
