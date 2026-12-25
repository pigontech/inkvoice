import { expect, test } from "bun:test";
import { pageWithRows } from "@/lib/list-page";

test("a page whose last rows were deleted gives way to the last one there is", () => {
  const empty = (page: number, total: number) => pageWithRows(page, { items: [], total });
  expect(empty(5, 80)).toBe(4);
  // Rows ticked on several pages went at once.
  expect(empty(5, 21)).toBe(2);
  expect(empty(2, 20)).toBe(1);
  expect(empty(2, 0)).toBe(1);
  // An empty list stays, and so does a page that got rows since the answer.
  expect(empty(1, 0)).toBe(1);
  expect(empty(2, 25)).toBe(2);
  expect(pageWithRows(3, { items: [{}], total: 41 })).toBe(3);
});
