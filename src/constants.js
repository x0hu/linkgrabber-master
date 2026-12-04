// Create this new file to share constants
export const DEFAULT_SETTINGS = {
  blockedDomains: ['bad1.example.com', 'bad2.example.com', 'bad4.example.com'],
  groupByDomain: true,
};

// Each tab's scan results live under their own session key.
export function tabDataKey(tabId) {
  return 'tabData:' + String(tabId);
}
