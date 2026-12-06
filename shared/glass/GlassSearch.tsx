import type { Ref } from "react";
import { Search, X } from "lucide-react";
import classes from "./GlassMatchupCard.module.css";

// Full-width glass search field - the segmented control's recessed track
// holding a search icon, the input, and a clear button once there's text.
export function GlassSearch({
  value,
  onChange,
  placeholder,
  label,
  inputRef,
}: {
  inputRef?: Ref<HTMLInputElement> | undefined;
  value: string;
  onChange: (value: string) => void;
  placeholder: string;
  label: string;
}) {
  return (
    <label className={classes.search}>
      <Search size={17} strokeWidth={2.25} aria-hidden />
      <input
        ref={inputRef}
        type="search"
        className={classes.searchInput}
        value={value}
        placeholder={placeholder}
        aria-label={label}
        autoComplete="off"
        onChange={(event) => onChange(event.currentTarget.value)}
      />
      {value && (
        <button
          type="button"
          className={classes.searchClear}
          aria-label="Clear search"
          onClick={() => onChange("")}
        >
          <X size={16} strokeWidth={2.25} />
        </button>
      )}
    </label>
  );
}
