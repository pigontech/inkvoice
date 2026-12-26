import { expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";
import { useLineItems } from "@/components/invoice-form/hooks";
import { LineItemsEditor } from "@/components/invoice-form/LineItemsEditor";

function unitSelect(kind: "invoice" | "quote", unit: string) {
  function Editor() {
    const lines = useLineItems([], () => {});
    const item = lines.items[0];
    // A search result need not be in the first page of products.
    if (!item.product_id) {
      lines.pickProduct(0, { id: "p", name: "Apples", unit_price: 12, unit });
    } else if (item.unit !== "piece") {
      lines.updateItem(0, "unit", "piece");
    }
    return (
      <LineItemsEditor
        kind={kind}
        lines={lines}
        products={[]}
        taxDefs={[]}
        currency="USD"
        errors={{}}
        customFields={[]}
        previous={null}
        onApplyPrevious={() => {}}
      />
    );
  }
  return renderToStaticMarkup(<Editor />).match(/<select[^>]*aria-label="Unit".*?<\/select>/)?.[0];
}

for (const kind of ["invoice", "quote"] as const) {
  test(`${kind}: the product unit remains available after switching to pieces`, () => {
    const select = unitSelect(kind, "crate");
    expect(select).toContain('value="piece" selected');
    expect(select).toContain('value="crate">crate</option>');
  });
}

test("a custom km still takes the place of the translated km option", () => {
  const select = unitSelect("invoice", "km");
  expect(select).toContain('value="km">km</option>');
  expect(select).not.toContain('value="distance_km"');
});
