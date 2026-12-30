"""Decides from a location string, such as "Bengaluru-VTP, India", whether a job suits a country."""

import re


def words(*groups: str) -> re.Pattern:
    """A pattern that finds any of these as whole words, so that "goa" is not found inside "goal"."""
    return re.compile(rf"(?<![^\W_])(?:{'|'.join(groups)})(?![^\W_])", re.I)


# Every country works by name and code. Add an entry here to recognise its cities or other names as well.
HINTS = {
    "IN": words(
        r"bharat|apac|asia[- ]pacific|(?<!south[- ]east )(?<!southeast )asia|pan[- ]india",
        "bengaluru|bangalore|mumbai|bombay|navi mumbai|thane|pune|delhi|new delhi|ncr|noida|gurugram|gurgaon|faridabad",
        "ghaziabad|hyderabad|secunderabad|chennai|madras|kolkata|calcutta|ahmedabad|gandhinagar|gift city|surat",
        "vadodara|baroda|rajkot|jaipur|jodhpur|udaipur|kota|lucknow|kanpur|agra|varanasi|prayagraj|meerut|aligarh",
        "chandigarh|mohali|panchkula|ludhiana|amritsar|indore|bhopal|gwalior|nagpur|nashik|aurangabad|kolhapur|goa",
        "panaji|kochi|cochin|ernakulam|thiruvananthapuram|trivandrum|kozhikode|calicut|coimbatore|madurai",
        "tiruchirappalli|trichy|vellore|hosur|mysuru|mysore|mangaluru|mangalore|hubballi|hubli|belagavi",
        "visakhapatnam|vizag|vijayawada|guntur|tirupati|warangal|bhubaneswar|cuttack|patna|ranchi|jamshedpur",
        "raipur|guwahati|dehradun|siliguri",
        "andhra pradesh|arunachal pradesh|assam|bihar|chhattisgarh|gujarat|haryana|himachal pradesh|jharkhand",
        "karnataka|kerala|madhya pradesh|maharashtra|manipur|meghalaya|mizoram|nagaland|odisha|punjab|rajasthan",
        "sikkim|tamil nadu|telangana|tripura|uttar pradesh|uttarakhand|west bengal",
    ),
    "US": words(r"usa|u\.s\.a?\.?|united states of america"),
    "GB": words(r"uk|u\.k\.|great britain|england|scotland|wales|northern ireland"),
    "AE": words(r"uae|u\.a\.e\.|dubai|abu dhabi|sharjah"),
    "CZ": words("czech republic"),
    "HK": words("hong kong"),
    "TR": words("turkey"),
}
# Rules out a place name that two countries share.
EXCEPT = {"IN": words("pakistan")}

# Codes that are also US states: "San Francisco, CA" is not in Canada, and "Gary, IN" is not in India.
ALSO_US_STATES = set("AL AR AZ CA CO DE GA ID IL IN KY LA MA MD ME MN MO MS MT NC NE PA SC SD TN VA".split())

# Says how or how widely a job is done, not where.
NOT_A_PLACE = words(
    r"remote|fully|first|friendly|100%|wfh|work from home|home[- ]based|hybrid|on-?site|in[- ]office|office|flexible",
    "multiple locations|various|worldwide|world|global|globally|international|anywhere|distributed",
    "any|all|location|locations|the|and|only|job|jobs|position|role",
)
WORLDWIDE = words("worldwide|anywhere in the world|global|globally")


def country_name(code: str) -> str:
    """ "IN" becomes "India". Anything that is not a known code comes back unchanged."""
    from about import COUNTRIES  # the one list of countries, the same as in the form

    return COUNTRIES.get(code.strip().upper(), code)


def has_code(location: str, code: str) -> bool:
    """Codes count only in capitals, so the word "in" is never India."""
    if not re.fullmatch(r"[A-Z]{2}", code):
        return False
    # A code shared with a US state is trusted only at the start: "IN-Bangalore", not "Gary, IN".
    before = r"(?:^|[;|/(])\s*" if code in ALSO_US_STATES else r"(?<![^\W_])"
    return re.search(rf"{before}{code}(?![^\W_])", location) is not None


def names_country(location: str, country: str) -> bool:
    """Whether the text itself points to the country. "Remote" alone does not."""
    code = country.strip().upper()
    if words(re.escape(country_name(code))).search(location) or has_code(location, code):
        return True
    hints = HINTS.get(code)
    if not hints or not hints.search(location):
        return False
    return not (code in EXCEPT and EXCEPT[code].search(location))


def is_in_country(location: str, country: str) -> bool:
    """Whether someone in this country could take a job at this location."""
    if WORLDWIDE.search(location):
        return True
    # Nothing left means no place was named, so nothing rules this country out.
    # "Remote - Germany" does name one, so it falls through to the check below.
    place = re.sub(r"[\W_]", "", NOT_A_PLACE.sub("", location))
    return not place or names_country(location, country)
