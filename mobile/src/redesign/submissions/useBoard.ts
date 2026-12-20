/** A single page of active valuations in the current dealership. */
import { useMemo } from "react";
import type { TableSort } from "../Table";
import { useListPages } from "./useListPages";
import { card, type Filter } from "./board";

export function useBoard(filter: Filter = "all", sort?: TableSort) {
  const pages = useListPages({ outcome: filter, sort });
  const cards = useMemo(() => pages.data?.rows.map(card) ?? [], [pages.data]);
  return { ...pages, hasData: !!pages.data, cards, facets: pages.data?.facets };
}

export type Board = ReturnType<typeof useBoard>;
