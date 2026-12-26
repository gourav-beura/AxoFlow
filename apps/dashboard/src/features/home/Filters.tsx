import type { Ref } from "react";
import { platformName, type HomeFilters, type HomeView } from "../../components/homeFilter.ts";
import { Icon } from "../../components/Icon.tsx";

export function SearchField({
  ref,
  value,
  onChange,
}: {
  readonly ref: Ref<HTMLInputElement>;
  readonly value: string;
  readonly onChange: (value: string) => void;
}) {
  return (
    <div className="hbar">
      <label className="search big">
        <Icon name="search" size={18} stroke={2} />
        <input
          ref={ref}
          type="search"
          placeholder="Search by title or company"
          aria-label="Search by title or company"
          value={value}
          onChange={(event) => { onChange(event.target.value); }}
        />
      </label>
    </div>
  );
}

const VIEWS: readonly (readonly [HomeView, string])[] = [["cards", "Cards"], ["list", "List"]];

export function Filters({
  filters,
  sources,
  onChange,
}: {
  readonly filters: HomeFilters;
  readonly sources: readonly string[];
  readonly onChange: (next: Partial<HomeFilters>) => void;
}) {
  return (
    <div className="row wrap">
      <select
        className="fsel"
        aria-label="Source"
        value={filters.source}
        onChange={(event) => { onChange({ source: event.target.value }); }}
      >
        <option value="">All sources</option>
        {sources.map((source) => (
          <option key={source} value={source}>{platformName(source)}</option>
        ))}
      </select>
      <input
        type="text"
        className="fsel hloc"
        aria-label="Location"
        placeholder="Any location"
        value={filters.location}
        onChange={(event) => { onChange({ location: event.target.value }); }}
      />
      <button
        type="button"
        className="fsel"
        aria-pressed={filters.remoteOnly}
        onClick={() => { onChange({ remoteOnly: !filters.remoteOnly }); }}
      >
        Remote only
      </button>
      <span className="sp row wrap">
        <select
          className="fsel"
          aria-label="Sort"
          value={filters.sort}
          onChange={(event) => { onChange({ sort: event.target.value === "new" ? "new" : "match" }); }}
        >
          <option value="match">Best match</option>
          <option value="new">Newest</option>
        </select>
        <span className="seg" role="group" aria-label="Layout">
          {VIEWS.map(([view, label]) => (
            <button
              key={view}
              type="button"
              aria-pressed={filters.view === view}
              onClick={() => { onChange({ view }); }}
            >
              {label}
            </button>
          ))}
        </span>
      </span>
    </div>
  );
}
