import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { CustomerStep } from "@/components/invoice-form/CustomerStep";

function initialsFor(name: string) {
  const html = renderToStaticMarkup(
    <CustomerStep
      step={1}
      customers={[{ id: "c", name }]}
      customerId="c"
      customer={null}
      changing={false}
      onChangingChange={() => {}}
      onSelect={() => {}}
      onOpen={() => {}}
      chips={[]}
    />,
  );
  return html.match(/<span aria-hidden="true" class="[^"]*size-9[^"]*">([^<]*)<\/span>/)?.[1];
}

describe("customer initials", () => {
  test("keep complete code points from both words", () => {
    expect(initialsFor("😀 Smith")).toBe("😀S");
    expect(initialsFor("Alice 😀")).toBe("A😀");
    expect(initialsFor("😀 🚀 third")).toBe("😀🚀");
  });

  test("keep the first two code points of a single word", () => {
    expect(initialsFor("A😀")).toBe("A😀");
    expect(initialsFor("😀ABC")).toBe("😀A");
    expect(initialsFor("😀😀ABC")).toBe("😀😀");
    expect(initialsFor("😀")).toBe("😀");
  });

  test("retain existing results for ordinary and empty names", () => {
    expect(initialsFor("  alice   smith  ")).toBe("AS");
    expect(initialsFor("alexander")).toBe("AL");
    expect(initialsFor("z")).toBe("Z");
    expect(initialsFor("-120")).toBe("-1");
    expect(initialsFor(" ")).toBe("?");
    expect(initialsFor("")).toBe("?");
  });

  test("handle a long name at the input limit", () => {
    expect(initialsFor(`😀${"a".repeat(253)}`)).toBe("😀A");
  });
});
