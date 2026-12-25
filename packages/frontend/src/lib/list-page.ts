/** Rows on a page of the lists. */
const PAGE_SIZE = 20;

/**
 * The page to show for an answer of the server: the one that was asked for, or
 * the last one there is when that has no rows any more, because somebody just
 * deleted them. An empty page would look as if everything was gone.
 */
export const pageWithRows = (
  page: number,
  { items, total }: { items: unknown[]; total: number },
) => (items.length > 0 ? page : Math.min(page, Math.max(1, Math.ceil(total / PAGE_SIZE))));
