import React, { useState, useRef, useEffect } from 'react';
import { ArrowLeft, Search, ChevronRight, X } from 'lucide-react';
import { formatMediaUrl } from '@/lib/utils';

export interface SuggestionItem {
  id: string;
  title: string;
  categorySubtitle?: string;
  categorySlug?: string;
  adId?: string;
  imageUrl?: string | null;
  price?: number;
  type: 'CATEGORY' | 'PRODUCT';
}

interface NavbarSearchBarProps {
  keyword: string;
  onKeywordChange: (val: string) => void;
  onSubmit: (keyword: string) => void;
  onSelectSuggestion: (item: SuggestionItem) => void;
  suggestions: SuggestionItem[];
  isSuggestionsOpen: boolean;
  setIsSuggestionsOpen: (open: boolean) => void;
}

export const NavbarSearchBar: React.FC<NavbarSearchBarProps> = ({
  keyword,
  onKeywordChange,
  onSubmit,
  onSelectSuggestion,
  suggestions,
  isSuggestionsOpen,
  setIsSuggestionsOpen,
}) => {
  const [isSearchFocused, setIsSearchFocused] = useState(false);
  const [isMobileSearchOpen, setIsMobileSearchOpen] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const inputRef = useRef<HTMLInputElement>(null);

  const closeMobileSearch = () => {
    setIsMobileSearchOpen(false);
    setIsSuggestionsOpen(false);
  };

  useEffect(() => {
    const handleClickOutside = (e: MouseEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        setIsSuggestionsOpen(false);
      }
    };
    document.addEventListener('mousedown', handleClickOutside);
    return () => document.removeEventListener('mousedown', handleClickOutside);
  }, [setIsSuggestionsOpen]);

  useEffect(() => {
    if (!isMobileSearchOpen) return;

    const prevOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';

    const handleResize = () => {
      if (window.innerWidth >= 768) {
        setIsMobileSearchOpen(false);
      }
    };

    const handleKeyDown = (e: KeyboardEvent) => {
      if (e.key === 'Escape') {
        setIsMobileSearchOpen(false);
        setIsSuggestionsOpen(false);
        inputRef.current?.blur();
      }
    };

    window.addEventListener('resize', handleResize);
    window.addEventListener('keydown', handleKeyDown);
    return () => {
      document.body.style.overflow = prevOverflow;
      window.removeEventListener('resize', handleResize);
      window.removeEventListener('keydown', handleKeyDown);
    };
  }, [isMobileSearchOpen, setIsSuggestionsOpen]);

  const highlightMatch = (text: string, query: string) => {
    if (!query || !query.trim()) return text;
    const parts = text.split(new RegExp(`(${query.trim()})`, 'gi'));
    return (
      <span>
        {parts.map((part, i) =>
          part.toLowerCase() === query.toLowerCase().trim() ? (
            <span key={i} className="font-bold text-[#002f34]">
              {part}
            </span>
          ) : (
            <span key={i} className="font-normal text-[#102A33]">
              {part}
            </span>
          )
        )}
      </span>
    );
  };

  const showSuggestions = suggestions.length > 0 && (isSuggestionsOpen || isMobileSearchOpen);

  return (
    <>
      {/* Background Dim & Blur Overlay when suggestions dropdown is active */}
      {!isMobileSearchOpen && isSuggestionsOpen && suggestions.length > 0 && (
        <div
          className="fixed inset-0 bg-black/40 backdrop-blur-sm z-40 transition-opacity duration-200"
          onClick={() => setIsSuggestionsOpen(false)}
        />
      )}

      <div
        ref={containerRef}
        className={
          isMobileSearchOpen
            ? 'fixed inset-0 z-[70] bg-white flex flex-col md:relative md:inset-auto md:block md:flex-1 md:max-w-2xl md:z-50'
            : `relative flex-1 max-w-2xl min-w-0 ${
                isSuggestionsOpen && suggestions.length > 0 ? 'z-50' : 'z-20'
              }`
        }
      >
        <form
          onSubmit={(e) => {
            e.preventDefault();
            closeMobileSearch();
            inputRef.current?.blur();
            onSubmit(keyword);
          }}
          className={
            isMobileSearchOpen
              ? 'relative px-3 py-2.5 border-b border-gray-200 bg-white flex items-center gap-2 shrink-0 md:p-0 md:border-b-0 md:block'
              : 'relative'
          }
        >
          {isMobileSearchOpen && (
            <button
              type="button"
              onClick={() => {
                closeMobileSearch();
                inputRef.current?.blur();
              }}
              aria-label="Close search"
              className="md:hidden p-2 -ml-1 rounded-lg text-[#002f34] hover:bg-gray-100 active:scale-95 transition cursor-pointer shrink-0"
            >
              <ArrowLeft size={20} />
            </button>
          )}
          <div
            className={`flex-1 min-w-0 flex items-center rounded-lg border bg-white overflow-hidden transition-all ${
              isSearchFocused
                ? 'border-[#002f34] ring-2 ring-[#002f34]/15 shadow-sm'
                : 'border-[#003F46] hover:border-[#002f34]'
            }`}
          >
            <div className="pl-2.5 sm:pl-3.5 pr-1 text-[#667784] shrink-0">
              <Search size={18} />
            </div>
            <input
              ref={inputRef}
              type="text"
              value={keyword}
              onChange={(e) => onKeywordChange(e.target.value)}
              onFocus={() => {
                setIsSearchFocused(true);
                if (window.innerWidth < 768) {
                  setIsMobileSearchOpen(true);
                }
                if (suggestions.length > 0) setIsSuggestionsOpen(true);
              }}
              onBlur={() => setIsSearchFocused(false)}
              placeholder="Find Cars, Mobile Phones, Flats, Jobs and more..."
              className="w-full min-w-0 bg-transparent px-2.5 sm:px-3 py-2 text-sm text-[#102A33] placeholder:text-[#667784] focus:outline-none"
            />

            {keyword && (
              <button
                type="button"
                onClick={() => {
                  onKeywordChange('');
                  inputRef.current?.focus();
                }}
                aria-label="Clear search"
                className="p-1.5 text-gray-400 hover:text-gray-600 transition cursor-pointer mr-1 shrink-0"
              >
                <X size={15} />
              </button>
            )}

            <button
              type="submit"
              className="flex items-center justify-center bg-[#002f34] hover:bg-[#00343A] px-3.5 sm:px-5 py-2.5 text-white transition active:scale-95 cursor-pointer shrink-0"
              title="Search BLX Orbit"
            >
              <Search size={18} />
            </button>
          </div>
        </form>

        {/* Live Suggestions Dropdown / Full Mobile Panel */}
        {showSuggestions && (
          <div
            className={
              isMobileSearchOpen
                ? 'flex-1 flex flex-col overflow-hidden bg-white md:flex-none md:absolute md:left-0 md:right-0 md:mt-2 md:rounded-xl md:border md:border-gray-200 md:shadow-2xl md:z-50'
                : 'absolute left-0 right-0 min-w-[280px] sm:min-w-[360px] mt-2 rounded-xl border border-gray-200 bg-white shadow-2xl z-50 overflow-hidden animate-in fade-in-50 zoom-in-95 duration-150'
            }
          >
            <div className="px-4 py-2.5 border-b border-gray-100 flex items-center justify-between gap-2 text-[11px] text-gray-400 font-bold uppercase tracking-wider bg-gray-50/80 whitespace-nowrap shrink-0">
              <span className="flex items-center gap-1.5">
                <Search size={12} className="text-[#002f34] shrink-0" />
                <span>Matching Suggestions</span>
              </span>
              <span className="shrink-0">{suggestions.length} results</span>
            </div>

            <div
              className={
                isMobileSearchOpen
                  ? 'flex-1 overflow-y-auto divide-y divide-gray-100 md:flex-none md:max-h-80'
                  : 'max-h-80 overflow-y-auto divide-y divide-gray-100'
              }
            >
              {suggestions.map((item) => {
                const imgUrl = item.imageUrl ? formatMediaUrl(item.imageUrl) : null;

                return (
                  <button
                    key={item.id}
                    type="button"
                    onClick={() => {
                      closeMobileSearch();
                      inputRef.current?.blur();
                      onSelectSuggestion(item);
                    }}
                    className="w-full px-4 py-2.5 text-left flex items-center justify-between gap-3 hover:bg-slate-50 transition cursor-pointer group"
                  >
                    <div className="flex items-center gap-3 min-w-0 flex-1">
                      {/* Fixed thumbnail: image for products, search icon for categories */}
                      {item.type === 'PRODUCT' && imgUrl ? (
                        <div className="w-12 h-12 min-w-[48px] max-w-[48px] h-[48px] max-h-[48px] rounded-lg overflow-hidden border border-gray-200 shrink-0 bg-gray-100 flex items-center justify-center shadow-xs">
                          <img
                            src={imgUrl}
                            alt=""
                            className="w-full h-full object-cover group-hover:scale-105 transition-transform duration-200"
                            loading="lazy"
                            onError={(e) => {
                              (e.currentTarget.parentElement as HTMLElement).style.display = 'none';
                            }}
                          />
                        </div>
                      ) : item.type === 'CATEGORY' ? (
                        <div className="w-9 h-9 min-w-[36px] rounded-lg border border-teal-100 bg-teal-50 shrink-0 flex items-center justify-center text-[#002f34]">
                          <Search size={15} />
                        </div>
                      ) : null}

                      <div className="truncate flex-1 min-w-0">
                        <p className="text-xs sm:text-sm font-semibold text-[#002f34] group-hover:text-teal-700 truncate">
                          {highlightMatch(item.title, keyword)}
                        </p>
                        {item.categorySubtitle && (
                          <p className="text-[10px] sm:text-[11px] text-gray-500 font-medium uppercase tracking-wide truncate mt-0.5">
                            in {item.categorySubtitle}
                          </p>
                        )}
                      </div>
                    </div>

                    <div className="flex items-center gap-2.5 shrink-0">
                      {item.price !== undefined && item.price > 0 && (
                        <span className="text-xs sm:text-sm font-bold text-[#002f34] bg-emerald-50 text-emerald-800 border border-emerald-200/60 px-2 py-0.5 rounded-md whitespace-nowrap">
                          ₹{item.price.toLocaleString('en-IN')}
                        </span>
                      )}
                      <ChevronRight size={15} className="text-gray-300 group-hover:text-[#002f34] shrink-0" />
                    </div>
                  </button>
                );
              })}
            </div>
          </div>
        )}

        {isMobileSearchOpen && suggestions.length === 0 && (
          <div className="md:hidden flex-1 flex flex-col items-center justify-center px-6 text-center bg-white">
            <div className="w-12 h-12 rounded-full bg-slate-100 flex items-center justify-center text-[#002f34] mb-3">
              <Search size={20} />
            </div>
            <p className="text-sm font-semibold text-[#002f34]">
              {keyword.trim()
                ? `No quick suggestions for "${keyword.trim()}"`
                : 'Search Cars, Mobiles, Properties & more'}
            </p>
            <p className="text-xs text-gray-500 mt-1 max-w-xs">
              {keyword.trim()
                ? 'Tap the search button to view all matching listings.'
                : 'Start typing to see live category and product suggestions.'}
            </p>
          </div>
        )}
      </div>
    </>
  );
};

