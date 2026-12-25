/** Decides from a location string, such as "Bengaluru-VTP, India", whether a job suits a country. */

interface Hints {
  /** Other names of the country, and places that are clearly in it. */
  places: RegExp;
  /** Rules out a place name that two countries share. */
  except?: RegExp;
}

// Every country works by name and code. Add an entry here to recognise its cities as well.
const HINTS: Record<string, Hints> = {
  IN: {
    places: words(
      "bharat|apac|asia[- ]pacific|(?<!south[- ]?east )asia|pan[- ]india",
      "bengaluru|bangalore|mumbai|bombay|navi mumbai|thane|pune|delhi|new delhi|ncr|noida|gurugram|gurgaon|faridabad|ghaziabad",
      "hyderabad|secunderabad|chennai|madras|kolkata|calcutta|ahmedabad|gandhinagar|gift city|surat|vadodara|baroda|rajkot",
      "jaipur|jodhpur|udaipur|kota|lucknow|kanpur|agra|varanasi|prayagraj|meerut|aligarh|chandigarh|mohali|panchkula|ludhiana|amritsar",
      "indore|bhopal|gwalior|nagpur|nashik|aurangabad|kolhapur|goa|panaji|kochi|cochin|ernakulam|thiruvananthapuram|trivandrum|kozhikode|calicut",
      "coimbatore|madurai|tiruchirappalli|trichy|vellore|hosur|mysuru|mysore|mangaluru|mangalore|hubballi|hubli|belagavi",
      "visakhapatnam|vizag|vijayawada|guntur|tirupati|warangal|bhubaneswar|cuttack|patna|ranchi|jamshedpur|raipur|guwahati|dehradun|siliguri",
      "andhra pradesh|arunachal pradesh|assam|bihar|chhattisgarh|gujarat|haryana|himachal pradesh|jharkhand|karnataka|kerala|madhya pradesh",
      "maharashtra|manipur|meghalaya|mizoram|nagaland|odisha|punjab|rajasthan|sikkim|tamil nadu|telangana|tripura|uttar pradesh|uttarakhand|west bengal",
    ),
    except: words("pakistan"),
  },
  US: { places: words("usa|u\\.s\\.a?\\.?|united states of america") },
  GB: { places: words("uk|u\\.k\\.|great britain|england|scotland|wales|northern ireland") },
  AE: { places: words("uae|u\\.a\\.e\\.|dubai|abu dhabi|sharjah") },
  CZ: { places: words("czech republic") },
  HK: { places: words("hong kong") },
  TR: { places: words("turkey") },
};

/** Codes that are also US states: "San Francisco, CA" is not in Canada, and "Gary, IN" is not in India. */
const ALSO_US_STATES = new Set("AL AR AZ CA CO DE GA ID IL IN KY LA MA MD ME MN MO MS MT NC NE PA SC SD TN VA".split(" "));

/** Says how or how widely a job is done, not where. */
const NOT_A_PLACE = words(
  "remote|fully|first|friendly|100%|wfh|work from home|home[- ]based|hybrid|on-?site|in[- ]office|office|flexible|multiple locations|various",
  "worldwide|world|global|globally|international|anywhere|distributed|any|all|location|locations|the|and|only|job|jobs|position|role",
);
const WORLDWIDE = words("worldwide|anywhere in the world|global|globally");

export function isLocationInCountry(location: string, country: string): boolean {
  if (WORLDWIDE.test(location)) return true;
  // Nothing left means no place was named, so nothing rules this country out.
  // "Remote - Germany" does name one, so it falls through to the checks below.
  const place = location.replace(new RegExp(NOT_A_PLACE, "giu"), "").replace(/[^\p{L}\p{N}]/gu, "");
  return !place || namesCountry(location, country);
}

/** Whether the text itself points to the country. "Remote" alone does not. */
export function namesCountry(location: string, country: string): boolean {
  const code = country.trim().toUpperCase();
  if (words(escape(countryName(code))).test(location) || hasCode(location, code)) return true;
  const hints = HINTS[code];
  return Boolean(hints?.places.test(location) && !hints.except?.test(location));
}

/** "IN" becomes "India". Anything that is not a known code comes back unchanged. */
export function countryName(code: string): string {
  try {
    return new Intl.DisplayNames(["en"], { type: "region" }).of(code.trim().toUpperCase()) ?? code;
  } catch {
    return code;
  }
}

/** Codes count only in capitals, so the word "in" is never India. */
function hasCode(location: string, code: string): boolean {
  if (!/^[A-Z]{2}$/.test(code)) return false;
  // A code shared with a US state is trusted only at the start: "IN-Bangalore", not "Gary, IN".
  const pattern = ALSO_US_STATES.has(code) ? `(?:^|[;|/(])\\s*${code}(?![\\p{L}\\p{N}])` : `(?<![\\p{L}\\p{N}])${code}(?![\\p{L}\\p{N}])`;
  return new RegExp(pattern, "u").test(location);
}

function words(...groups: string[]): RegExp {
  return new RegExp(`(?<![\\p{L}\\p{N}])(?:${groups.join("|")})(?![\\p{L}\\p{N}])`, "iu");
}

function escape(text: string): string {
  return text.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}
