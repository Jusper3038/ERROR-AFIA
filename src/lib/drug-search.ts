// RxNav/RxNorm Drug Search API
// Free API for searching normalized drug names. No API key required.

export interface DrugSuggestion {
  name: string;
  manufacturer?: string;
  strength?: string;
  form?: string;
  rxcui?: string;
  score?: number;
}

const cache = new Map<string, DrugSuggestion[]>();
const CACHE_DURATION = 5 * 60 * 1000; // 5 minutes
const cacheTimestamps = new Map<string, number>();

type RxNavCandidate = {
  rxcui?: string;
  name?: string;
  score?: string;
  rank?: string;
};

export const searchDrugs = async (query: string): Promise<DrugSuggestion[]> => {
  if (!query || query.trim().length < 2) {
    return [];
  }

  const normalized = query.toLowerCase().trim();
  const cached = cache.get(normalized);
  const now = Date.now();

  // Return cached results if still valid
  if (cached && cacheTimestamps.get(normalized)! + CACHE_DURATION > now) {
    return cached;
  }

  try {
    // RxNav approximateTerm is intentionally loose, which makes it good for autocomplete.
    const controller = new AbortController();
    const timeoutId = setTimeout(() => controller.abort(), 5000);
    
    const response = await fetch(
      `https://rxnav.nlm.nih.gov/REST/approximateTerm.json?term=${encodeURIComponent(
        normalized
      )}&maxEntries=10`,
      { signal: controller.signal }
    );
    
    clearTimeout(timeoutId);

    if (!response.ok) {
      throw new Error(`API error: ${response.status}`);
    }

    const data = await response.json();
    const results: RxNavCandidate[] = data.approximateGroup?.candidate ?? [];

    const suggestions: DrugSuggestion[] = results
      .map((result) => {
        const name = result.name?.trim();
        if (!name) return null;

        return {
          name,
          rxcui: result.rxcui,
          score: result.score ? Number(result.score) : undefined,
          form: result.rxcui ? `RxCUI ${result.rxcui}` : undefined,
        };
      })
      .filter(
        (item: DrugSuggestion | null) => item !== null
      )
      // Remove duplicates
      .filter(
        (item, index, self) =>
          self.findIndex((s) => s.name.toLowerCase() === item.name.toLowerCase()) === index
      );

    cache.set(normalized, suggestions);
    cacheTimestamps.set(normalized, now);
    return suggestions;
  } catch (error) {
    console.error("RxNav drug search error:", error);
    return [];
  }
};

// Fallback: Use a local compact drug list if API fails
const commonDrugs = [
  "Paracetamol",
  "Ibuprofen",
  "Aspirin",
  "Amoxicillin",
  "Ciprofloxacin",
  "Azithromycin",
  "Metformin",
  "Lisinopril",
  "Atenolol",
  "Omeprazole",
  "Cetirizine",
  "Loratadine",
  "Cough Syrup",
  "Vitamin C",
  "Vitamin D",
  "Multivitamin",
  "Antacid",
  "Antihistamine",
  "Antibacterial Cream",
  "Antiseptic Solution",
];

export const getLocalDrugSuggestions = (query: string): DrugSuggestion[] => {
  if (!query || query.trim().length < 1) return [];
  const normalized = query.toLowerCase();
  return commonDrugs
    .filter((drug) => drug.toLowerCase().includes(normalized))
    .map((name) => ({ name }));
};
