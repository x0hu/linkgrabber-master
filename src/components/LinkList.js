import {getAddressExplorerUrl} from '../chainExplorers';
import {isExcludedAddressLink} from '../excludedAddresses';
import React from 'react';
import {createContext, useCallback, useContext, useEffect, useMemo, useRef, useState} from 'react';
import cx from 'classnames';
import {CHAINS} from '../chainRpc';
import {addressSourceGroup} from '../addressSource';
import {getLinkIdentity, mergeAddressOccurrences} from '../linkIdentity';
import LinkListEmpty from './LinkListEmpty';
import LinkListExpired from './LinkListExpired';
import './LinkList.css';

// Image file extensions (moved outside component to avoid re-creation)
const IMAGE_EXTENSIONS = /\.(jpe?g|png|gif|webp|svg|ico|bmp|tiff?|avif)(\?|#|$)/i;

function copyLinks(element) {
  if (!element) {
    return;
  }
  const selection = window.getSelection();
  const prevRange = selection.rangeCount ? selection.getRangeAt(0).cloneRange() : null;
  const tmp = document.createElement('div');
  const items = element.querySelectorAll('a:not([data-copy-exclude]), [data-copy-value]');
  for (let i = 0; i < items.length; i++) {
    const copyValue = items[i].dataset.copyValue;
    if (copyValue) {
      tmp.appendChild(document.createTextNode(copyValue));
    } else {
      const clone = items[i].cloneNode(true);
      delete (clone.dataset.reactid);
      tmp.appendChild(clone);
    }
    tmp.appendChild(document.createElement('br'));
  }
  document.body.appendChild(tmp);
  const copyFrom = document.createRange();
  copyFrom.selectNodeContents(tmp);
  selection.removeAllRanges();
  selection.addRange(copyFrom);
  document.execCommand('copy');
  document.body.removeChild(tmp);
  selection.removeAllRanges();
  if (prevRange) {
    selection.addRange(prevRange);
  }
}

function copyText(text) {
  if (navigator.clipboard && navigator.clipboard.writeText) {
    return navigator.clipboard.writeText(text).then(() => true).catch(() => false);
  }
  const textarea = document.createElement('textarea');
  textarea.value = text;
  textarea.setAttribute('readonly', '');
  textarea.style.position = 'fixed';
  textarea.style.left = '-9999px';
  document.body.appendChild(textarea);
  textarea.select();
  const copied = document.execCommand('copy');
  document.body.removeChild(textarea);
  return Promise.resolve(copied);
}

// Extract base domain (e.g., app.lighter.xyz -> lighter.xyz)
function getBaseDomain(hostname) {
  const parts = hostname.toLowerCase().split('.');
  // Handle common TLDs - keep last 2 parts, or 3 for co.uk style
  if (parts.length <= 2) return hostname.toLowerCase();
  // Check for two-part TLDs like co.uk, com.au, etc.
  const lastTwo = parts.slice(-2).join('.');
  const twoPartTlds = ['co.uk', 'com.au', 'co.nz', 'co.jp', 'com.br', 'co.kr'];
  if (twoPartTlds.includes(lastTwo) && parts.length > 2) {
    return parts.slice(-3).join('.');
  }
  return parts.slice(-2).join('.');
}

// Get priority tier for a highlighted link (lower = higher priority)
function getHighlightPriority(link) {
  const hostname = link.hostname.toLowerCase();
  if (isTwitterLink(hostname)) return 1;
  if (isTelegramLink(hostname)) return 2;
  if (isDiscordLink(hostname)) return 3;
  if (isInstagramLink(hostname)) return 4;
  if (isDocumentationLink(hostname)) return 5;
  if (isEvmAddressLink(link.href)) return 6;
  if (isSolanaAddress(link.href)) return 7;
  return 8;
}

function groupLinksByDomain(links, sourceUrl) {
  // Extract current base domain from source URL
  let currentBaseDomain = '';
  if (sourceUrl) {
    try {
      const url = new URL(sourceUrl);
      currentBaseDomain = getBaseDomain(url.hostname);
    } catch (e) {
      // Leave the current domain empty when the source URL is malformed.
    }
  }

  const indexes = new Array(links.length);
  const rh = new Array(links.length);
  const isCurrentDomain = new Array(links.length);
  const highlightPriority = new Array(links.length);
  for (let i = 0; i < links.length; i++) {
    indexes[i] = i;
    const hostname = links[i].hostname.toLowerCase();
    rh[i] = hostname.split('.').reverse().join('.');
    // Check if link shares the same base domain
    const linkBaseDomain = getBaseDomain(hostname);
    isCurrentDomain[i] = linkBaseDomain === currentBaseDomain;
    highlightPriority[i] = getHighlightPriority(links[i]);
  }
  indexes.sort((i, j) => {
    // Highlighted links come first in the requested order.
    if (highlightPriority[i] !== highlightPriority[j]) {
      return highlightPriority[i] - highlightPriority[j];
    }
    // Then prefer the current site for uncategorized links.
    if (isCurrentDomain[i] && !isCurrentDomain[j]) return -1;
    if (!isCurrentDomain[i] && isCurrentDomain[j]) return 1;
    // Then sort alphabetically by reversed hostname
    if (rh[i] < rh[j]) return -1;
    if (rh[i] > rh[j]) return 1;
    return i - j;
  });
  return indexes.map(i => links[i]);
}

function mapBlocked(links, blockedDomains) {
  blockedDomains = new Set(blockedDomains);
  return links.map(link => {
    let hostname = link.hostname.toLowerCase();
    const dots = [];
    for (let i = 0; i < hostname.length; i++) {
      if (hostname[i] === '.') {
        dots.push(i);
      }
    }
    if (blockedDomains.has(hostname)) {
      return true;
    }
    for (const dot of dots) {
      if (blockedDomains.has(hostname.substr(dot + 1))) {
        blockedDomains.add(hostname);
        return true;
      }
    }
    return false;
  });
}

function mapDuplicates(links) {
  const uniq = new Set();
  return links.map(link => {
    const key = getLinkIdentity(link);
    if (uniq.has(key)) {
      return true;
    }
    uniq.add(key);
    return false;
  });
}

function rejectSameOrigin(links, sourceUrl) {
  if (!sourceUrl) {
    return links;
  }
  if (!sourceUrl.startsWith('http://') && !sourceUrl.startsWith('https://')) {
    return links;
  }
  const parser = document.createElement('a');
  parser.href = sourceUrl;
  if (!parser.origin) {
    return links;
  }
  return links.filter(link => link.source === 'evm' || link.origin !== parser.origin);
}

function isTwitterLink(hostname) {
  const lowerHostname = hostname.toLowerCase();
  return lowerHostname === 'x.com' || lowerHostname === 'twitter.com';
}

function isSolanaAddress(href) {
  const address = href.split('/').pop();
  return /^[1-9A-HJ-NP-Za-km-z]{32,44}$/.test(address) || 
         /^(So|sol)[1-9A-HJ-NP-Za-km-z]{32,44}$/i.test(address);
}

function getPathTail(href) {
  try {
    const url = new URL(href);
    const segments = url.pathname.split('/').filter(Boolean);
    return segments[segments.length - 1] || '';
  } catch (e) {
    return href.split(/[?#]/)[0].split('/').pop();
  }
}

function isEvmAddressLink(href) {
  return /^0x[0-9a-fA-F]{40}$/.test(getPathTail(href));
}

function isDocumentationLink(hostname) {
  const lowerHostname = hostname.toLowerCase();
  return lowerHostname.includes('github.com') || 
         lowerHostname.includes('gitbook') || 
         lowerHostname.includes('docs.') || 
         lowerHostname.includes('whitepaper');
}

function isTelegramLink(hostname) {
  const lowerHostname = hostname.toLowerCase();
  return lowerHostname === 't.me';
}

function isDiscordLink(hostname) {
  const lowerHostname = hostname.toLowerCase();
  return lowerHostname.includes('discord.com') || lowerHostname === 'discord.gg';
}

function isInstagramLink(hostname) {
  return hostname.toLowerCase().includes('instagram.com');
}

function ExplorerLink({entry}) {
  const href = getAddressExplorerUrl(entry.chainId, entry.address);
  const chainName = CHAINS.find(chain => chain.id === entry.chainId)?.name || entry.chainId;
  if (!href) return null;
  return (<a className="LinkListExplorerButton" href={href} target="_blank" rel="noopener noreferrer"
    data-copy-exclude="true" aria-label={`Open ${entry.address} on ${chainName} explorer`}>
    Explorer ↗
  </a>);
}

// Copy feedback is delivered through context so a click re-renders only the
// copy buttons, not every result row.
const CopyContext = createContext({copiedAddress: '', copyAddress: () => {}});

function CopyAddressButton({address}) {
  const {copiedAddress, copyAddress} = useContext(CopyContext);
  const isCopied = copiedAddress === address;
  return (
    <button
      type="button"
      className={cx('LinkListCopyButton', {'LinkListCopyButton--copied': isCopied})}
      data-copy-value={address}
      onClick={() => copyAddress(address)}
      title={isCopied ? 'Copied' : 'Copy address'}
      aria-label={isCopied ? `Copied ${address}` : `Copy ${address}`}>
      <span className="LinkListCopyAddress">{address}</span>
      <span className="LinkListCopyStatus" aria-hidden="true">✓</span>
    </button>
  );
}

const CHAIN_INDEX = new Map(CHAINS.map((chain, index) => [chain.id, index]));
const chainIndex = id => CHAIN_INDEX.has(id) ? CHAIN_INDEX.get(id) : -1;
const EVM_SECTION = {page: 'evm', script: 'evmScript', package: 'evmPackage'};
const SECTION_NAMES = ['aTag', 'script', 'evm', 'evmScript', 'evmPackage', 'image'];

const NO_ENTRIES = [];
const positive = value => typeof value === 'string' && /^0x[0-9a-f]+$/i.test(value) && /[1-9a-f]/i.test(value.slice(2));
const chainMatchCache = new WeakMap();
// Chains worth showing for one address: contract code, balance or activity.
function chainMatches(entries) {
  let matches = chainMatchCache.get(entries);
  if (matches) return matches;
  matches = [...new Map(entries.map(entry => [entry.chainId, entry])).values()]
    .filter(entry => entry.hasCode || positive(entry.balance) || positive(entry.transactionCount));
  matches.sort((a, b) => Number(!!b.hasCode) - Number(!!a.hasCode) || chainIndex(a.chainId) - chainIndex(b.chainId));
  chainMatchCache.set(entries, matches);
  return matches;
}

// Memoized: a lookup update re-renders only rows whose entries changed.
const AddressRow = React.memo(function AddressRow({link, className, observation, entries}) {
  const sourceLabel = link.evmSourceKind === 'page' ? 'Page HTML' :
    link.evmSourceKind === 'inline' ? 'Inline script' :
    link.evmPackage ? `Package path: ${link.evmPackage}` : 'Script, package unknown';
  const siteCount = Number.isSafeInteger(observation?.siteCount) && observation.siteCount > 1 ? (
    <span className="LinkListSiteCount" title={`Seen on ${observation.siteCount} distinct site${observation.siteCount === 1 ? '' : 's'}; subdomains count together`} aria-label={`Seen on ${observation.siteCount} distinct sites`}> ({observation.siteCount})</span>
  ) : null;
  const siteHistory = observation ? <small className="LinkListAddressSource">{observation.isNew ? 'New on this site · ' : ''}Seen in {observation.seenCount} scan{observation.seenCount === 1 ? '' : 's'} on {observation.siteDomain || 'this site'}</small> : null;
  const matches = chainMatches(entries);
  const renderChain = entry => {
    const name = entry.hasCode ? entry.name || entry.symbol : '';
    return (<div key={entry.chainId} className="LinkListChainMatch">
      {CHAINS.find(chain => chain.id === entry.chainId)?.name || entry.chainId}{entry.hasCode ? ' *' : ''}{name && <>: <span className={entry.name ? 'LinkListContractName' : 'LinkListContractSymbol'}>{name}</span>{entry.name && entry.symbol && <> <span className="LinkListContractSymbol">({entry.symbol})</span></>}</>} <ExplorerLink entry={entry} />
    </div>);
  };
  const chainMetadata = matches.length ? (<div className="LinkListChainMetadata">
    {matches.map(renderChain)}
  </div>) : null;
  const occurrences = link.evmOccurrences || [{url: link.evmSourceUrl, context: ''}];
  const provenance = occurrences.filter(item => item.url).map((item, index) => (
    <small key={index} className="LinkListAddressSource">{item.kind === 'inline' ? 'Inline script' : item.kind === 'page' ? 'Page HTML' : item.kind === 'package' ? `Package path: ${item.package}` : item.kind === 'script' ? 'Script, package unknown' : sourceLabel}: {item.url}{index > 0 && item.context ? ` (${item.context})` : ''}</small>
  ));
  if (link.source === 'evm') {
    const address = link.address || link.evmAddress || getPathTail(link.href);
    const context = link.context || link.text || '';
    return (
      <li className={className}>
        {context ? <span className="LinkListItemContext">{context}: </span> : null}
        <CopyAddressButton address={address} />
        {siteCount}
        {siteHistory}
        {chainMetadata}
        {provenance}
      </li>
    );
  } else {
    return (
      <li className={className}>
        <a href={link.href} target="_blank">{link.href}</a>
        {siteCount}
        {siteHistory}
        {chainMetadata}
        {provenance}
      </li>
    );
  }
});

export default function LinkList(props) {
  const linkListRef = useRef(null);
  const aTagListRef = useRef(null);
  const scriptListRef = useRef(null);
  const evmListRef = useRef(null);
  const evmScriptListRef = useRef(null);
  const evmPackageListRef = useRef(null);
  const imageListRef = useRef(null);
  const copiedTimeoutRef = useRef(null);

  const [filter, setFilter] = useState('');
  const [nextFilter, setNextFilter] = useState('');
  const [groupByDomain, setGroupByDomain] = useState(true);
  const hideBlockedDomains = true;
  const hideDuplicates = true;
  const [hideSameOrigin, setHideSameOrigin] = useState(false);
  const [copiedAddress, setCopiedAddress] = useState('');

  const filterChanged = (event) => setNextFilter(event.target.value);
  const toggleGroupByDomain = () => setGroupByDomain(x => !x);
  const toggleHideSameOrigin = () => setHideSameOrigin(x => !x);
  const copyAddress = useCallback((address) => {
    copyText(address).then(copied => {
      if (!copied) return;
      setCopiedAddress(address);
      if (copiedTimeoutRef.current) {
        clearTimeout(copiedTimeoutRef.current);
      }
      copiedTimeoutRef.current = setTimeout(() => {
        setCopiedAddress('');
        copiedTimeoutRef.current = null;
      }, 1200);
    });
  }, []);
  const copyContext = useMemo(() => ({copiedAddress, copyAddress}), [copiedAddress, copyAddress]);

  useEffect(() => {
    const h = (event) => {
      const selection = window.getSelection();
      if (selection.type === 'None' || selection.type === 'Caret') {
        copyLinks(linkListRef.current);
      }
    };
    window.document.addEventListener('copy', h);
    return () => {
      window.document.removeEventListener('copy', h);
    };
  }, []);

  useEffect(() => {
    const timeout = setTimeout(() => setFilter(nextFilter), 100);
    return () => clearTimeout(timeout);
  }, [nextFilter]);

  useEffect(() => {
    return () => {
      if (copiedTimeoutRef.current) {
        clearTimeout(copiedTimeoutRef.current);
      }
    };
  }, []);

  // Hooks run on every render; the expired and empty views return afterwards.
  const links = props.links || [];

  // Memoize expensive link processing to avoid recalculation on every render
  const processedLinks = useMemo(() => {
    let result = links.filter(link => !isExcludedAddressLink(link));
    if (hideSameOrigin) {
      result = rejectSameOrigin(result, props.source);
    }
    if (hideBlockedDomains) {
      const hidden = mapBlocked(result, props.blockedDomains);
      result = result.filter((link, index) => !hidden[index]);
    }
    if (hideDuplicates) result = mergeAddressOccurrences(result);
    if (groupByDomain) {
      result = groupLinksByDomain(result, props.source);
    }
    return result;
  }, [props.links, props.source, props.blockedDomains, hideSameOrigin, hideBlockedDomains, groupByDomain, hideDuplicates]);

  // Memoize blocked/duplicate maps
  const blocked = useMemo(() => mapBlocked(processedLinks, props.blockedDomains), [processedLinks, props.blockedDomains]);
  const duplicates = useMemo(() => mapDuplicates(processedLinks), [processedLinks]);

  // Index lookup results once per update instead of scanning them for every row.
  // Keep an address's array identical while its entries are unchanged, so its
  // memoized row is skipped when other addresses receive results.
  const previousMetadataRef = useRef(new Map());
  const metadataByAddress = useMemo(() => {
    const map = new Map();
    for (const entry of props.metadata || []) {
      const list = map.get(entry.address);
      if (list) list.push(entry);
      else map.set(entry.address, [entry]);
    }
    const previous = previousMetadataRef.current;
    for (const [address, list] of map) {
      const old = previous.get(address);
      if (old && old.length === list.length && old.every((entry, i) => entry === list[i])) map.set(address, old);
    }
    previousMetadataRef.current = map;
    return map;
  }, [props.metadata]);
  const observationByAddress = useMemo(() => {
    const map = new Map();
    for (const item of props.observations || []) {
      if (!map.has(item.address)) map.set(item.address, item);
    }
    return map;
  }, [props.observations]);

  // Build every row once per data change; typing a filter only selects rows.
  // Plain link rows never use chain data, so lookup updates rebuild only the
  // address rows and React skips the unchanged link rows.
  // Search text and class names depend only on the link list.
  const baseRows = useMemo(() => processedLinks.map((link, index) => {
    if (hideDuplicates && duplicates[index]) return null;
    if (hideBlockedDomains && blocked[index]) return null;
    const row = {
      lowerHref: link.href.toLowerCase(),
      lowerContext: `${link.context || ''} ${link.text || ''} ${link.evmSourceUrl || ''} ${link.evmPackage || ''} ${(link.evmOccurrences || []).map(item => `${item.url} ${item.context}`).join(' ')}`.toLowerCase(),
    };
    const itemClassName = cx('LinkListItem', {
      'LinkListItem--blocked': blocked[index],
      'LinkListItem--duplicate': duplicates[index],
      'LinkListItem--twitter': isTwitterLink(link.hostname),
      'LinkListItem--solana': isSolanaAddress(link.href),
      'LinkListItem--eth': isEvmAddressLink(link.href),
      'LinkListItem--docs': isDocumentationLink(link.hostname),
      'LinkListItem--telegram': isTelegramLink(link.hostname),
      'LinkListItem--discord': isDiscordLink(link.hostname),
      'LinkListItem--instagram': isInstagramLink(link.hostname),
    });
    row.className = itemClassName;
    return row;
  }), [processedLinks, blocked, duplicates, hideDuplicates, hideBlockedDomains]);

  const linkRows = useMemo(() => {
    const sections = {aTag: [], script: [], image: []};
    processedLinks.forEach((link, index) => {
      if (!baseRows[index] || isEvmAddressLink(link.href)) return;
      const row = {...baseRows[index]};
      const isImage = link.source === 'image' || IMAGE_EXTENSIONS.test(link.href);
      row.element = (
        <li key={index} className={row.className}>
          <a href={link.href} target="_blank">{link.href}</a>
        </li>
      );
      sections[isImage ? 'image' : link.source === 'script' ? 'script' : 'aTag'].push(row);
    });
    return sections;
  }, [processedLinks, baseRows]);

  const addressRows = useMemo(() => {
    const sections = {evm: [], evmScript: [], evmPackage: []};
    processedLinks.forEach((link, index) => {
      if (!baseRows[index] || !isEvmAddressLink(link.href)) return;
      const row = {...baseRows[index]};
      const addressKey = (link.evmAddress || link.address || getPathTail(link.href)).toLowerCase();
      const observation = observationByAddress.get(addressKey);
      const entries = metadataByAddress.get(addressKey) || NO_ENTRIES;
      const matches = chainMatches(entries);
      row.element = <AddressRow key={index} link={link} className={row.className} observation={observation} entries={entries} />;
      row.named = matches.some(entry => entry.hasCode && (entry.name || entry.symbol));
      row.count = Number.isSafeInteger(observation?.siteCount) && observation.siteCount > 0 ? observation.siteCount : Infinity;
      sections[EVM_SECTION[addressSourceGroup(link)]].push(row);
    });

    // Keep source sections intact. Unknown counts follow known counts;
    // stable sorting preserves the existing order for ties. Sorting before
    // filtering yields the same order as filtering first.
    const sortAddresses = rows => rows.sort((a, b) =>
      Number(b.named) - Number(a.named) || (a.count === b.count ? 0 : a.count - b.count)
    );
    sortAddresses(sections.evm);
    sortAddresses(sections.evmScript);
    sortAddresses(sections.evmPackage);
    return sections;
  }, [processedLinks, baseRows, metadataByAddress, observationByAddress]);

  const rowsBySection = useMemo(() => ({...linkRows, ...addressRows}), [linkRows, addressRows]);

  const { aTagItems, scriptItems, evmItems, evmScriptItems, evmPackageItems, imageItems } = useMemo(() => {
    const filterLowerCase = filter.trim().toLowerCase();
    const select = rows => {
      const items = [];
      for (const row of rows) {
        if (filterLowerCase && row.lowerHref.indexOf(filterLowerCase) < 0 && row.lowerContext.indexOf(filterLowerCase) < 0) continue;
        items.push(row.element);
      }
      return items;
    };
    const [aTag, script, evm, evmScript, evmPackage, image] = SECTION_NAMES.map(name => select(rowsBySection[name]));
    return {aTagItems: aTag, scriptItems: script, evmItems: evm, evmScriptItems: evmScript, evmPackageItems: evmPackage, imageItems: image};
  }, [rowsBySection, filter]);

  if (props.expired) {
    return (<LinkListExpired />);
  }

  if (processedLinks.length === 0 && links.length === 0) {
    return (<LinkListEmpty source={props.source} />);
  }

  const renderSection = (title, items, ref) => {
    if (items.length === 0) {
      return null;
    }
    return (
      <div className="LinkListColumn">
        <h3 className="LinkListColumnHeader">
          {title} ({items.length})
          <button className="btn btn-xs btn-default" onClick={() => copyLinks(ref.current)}>Copy</button>
        </h3>
        <ul ref={ref} className="LinkList">
          {items}
        </ul>
      </div>
    );
  };

  const hasSecondarySections = evmItems.length > 0 || evmScriptItems.length > 0 || evmPackageItems.length > 0 || imageItems.length > 0;

  return (
    <CopyContext.Provider value={copyContext}>
      <div className="container-fluid">
        <div className="clearfix">
          <div className="form-inline LinkPageOptionsForm">
            <h1 className="LinkPageHeader" title={props.source}>{props.source}</h1>
            {props.toolbarControls}
            <div className="form-group">
              <label className="checkbox-inline">
                <input type="checkbox" checked={hideSameOrigin} onChange={toggleHideSameOrigin} /> Hide same origin
              </label>
              <label className="checkbox-inline">
                <input type="checkbox" checked={groupByDomain} onChange={toggleGroupByDomain} /> Group by domain
              </label>
            </div>
            <div className="form-group">
              <input type="text" className="form-control" placeholder="substring filter" autoFocus value={nextFilter} onChange={filterChanged} />
            </div>
          </div>
        </div>
        {props.toolbarStatus && <div className="LinkMetadataHistoryStatus" role="status">{props.toolbarStatus}</div>}
        <div ref={linkListRef} className="LinkListColumns">
          {renderSection('HTML Links', aTagItems, aTagListRef)}
          {renderSection('Embedded Links', scriptItems, scriptListRef)}
          {hasSecondarySections && (
            <div className="LinkListColumnGroup">
              <p className="LinkListAddressNote">Address matches are not verified contracts. Script matches may be library constants or unused configuration.</p>
              {renderSection('EVM · Page HTML', evmItems, evmListRef)}
              {renderSection('EVM · Scripts / unattributed bundles', evmScriptItems, evmScriptListRef)}
              {renderSection('EVM · Package files', evmPackageItems, evmPackageListRef)}
              {renderSection('Images', imageItems, imageListRef)}
            </div>
          )}
        </div>
      </div>
    </CopyContext.Provider>
  );
}
