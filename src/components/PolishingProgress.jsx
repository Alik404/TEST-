import { useMemo, useState } from 'react';
import { Search, Printer, Pencil, Save, SearchX, ListChecks, CalendarCheck, CircleDashed } from 'lucide-react';
import { num, isoDay, isoToDmy, time as fmtTime } from '../utils/format';
import { buildReport, openReport, h, docCode, esc } from '../utils/report';
import { canEdit } from '../navigation';
import useMediaQuery, { WIDE } from '../hooks/useMediaQuery';
import { StatCard, EmptyState, Chips, Segmented, Modal, Field, LoadingBlock } from './ui';

const ZONES = ['Zone A', 'Zone B', 'Zone C'];
const MAX_TEXT = 1000;

const zoneLabel = (zone, isAr) => (isAr ? zone.replace('Zone', 'زون') : zone);

const hasEntry = (n) => Boolean((n.polish_daily || '').trim() || (n.polish_notes || '').trim());
const isToday = (n) => Boolean(n.polish_updated_at) && isoDay(n.polish_updated_at) === isoDay();

/** "29/07/2026" and "08:44" of the last update, or null when there is none. */
const stampOf = (n, lang) => {
  if (!n.polish_updated_at) return null;
  const d = new Date(n.polish_updated_at);
  if (Number.isNaN(d.getTime())) return null;
  return { day: isoToDmy(isoDay(d)), time: fmtTime(d, lang) };
};

const countToday = (items) => items.filter(isToday).length;

/**
 * Polishing follow-up (متابعة أعمال الجلي): one line per downspout of zones
 * A, B and C with what was achieved today, notes, and when it was last
 * updated. The same list gives the short daily PDF report.
 */
export default function PolishingProgress({ nazalat, user, onSavePolishing, loading, t, lang }) {
  const isAr = lang === 'ar';
  const wide = useMediaQuery(WIDE);
  const editable = canEdit(user);

  const [zone, setZone] = useState('all');
  const [filter, setFilter] = useState('all');
  const [query, setQuery] = useState('');
  const [editingId, setEditingId] = useState(null);

  const all = useMemo(() => (Array.isArray(nazalat) ? nazalat : []), [nazalat]);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return all.filter(n =>
      (zone === 'all' || n.zone === zone) &&
      (filter === 'all' || (filter === 'today' ? isToday(n) : !hasEntry(n))) &&
      (!q || [n.code, n.polish_daily, n.polish_notes].some(v => String(v || '').toLowerCase().includes(q))));
  }, [all, zone, filter, query]);

  const grouped = useMemo(() => ZONES
    .map(z => ({ zone: z, items: filtered.filter(n => n.zone === z) }))
    .filter(g => g.items.length > 0), [filtered]);

  // The edit sheet follows the shown list, so "save and next" walks it in order.
  const editingIndex = filtered.findIndex(n => n.id === editingId);
  const editing = editingIndex >= 0 ? filtered[editingIndex] : (all.find(n => n.id === editingId) || null);
  const nextItem = editingIndex >= 0 ? filtered[editingIndex + 1] : null;

  const print = (onlyZone) => {
    const source = onlyZone ? filtered.filter(n => n.zone === onlyZone) : filtered;
    openReport(buildPolishingReport({ list: source, zoneFilter: onlyZone || (zone !== 'all' ? zone : null), lang }), {
      title: isAr ? 'تقرير متابعة أعمال الجلي' : 'Polishing follow-up report',
      orientation: 'portrait',
    });
  };

  if (loading && all.length === 0) return <LoadingBlock label={t('loadingNazalat')} />;

  const entered = filtered.filter(hasEntry).length;

  return (
    <div className="stack">
      <section className="stat-grid stat-grid--3" aria-label={isAr ? 'ملخص متابعة الجلي' : 'Polishing summary'}>
        <StatCard label={t('statsShowing')} value={num(filtered.length)} icon={ListChecks} />
        <StatCard label={isAr ? 'محدّثة اليوم' : 'Updated today'} value={num(countToday(filtered))} icon={CalendarCheck} tone="accent" />
        <StatCard label={isAr ? 'بلا تسجيل' : 'No entry'} value={num(filtered.length - entered)} icon={CircleDashed} tone="warn" />
      </section>

      <section className="card">
        <div className="card-body stack-sm">
          <div className="toolbar">
            <div className="input-group toolbar-grow">
              <Search size={18} aria-hidden="true" />
              <input
                type="search"
                className="input"
                placeholder={isAr ? 'ابحث برمز النزلة أو بالنص' : 'Search by code or text'}
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                aria-label={isAr ? 'بحث' : 'Search'}
                inputMode="search"
                enterKeyHint="search"
              />
            </div>
            <Segmented
              label={isAr ? 'تصفية حسب التحديث' : 'Filter by update'}
              value={filter}
              onChange={setFilter}
              options={[
                { value: 'all', label: isAr ? 'الكل' : 'All' },
                { value: 'today', label: isAr ? 'محدّثة اليوم' : 'Today' },
                { value: 'none', label: isAr ? 'بلا تسجيل' : 'No entry' },
              ]}
            />
            <button type="button" className="btn btn--secondary" onClick={() => print()} disabled={filtered.length === 0}>
              <Printer size={18} aria-hidden="true" />
              <span>{isAr ? 'تقرير PDF' : 'PDF report'}</span>
            </button>
          </div>
          <Chips
            label={isAr ? 'تصفية حسب الزون' : 'Filter by zone'}
            value={zone}
            onChange={setZone}
            options={[
              { value: 'all', label: t('allZones'), count: all.length },
              ...ZONES.map(z => ({ value: z, label: zoneLabel(z, isAr), count: all.filter(n => n.zone === z).length })),
            ]}
          />
        </div>
      </section>

      {filtered.length === 0 ? (
        <section className="card">
          <EmptyState
            icon={SearchX}
            title={isAr ? 'لا توجد نزلات مطابقة' : 'No matching downspouts'}
            text={isAr ? 'غيّر كلمة البحث أو الزون أو التصفية.' : 'Change the search, zone or filter.'}
            action={(query || zone !== 'all' || filter !== 'all') && (
              <button type="button" className="btn btn--secondary" onClick={() => { setQuery(''); setZone('all'); setFilter('all'); }}>
                {isAr ? 'مسح التصفية' : 'Clear filters'}
              </button>
            )}
          />
        </section>
      ) : wide ? (
        <PolishingTable groups={grouped} lang={lang} editable={editable} onEdit={setEditingId} onPrintZone={print} />
      ) : (
        grouped.map(g => (
          <ZoneCards key={g.zone} group={g} lang={lang} editable={editable} onEdit={setEditingId} onPrintZone={print} />
        ))
      )}

      <PolishingEditSheet
        item={editing}
        lang={lang}
        t={t}
        hasNext={Boolean(nextItem)}
        onClose={() => setEditingId(null)}
        onSave={async (id, form, goNext) => {
          await onSavePolishing(id, form);
          setEditingId(goNext && nextItem ? nextItem.id : null);
        }}
      />
    </div>
  );
}

function ZoneSummary({ items, isAr }) {
  return (
    <span className="text-xs muted">
      <span className="num">{items.length}</span> {isAr ? 'نزلة' : 'downspouts'} · {isAr ? 'محدّثة اليوم' : 'updated today'} <strong className="num text-accent">{num(countToday(items))}</strong>
    </span>
  );
}

function Stamp({ n, lang }) {
  const s = stampOf(n, lang);
  if (!s) return <span className="muted">-</span>;
  return (
    <span className="pol-stamp">
      <span className="num">{s.day}</span>
      <span className="num muted">{s.time}</span>
    </span>
  );
}

const Text = ({ value }) => (value ? <span className="pol-text">{value}</span> : <span className="muted">-</span>);

/** Phones: one card per zone, one tappable line per downspout. */
function ZoneCards({ group, lang, editable, onEdit, onPrintZone }) {
  const isAr = lang === 'ar';
  return (
    <section className="card" aria-label={zoneLabel(group.zone, isAr)}>
      <div className="card-header card-header--divided">
        <div>
          <h2 className="card-title">{zoneLabel(group.zone, isAr)}</h2>
          <ZoneSummary items={group.items} isAr={isAr} />
        </div>
        <button type="button" className="btn btn--ghost btn--sm" onClick={() => onPrintZone(group.zone)}>
          <Printer size={16} aria-hidden="true" />
          {isAr ? 'طباعة الزون' : 'Print zone'}
        </button>
      </div>
      <ul className="pol-list">
        {group.items.map(n => {
          const content = (
            <>
              <span className="pol-item-top">
                <span className="pol-code num">{n.code}</span>
                {isToday(n) && <span className="badge badge--success">{isAr ? 'اليوم' : 'Today'}</span>}
                <span className="pol-item-stamp"><Stamp n={n} lang={lang} /></span>
              </span>
              <span className="pol-field">
                <span className="pol-label">{isAr ? 'الانجاز اليومي' : 'Daily achievement'}</span>
                <Text value={n.polish_daily} />
              </span>
              <span className="pol-field">
                <span className="pol-label">{isAr ? 'ملاحظات' : 'Notes'}</span>
                <Text value={n.polish_notes} />
              </span>
            </>
          );
          return (
            <li key={n.id}>
              {editable ? (
                <button type="button" className="pol-item" onClick={() => onEdit(n.id)}
                  aria-label={`${n.code}. ${isAr ? 'اضغط للتعديل' : 'Tap to edit'}`}>
                  {content}
                </button>
              ) : (
                <div className="pol-item">{content}</div>
              )}
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Wide screens: one register, zone by zone. */
function PolishingTable({ groups, lang, editable, onEdit, onPrintZone }) {
  const isAr = lang === 'ar';
  const cols = editable ? 5 : 4;
  return (
    <section className="card">
      <div className="table-wrap">
        <table className="dt dt--dense pol-table">
          <thead>
            <tr>
              <th>{isAr ? 'النزلة' : 'Downspout'}</th>
              <th>{isAr ? 'الانجاز اليومي' : 'Daily achievement'}</th>
              <th>{isAr ? 'ملاحظات' : 'Notes'}</th>
              <th className="c-center">{isAr ? 'آخر تحديث' : 'Last update'}</th>
              {editable && <th className="c-actions"><span className="sr-only">{isAr ? 'إجراءات' : 'Actions'}</span></th>}
            </tr>
          </thead>
          <tbody>
            {groups.map(g => (
              <PolishingRows key={g.zone} group={g} cols={cols} lang={lang} editable={editable} onEdit={onEdit} onPrintZone={onPrintZone} />
            ))}
          </tbody>
        </table>
      </div>
    </section>
  );
}

function PolishingRows({ group, cols, lang, editable, onEdit, onPrintZone }) {
  const isAr = lang === 'ar';
  return (
    <>
      <tr className="group-row">
        <td colSpan={cols}>
          <div className="group-row-inner">
            <span>{zoneLabel(group.zone, isAr)} <ZoneSummary items={group.items} isAr={isAr} /></span>
            <button type="button" className="btn btn--ghost btn--sm" onClick={() => onPrintZone(group.zone)}>
              <Printer size={15} aria-hidden="true" />
              {isAr ? 'طباعة الزون' : 'Print zone'}
            </button>
          </div>
        </td>
      </tr>
      {group.items.map(n => (
        <tr key={n.id}>
          <td className="c-strong pol-col-code"><span className="num">{n.code}</span></td>
          <td className="pol-col-text"><Text value={n.polish_daily} /></td>
          <td className="pol-col-text"><Text value={n.polish_notes} /></td>
          <td className="c-center pol-col-stamp"><Stamp n={n} lang={lang} /></td>
          {editable && (
            <td className="c-actions">
              <button type="button" className="btn btn--ghost btn--sm" onClick={() => onEdit(n.id)} aria-label={`${isAr ? 'تعديل' : 'Edit'} ${n.code}`}>
                <Pencil size={15} aria-hidden="true" />
                {isAr ? 'تعديل' : 'Edit'}
              </button>
            </td>
          )}
        </tr>
      ))}
    </>
  );
}

function PolishingEditSheet({ item, lang, t, hasNext, onClose, onSave }) {
  const isAr = lang === 'ar';
  const [form, setForm] = useState({ polish_daily: '', polish_notes: '' });
  const [openedFor, setOpenedFor] = useState(null);
  const [saving, setSaving] = useState(false);

  // Start from the saved values whenever another downspout is opened.
  if (item && openedFor !== item.id) {
    setOpenedFor(item.id);
    setForm({ polish_daily: item.polish_daily || '', polish_notes: item.polish_notes || '' });
  }
  if (!item) {
    if (openedFor !== null) setOpenedFor(null);
    return null;
  }

  const submit = async (goNext) => {
    setSaving(true);
    try {
      await onSave(item.id, form, goNext);
    } catch {
      // App shows the error toast; keep the sheet open so nothing is lost.
    } finally {
      setSaving(false);
    }
  };

  const stamp = stampOf(item, lang);
  const set = (key) => (e) => setForm(f => ({ ...f, [key]: e.target.value }));

  return (
    <Modal
      open={Boolean(item)}
      onClose={saving ? undefined : onClose}
      title={`${isAr ? 'متابعة الجلي' : 'Polishing'} ${item.code}`}
      description={zoneLabel(item.zone, isAr)}
      size="lg"
      closeLabel={isAr ? 'إغلاق' : 'Close'}
      footer={
        <>
          <button type="button" className="btn btn--secondary" onClick={onClose} disabled={saving}>{t('cancel')}</button>
          {hasNext && (
            <button type="button" className="btn btn--secondary" onClick={() => submit(true)} disabled={saving}>
              {isAr ? 'حفظ والتالي' : 'Save & next'}
            </button>
          )}
          <button type="submit" form="polishing-form" className="btn btn--primary" aria-busy={saving} disabled={saving}>
            <Save size={18} aria-hidden="true" />
            {t('save')}
          </button>
        </>
      }
    >
      <form id="polishing-form" onSubmit={(e) => { e.preventDefault(); submit(false); }} className="stack-sm">
        <Field
          label={isAr ? 'الانجاز اليومي' : 'Daily achievement'}
          htmlFor="pol-daily"
          hint={isAr ? 'ما تم تنفيذه على النزلة اليوم وما أُنجز منه.' : 'What was done on this downspout today and how much was achieved.'}
        >
          <textarea id="pol-daily" className="textarea" rows={4} maxLength={MAX_TEXT} value={form.polish_daily} onChange={set('polish_daily')} />
        </Field>
        <Field label={isAr ? 'ملاحظات' : 'Notes'} htmlFor="pol-notes">
          <textarea id="pol-notes" className="textarea" rows={3} maxLength={MAX_TEXT} value={form.polish_notes} onChange={set('polish_notes')} />
        </Field>
        <div className="alert">
          <span className="fw-bold">{isAr ? 'آخر تحديث' : 'Last update'}:</span>
          {stamp
            ? <span><span className="num">{stamp.day} {stamp.time}</span>{item.polish_updated_by && <> · {item.polish_updated_by}</>}</span>
            : <span className="muted">{isAr ? 'لا يوجد تسجيل بعد' : 'No entry yet'}</span>}
        </div>
        <p className="muted text-xs">{isAr ? 'اترك الحقلين فارغين لإلغاء تسجيل هذه النزلة.' : 'Leave both fields empty to clear this downspout.'}</p>
      </form>
    </Modal>
  );
}

// ── PDF ───────────────────────────────────────────────────────────────────

/** Text with its line breaks kept; esc() escapes everything else. */
const multiline = (value) => (value ? h.raw(esc(value).replace(/\n/g, '<br>')) : '-');

function buildPolishingReport({ list, zoneFilter, lang }) {
  const isAr = lang === 'ar';
  const zones = ZONES.map(z => ({ zone: z, items: list.filter(n => n.zone === z) })).filter(g => g.items.length);
  const entered = list.filter(hasEntry).length;

  const columns = [
    { label: isAr ? 'النزلة' : 'Code', align: 'center', width: '14mm' },
    { label: isAr ? 'الانجاز اليومي' : 'Daily achievement' },
    { label: isAr ? 'ملاحظات' : 'Notes', width: '48mm' },
    { label: isAr ? 'آخر تحديث' : 'Last update', align: 'center', width: '26mm' },
  ];

  const sections = zones.map((g, i) => h.section(
    zoneLabel(g.zone, isAr),
    h.table({
      columns,
      compact: true,
      rows: g.items.map(n => {
        const s = stampOf(n, lang);
        return {
          cls: isToday(n) ? 'done' : '',
          cells: [
            { v: n.code, strong: true },
            multiline(n.polish_daily),
            multiline(n.polish_notes),
            { v: s ? `${s.day} ${s.time}` : '-', tone: 'muted' },
          ],
        };
      }),
    }),
    {
      index: i + 1,
      note: `${g.items.length} ${isAr ? 'نزلة' : 'downspouts'} · ${num(countToday(g.items))} ${isAr ? 'محدّثة اليوم' : 'updated today'}`,
    }
  )).map(String).join('');

  return buildReport({
    lang,
    orientation: 'portrait',
    title: isAr ? 'تقرير متابعة أعمال الجلي' : 'Polishing Follow-up Report',
    subtitle: zoneFilter ? zoneLabel(zoneFilter, isAr) : (isAr ? 'جميع الزونات' : 'All zones'),
    code: docCode('PLS'),
    meta: [
      { label: isAr ? 'عدد النزلات' : 'Downspouts', value: num(list.length) },
      { label: isAr ? 'فيها تسجيل' : 'With an entry', value: num(entered) },
      { label: isAr ? 'محدّثة اليوم' : 'Updated today', value: num(countToday(list)) },
      { label: isAr ? 'بلا تسجيل' : 'No entry', value: num(list.length - entered) },
    ],
    body: sections,
  });
}
