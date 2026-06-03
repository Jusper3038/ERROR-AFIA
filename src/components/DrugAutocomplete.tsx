import { useEffect, useRef, useState } from "react";
import { Input } from "@/components/ui/input";
import { searchDrugs, getLocalDrugSuggestions, type DrugSuggestion } from "@/lib/drug-search";
import { Loader2 } from "lucide-react";

interface DrugAutocompleteProps {
  value: string;
  onChange: (value: string) => void;
  placeholder?: string;
  maxLength?: number;
  onSuggestionSelect?: (suggestion: DrugSuggestion) => void;
  className?: string;
  id?: string;
  required?: boolean;
}

export const DrugAutocomplete = ({
  value,
  onChange,
  placeholder = "Drug name",
  maxLength = 120,
  onSuggestionSelect,
  className,
  id,
  required,
}: DrugAutocompleteProps) => {
  const [suggestions, setSuggestions] = useState<DrugSuggestion[]>([]);
  const [isOpen, setIsOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [highlighted, setHighlighted] = useState(-1);
  const inputRef = useRef<HTMLInputElement>(null);
  const suggestionsRef = useRef<HTMLDivElement>(null);
  const debounceRef = useRef<NodeJS.Timeout>();

  useEffect(() => {
    if (debounceRef.current) clearTimeout(debounceRef.current);

    if (!value || value.length < 2) {
      setSuggestions([]);
      setIsOpen(false);
      setHighlighted(-1);
      return;
    }

    setLoading(true);
    debounceRef.current = setTimeout(async () => {
      // Try API first, fallback to local suggestions
      let results = await searchDrugs(value);
      if (results.length === 0) {
        results = getLocalDrugSuggestions(value);
      }
      setSuggestions(results);
      setIsOpen(results.length > 0);
      setHighlighted(-1);
      setLoading(false);
    }, 300);

    return () => {
      if (debounceRef.current) clearTimeout(debounceRef.current);
    };
  }, [value]);

  const handleSelect = (suggestion: DrugSuggestion) => {
    onChange(suggestion.name);
    setSuggestions([]);
    setIsOpen(false);
    setHighlighted(-1);
    onSuggestionSelect?.(suggestion);
  };

  const handleKeyDown = (e: React.KeyboardEvent) => {
    if (!isOpen) return;

    switch (e.key) {
      case "ArrowDown":
        e.preventDefault();
        setHighlighted((prev) => (prev < suggestions.length - 1 ? prev + 1 : 0));
        break;
      case "ArrowUp":
        e.preventDefault();
        setHighlighted((prev) => (prev > 0 ? prev - 1 : suggestions.length - 1));
        break;
      case "Enter":
        e.preventDefault();
        if (highlighted >= 0 && suggestions[highlighted]) {
          handleSelect(suggestions[highlighted]);
        }
        break;
      case "Escape":
        e.preventDefault();
        setIsOpen(false);
        setHighlighted(-1);
        break;
    }
  };

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (
        inputRef.current &&
        suggestionsRef.current &&
        !inputRef.current.contains(e.target as Node) &&
        !suggestionsRef.current.contains(e.target as Node)
      ) {
        setIsOpen(false);
      }
    };

    document.addEventListener("mousedown", handleClickOutside);
    return () => document.removeEventListener("mousedown", handleClickOutside);
  }, []);

  return (
    <div className="relative">
      <Input
        id={id}
        ref={inputRef}
        type="text"
        value={value}
        onChange={(e) => onChange(e.target.value)}
        onKeyDown={handleKeyDown}
        onFocus={() => value && suggestions.length > 0 && setIsOpen(true)}
        placeholder={placeholder}
        maxLength={maxLength}
        className={className}
        autoComplete="off"
        required={required}
      />
      {loading && (
        <Loader2 className="absolute right-3 top-1/2 h-4 w-4 -translate-y-1/2 animate-spin text-muted-foreground" />
      )}
      {isOpen && suggestions.length > 0 && (
        <div
          ref={suggestionsRef}
          className="absolute top-full z-50 mt-1 w-full rounded-md border bg-white shadow-lg"
        >
          <div className="max-h-64 overflow-y-auto py-1">
            {suggestions.map((suggestion, index) => (
              <button
                key={`${suggestion.name}-${index}`}
                type="button"
                className={`w-full px-3 py-2 text-left text-sm ${
                  index === highlighted
                    ? "bg-primary text-primary-foreground"
                    : "hover:bg-muted"
                }`}
                onClick={() => handleSelect(suggestion)}
              >
                <div className="font-medium">{suggestion.name}</div>
                {(suggestion.manufacturer || suggestion.form) && (
                  <div className="text-xs text-muted-foreground">
                    {suggestion.manufacturer}
                    {suggestion.manufacturer && suggestion.form && " - "}
                    {suggestion.form}
                  </div>
                )}
              </button>
            ))}
          </div>
        </div>
      )}
    </div>
  );
};
