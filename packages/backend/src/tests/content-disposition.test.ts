// The name a file is saved under, in the header of every download.

import { expect, test } from "bun:test";
import { contentDisposition } from "../utils/content-disposition";

test("the plain name is safe, and the other one is the name itself", () => {
  for (const [name, plain, encoded] of [
    ["INV-1.pdf", "INV-1.pdf", "INV-1.pdf"],
    ["Photo de l'été.jpg", "Photo de l'_t_.jpg", "Photo%20de%20l%27%C3%A9t%C3%A9.jpg"],
    ["(1) *neu*.png", "(1) *neu*.png", "%281%29%20%2Aneu%2A.png"],
    ['a"b\\c;d.pdf', "a_b_c;d.pdf", "a%22b%5Cc%3Bd.pdf"],
    ["x\r\ny.xml", "x__y.xml", "x%0D%0Ay.xml"],
  ]) {
    const header = `filename="${plain}"; filename*=UTF-8''${encoded}`;
    expect(contentDisposition("attachment", name)).toBe(`attachment; ${header}`);
    expect(contentDisposition("inline", name)).toBe(`inline; ${header}`);
    expect(decodeURIComponent(encoded)).toBe(name);
  }
});
