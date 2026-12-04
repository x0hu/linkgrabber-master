import React from 'react';
import {createRoot} from 'react-dom/client';
import LinkList from './components/LinkList';
import AddressResults from './components/AddressResults';
import {tabDataKey} from './constants';

const target = document.getElementById('LinkList');
const root = createRoot(target);

function blockedDomainsSet(blockedDomains) {
  const set = new Set();
  for (let domain of blockedDomains || []) {
    domain = domain.trim().toLowerCase();
    if (!domain || domain[0] == '#') {
      continue;
    }
    set.add(domain);
  }
  return set;
}

(async function() {
  const queryParams = new URLSearchParams(window.location.search);
  const key = tabDataKey(queryParams.get('tab_id'));
  // Read results and settings in parallel.
  const [session, settings] = await Promise.all([
    chrome.storage.session.get(key),
    chrome.storage.sync.get(['blockedDomains']).catch(() => ({})),
  ]);
  const data = session?.[key];
  if (!data) {
    root.render(<LinkList expired={true} />);
    return;
  }
  const {blockedDomains} = settings;
  document.title = 'Extracted Links for ' + data.source;
  root.render(
    <AddressResults
      blockedDomains={blockedDomainsSet(blockedDomains)}
      expired={false}
      scanId={data.scanId}
      links={data.links}
      source={data.source} />
  );
})();