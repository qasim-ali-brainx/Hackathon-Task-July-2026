import { useEffect, useState } from 'react';
import type { ScoredTab, ProtectedTab } from '../shared/types.js';
import { sendMessage } from '../shared/messages.js';

type View = 'suggested' | 'all' | 'protected';

export default function App() {
  const [view, setView] = useState<View>('suggested');
  const [suggested, setSuggested] = useState<ScoredTab[]>([]);
  const [allTabs, setAllTabs] = useState<ScoredTab[]>([]);
  const [protectedTabs, setProtectedTabs] = useState<ProtectedTab[]>([]);
  const [selected, setSelected] = useState<Set<number>>(new Set());
  const [loading, setLoading] = useState(true);
  const [closingStatus, setClosingStatus] = useState<string | null>(null);

  useEffect(() => {
    loadData();
  }, []);

  async function loadData() {
    setLoading(true);
    try {
      const res = await sendMessage({ type: 'GET_TAB_DATA' });
      if (res.type === 'TAB_DATA') {
        setSuggested(res.suggested);
        setAllTabs(res.all);
        setProtectedTabs(res.protected);
        // Pre-select suggested tabs
        setSelected(new Set(res.suggested.map(s => s.tab.id)));
      }
    } catch (err) {
      console.error('Failed to load tab data:', err);
    } finally {
      setLoading(false);
    }
  }

  function toggleSelected(tabId: number) {
    setSelected(prev => {
      const next = new Set(prev);
      if (next.has(tabId)) next.delete(tabId);
      else next.add(tabId);
      return next;
    });
  }

  async function handleClose() {
    const ids = Array.from(selected);
    if (ids.length === 0) return;
    const res = await sendMessage({ type: 'CLOSE_BATCH', tabIds: ids });
    if (res.type === 'BATCH_CLOSED') {
      setClosingStatus(`${res.closedTabIds.length} tab${res.closedTabIds.length !== 1 ? 's' : ''} closed — `);
      await loadData();
    }
  }

  async function handleFocus(tabId: number) {
    await sendMessage({ type: 'FOCUS_TAB', tabId });
  }

  async function handleWhitelist(domain: string) {
    await sendMessage({ type: 'WHITELIST_DOMAIN', domain });
    await loadData();
  }

  const displayedTabs: ScoredTab[] = view === 'suggested' ? suggested : allTabs;
  const totalOpen = allTabs.length + protectedTabs.length;

  if (loading) {
    return (
      <div style={{ display: 'flex', alignItems: 'center', justifyContent: 'center', height: '100vh' }}>
        <p>Loading tab data…</p>
      </div>
    );
  }

  return (
    <div style={{ fontFamily: 'system-ui, sans-serif', maxWidth: 900, margin: '0 auto', padding: '1rem' }}>
      <header style={{ marginBottom: '1rem' }}>
        <h1 style={{ margin: 0, fontSize: '1.5rem' }}>Tab Hoarder Cleanup</h1>
        <p style={{ color: '#666', margin: '0.25rem 0 0' }}>
          {totalOpen} tab{totalOpen !== 1 ? 's' : ''} open · {suggested.length} suggested for cleanup
        </p>
      </header>

      {closingStatus && (
        <div style={{ background: '#e8f5e9', padding: '0.75rem 1rem', borderRadius: 6, marginBottom: '1rem', display: 'flex', gap: '0.5rem' }}>
          <span>{closingStatus}</span>
          <button onClick={() => setClosingStatus(null)} style={{ border: 'none', background: 'none', cursor: 'pointer', color: '#1b5e20', fontWeight: 600 }}>
            Undo
          </button>
        </div>
      )}

      <nav style={{ display: 'flex', gap: '0.5rem', marginBottom: '1rem' }}>
        {(['suggested', 'all', 'protected'] as const).map(v => (
          <button
            key={v}
            onClick={() => setView(v)}
            style={{
              padding: '0.5rem 1rem',
              border: '1px solid',
              borderColor: view === v ? '#1a73e8' : '#ddd',
              background: view === v ? '#e8f0fe' : '#fff',
              color: view === v ? '#1a73e8' : '#333',
              borderRadius: 6,
              cursor: 'pointer',
              fontWeight: view === v ? 600 : 400,
            }}
          >
            {v === 'suggested' ? `Suggested (${suggested.length})` :
             v === 'all' ? `All Tabs (${allTabs.length})` :
             `Protected (${protectedTabs.length})`}
          </button>
        ))}
      </nav>

      {view === 'protected' ? (
        <ProtectedView tabs={protectedTabs} />
      ) : (
        <>
          {displayedTabs.length === 0 ? (
            <div style={{ textAlign: 'center', padding: '3rem', color: '#666' }}>
              <p style={{ fontSize: '1.25rem' }}>Nothing stale right now.</p>
              <p>All your tabs look active and relevant.</p>
            </div>
          ) : (
            <table style={{ width: '100%', borderCollapse: 'collapse' }}>
              <thead>
                <tr style={{ borderBottom: '2px solid #eee', textAlign: 'left' }}>
                  <th style={{ padding: '0.5rem', width: 32 }}></th>
                  <th style={{ padding: '0.5rem' }}>Tab</th>
                  <th style={{ padding: '0.5rem', whiteSpace: 'nowrap' }}>Reason</th>
                  <th style={{ padding: '0.5rem', whiteSpace: 'nowrap' }}>Score</th>
                  <th style={{ padding: '0.5rem' }}>Actions</th>
                </tr>
              </thead>
              <tbody>
                {displayedTabs.map(item => (
                  <TabRow
                    key={item.tab.id}
                    item={item}
                    checked={selected.has(item.tab.id)}
                    onToggle={() => toggleSelected(item.tab.id)}
                    onFocus={() => handleFocus(item.tab.id)}
                    onWhitelist={() => {
                      const domain = new URL(item.tab.url).hostname.replace(/^www\./, '');
                      handleWhitelist(domain);
                    }}
                  />
                ))}
              </tbody>
            </table>
          )}
        </>
      )}

      {view !== 'protected' && (
        <footer style={{ position: 'sticky', bottom: 0, background: '#fff', borderTop: '1px solid #eee', padding: '0.75rem 0', marginTop: '1rem', display: 'flex', gap: '1rem', alignItems: 'center' }}>
          <span style={{ color: '#666' }}>{selected.size} selected</span>
          <button
            onClick={handleClose}
            disabled={selected.size === 0}
            style={{
              padding: '0.6rem 1.25rem',
              background: selected.size > 0 ? '#d32f2f' : '#eee',
              color: selected.size > 0 ? '#fff' : '#999',
              border: 'none',
              borderRadius: 6,
              cursor: selected.size > 0 ? 'pointer' : 'default',
              fontWeight: 600,
            }}
          >
            Close {selected.size} tab{selected.size !== 1 ? 's' : ''}
          </button>
          <button onClick={loadData} style={{ padding: '0.6rem 1rem', border: '1px solid #ddd', borderRadius: 6, cursor: 'pointer', background: '#fff' }}>
            Refresh
          </button>
        </footer>
      )}
    </div>
  );
}

function TabRow({
  item, checked, onToggle, onFocus, onWhitelist,
}: {
  item: ScoredTab;
  checked: boolean;
  onToggle: () => void;
  onFocus: () => void;
  onWhitelist: () => void;
}) {
  const scorePercent = Math.round(item.score.composite * 100);
  return (
    <tr style={{ borderBottom: '1px solid #f0f0f0', background: checked ? '#fff8e1' : undefined }}>
      <td style={{ padding: '0.5rem' }}>
        <input type="checkbox" checked={checked} onChange={onToggle} />
      </td>
      <td style={{ padding: '0.5rem', maxWidth: 400 }}>
        <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
          {item.tab.favIconUrl && (
            <img src={item.tab.favIconUrl} width={16} height={16} alt="" onError={e => (e.currentTarget.style.display = 'none')} />
          )}
          <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }} title={item.tab.title}>
            {item.tab.title || item.tab.url}
          </span>
        </div>
        <div style={{ fontSize: '0.75rem', color: '#888', overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
          {item.tab.url}
        </div>
      </td>
      <td style={{ padding: '0.5rem', fontSize: '0.85rem', color: '#555', whiteSpace: 'nowrap' }}>
        {item.reason}
      </td>
      <td style={{ padding: '0.5rem', whiteSpace: 'nowrap', fontSize: '0.85rem' }}>
        {scorePercent}%
      </td>
      <td style={{ padding: '0.5rem', whiteSpace: 'nowrap' }}>
        <button onClick={onFocus} style={{ marginRight: 4, padding: '0.25rem 0.5rem', fontSize: '0.75rem', border: '1px solid #ddd', borderRadius: 4, cursor: 'pointer', background: '#fff' }}>
          Focus
        </button>
        <button onClick={onWhitelist} style={{ padding: '0.25rem 0.5rem', fontSize: '0.75rem', border: '1px solid #ddd', borderRadius: 4, cursor: 'pointer', background: '#fff' }}>
          Never suggest
        </button>
      </td>
    </tr>
  );
}

function ProtectedView({ tabs }: { tabs: ProtectedTab[] }) {
  if (tabs.length === 0) {
    return <p style={{ color: '#666' }}>No protected tabs.</p>;
  }
  return (
    <table style={{ width: '100%', borderCollapse: 'collapse' }}>
      <thead>
        <tr style={{ borderBottom: '2px solid #eee', textAlign: 'left' }}>
          <th style={{ padding: '0.5rem' }}>Tab</th>
          <th style={{ padding: '0.5rem' }}>Protected because</th>
        </tr>
      </thead>
      <tbody>
        {tabs.map(item => (
          <tr key={item.tab.id} style={{ borderBottom: '1px solid #f0f0f0' }}>
            <td style={{ padding: '0.5rem', maxWidth: 500 }}>
              <div style={{ display: 'flex', alignItems: 'center', gap: '0.5rem' }}>
                {item.tab.favIconUrl && (
                  <img src={item.tab.favIconUrl} width={16} height={16} alt="" onError={e => (e.currentTarget.style.display = 'none')} />
                )}
                <span style={{ overflow: 'hidden', textOverflow: 'ellipsis', whiteSpace: 'nowrap' }}>
                  {item.tab.title || item.tab.url}
                </span>
              </div>
            </td>
            <td style={{ padding: '0.5rem', fontSize: '0.85rem', color: '#555' }}>
              🔒 {item.reason}
            </td>
          </tr>
        ))}
      </tbody>
    </table>
  );
}
