import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { useLocation, useSearchParams } from "react-router-dom";
import { changeListAddress, type ListAddress, readListAddress } from "@/lib/list-address";

const currentQuery = () => window.location.search.slice(1);

/**
 * The page, the search and the filters of a list, kept in its address, so going
 * back or reloading shows the list as it was. A change replaces the address and
 * adds no step to the browser's history.
 */
export function useListAddress() {
  const [, setParams] = useSearchParams();
  // The router renders a new address as a transition, too late for a search
  // field: letters typed quickly would get lost. So a change shows at once from
  // here, and any other navigation is taken over from the address itself.
  const [query, setQuery] = useState(currentQuery);
  const location = useLocation();
  const [seen, setSeen] = useState(location);
  if (location !== seen) {
    setSeen(location);
    setQuery(currentQuery());
  }

  const {
    page,
    search,
    tags: tagList,
    kind,
    from,
    to,
    customer,
    disputed,
    sort,
  } = useMemo(() => readListAddress(query), [query]);
  // The same objects until they change, for the effects that depend on them.
  const tagText = tagList.join(",");
  const tags = useMemo(() => tagText.split(",").filter(Boolean), [tagText]);
  const dateRange = useMemo(() => ({ from, to }), [from, to]);

  // The router's function is a new one after every navigation. Behind a ref,
  // `change` stays the same, and a list that depends on it loads only once.
  const replaceParams = useRef(setParams);
  useEffect(() => {
    replaceParams.current = setParams;
  }, [setParams]);
  const change = useCallback((next: Partial<ListAddress>) => {
    const changed = changeListAddress(currentQuery(), next);
    setQuery(changed);
    replaceParams.current(changed, { replace: true });
  }, []);

  return { query, page, search, tags, kind, dateRange, customer, disputed, sort, change };
}
