import { useEffect, useMemo, useRef, useState } from 'react';
import {
  Search, Printer, Pencil, Save, SearchX, ListChecks, CalendarCheck, CircleDashed, Gauge,
  Camera, ImagePlus, X, Loader2,
} from 'lucide-react';
import { num, isoDay, isoToDmy, time as fmtTime } from '../utils/format';
import { buildReport, openReport, h, docCode, esc } from '../utils/report';
import { canEdit } from '../navigation';
import { MAX_PHOTOS } from '../utils/handover';
import { preparePhoto, blobToDataUrl } from '../utils/handoverImages';
import { toast } from '../utils/toast';
import useMediaQuery, { WIDE } from '../hooks/useMediaQuery';
import { StatCard, EmptyState, Chips, Segmented, Modal, Field, LoadingBlock, ProgressBar } from './ui';
import { PhotoThumbs } from './handover/NoteCard';

const ZONES = ['Zone A', 'Zone B', 'Zone C'];
const MAX_TEXT = 1000;
const QUICK_PERCENT = [0, 25, 50, 75, 100];

const zoneLabel = (zone, isAr) => (isAr ? zone.replace('Zone', 'زون') : zone);

const photosOf = (n) => (Array.isArray(n.polish_photos) ? n.polish_photos : []);
/** The achievement percentage, or null when none was entered. */
const percentOf = (n) => (n.polish_percent === null || n.polish_percent === undefined ? null : Number(n.polish_percent));
const hasEntry = (n) => Boolean(
  (n.polish_daily || '').trim() || (n.polish_notes || '').trim() || percentOf(n) !== null || photosOf(n).length);
const isToday = (n) => Boolean(n.polish_updated_at) && isoDay(n.polish_updated_at) === isoDay();
/** Average over every downspout of the list; one without a percentage counts as 0. */
const average = (items) => (items.length ? Math.round(items.reduce((s, n) => s + (percentOf(n) ?? 0), 0) / items.length) : 0);
const countToday = (items) => items.filter(isToday).length;

/** "29/07/2026" and "08:44" of the last update, or null when there is none. */
const stampOf = (n, lang) => {
  if (!n.polish_updated_at) return null;
  const d = new Date(n.polish_updated_at);
  if (Number.isNaN(d.getTime())) return null;
  return { day: isoToDmy(isoDay(d)), time: fmtTime(d, lang) };
};

/**
 * Polishing follow-up (متابعة أعمال الجلي): one line per downspout of zones
 * A, B and C with the achievement percentage, what was achieved today, notes,
 * photos, and when it was last updated. The same list gives the short PDF report.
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
      <section className="stat-grid stat-grid--4" aria-label={isAr ? 'ملخص متابعة الجلي' : 'Polishing summary'}>
        <StatCard label={t('statsShowing')} value={num(filtered.length)} icon={ListChecks} />
        <StatCard label={isAr ? 'محدّثة اليوم' : 'Updated today'} value={num(countToday(filtered))} icon={CalendarCheck} tone="accent" />
        <StatCard label={isAr ? 'بلا تسجيل' : 'No entry'} value={num(filtered.length - entered)} icon={CircleDashed} tone="warn" />
        <StatCard label={isAr ? 'متوسط الانجاز' : 'Average progress'} value={`${num(average(filtered))}%`} icon={Gauge} tone="accent" />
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
      {' · '}{isAr ? 'الانجاز' : 'progress'} <strong className="num text-accent">{average(items)}%</strong>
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

/** The percentage as a figure over a thin bar; a dash when none was entered. */
function Percent({ n, isAr }) {
  const value = percentOf(n);
  if (value === null) return <span className="muted">-</span>;
  return (
    <span className="pol-percent">
      <span className="num pol-percent-figure">{value}%</span>
      <ProgressBar value={value} thin label={`${n.code} ${isAr ? 'نسبة الانجاز' : 'progress'}`} />
    </span>
  );
}

/** Phones: one card per zone, one line per downspout. */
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
          const main = (
            <>
              <span className="pol-item-top">
                <span className="pol-code num">{n.code}</span>
                {isToday(n) && <span className="badge badge--success">{isAr ? 'اليوم' : 'Today'}</span>}
                <span className="pol-item-stamp"><Stamp n={n} lang={lang} /></span>
              </span>
              {percentOf(n) !== null && (
                <span className="pol-field">
                  <span className="pol-label">{isAr ? 'نسبة الانجاز' : 'Progress'}</span>
                  <Percent n={n} isAr={isAr} />
                </span>
              )}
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
            <li key={n.id} className="pol-item">
              {editable ? (
                <button type="button" className="pol-item-main" onClick={() => onEdit(n.id)}
                  aria-label={`${n.code}. ${isAr ? 'اضغط للتعديل' : 'Tap to edit'}`}>
                  {main}
                </button>
              ) : (
                <div className="pol-item-main">{main}</div>
              )}
              <PolishPhotos n={n} isAr={isAr} />
            </li>
          );
        })}
      </ul>
    </section>
  );
}

/** Thumbnails that open the full photo; nothing when the downspout has none. */
function PolishPhotos({ n, isAr }) {
  const photos = photosOf(n);
  if (!photos.length) return null;
  return (
    <div className="pol-photos">
      <PhotoThumbs photos={photos} isAr={isAr} label={n.code} />
    </div>
  );
}

/** Wide screens: one register, zone by zone. */
function PolishingTable({ groups, lang, editable, onEdit, onPrintZone }) {
  const isAr = lang === 'ar';
  const cols = editable ? 7 : 6;
  return (
    <section className="card">
      <div className="table-wrap">
        <table className="dt dt--dense pol-table">
          <thead>
            <tr>
              <th>{isAr ? 'النزلة' : 'Downspout'}</th>
              <th className="c-center">{isAr ? 'نسبة الانجاز' : 'Progress'}</th>
              <th>{isAr ? 'الانجاز اليومي' : 'Daily achievement'}</th>
              <th>{isAr ? 'ملاحظات' : 'Notes'}</th>
              <th>{isAr ? 'الصور' : 'Photos'}</th>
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
          <td className="c-center pol-col-percent"><Percent n={n} isAr={isAr} /></td>
          <td className="pol-col-text"><Text value={n.polish_daily} /></td>
          <td className="pol-col-text"><Text value={n.polish_notes} /></td>
          <td className="pol-col-photos">{photosOf(n).length ? <PolishPhotos n={n} isAr={isAr} /> : <span className="muted">-</span>}</td>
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
  const [saving, setSaving] = useState(false);
  if (!item) return null;

  const submit = async (form, goNext) => {
    setSaving(true);
    try {
      await onSave(item.id, form, goNext);
    } catch {
      // App shows the error toast; keep the sheet open so nothing is lost.
    } finally {
      setSaving(false);
    }
  };

  return (
    <Modal
      open
      onClose={saving ? undefined : onClose}
      title={`${isAr ? 'متابعة الجلي' : 'Polishing'} ${item.code}`}
      description={zoneLabel(item.zone, isAr)}
      size="lg"
      closeLabel={isAr ? 'إغلاق' : 'Close'}
      footer={
        <>
          <button type="button" className="btn btn--secondary" onClick={onClose} disabled={saving}>{t('cancel')}</button>
          {hasNext && (
            <button type="submit" form="polishing-form" data-next="1" className="btn btn--secondary" disabled={saving}>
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
      {/* Keyed by downspout: opening another one starts from its own saved values. */}
      <PolishingForm key={item.id} item={item} lang={lang} onSubmit={submit} />
    </Modal>
  );
}

let photoKey = 0;
const nextKey = () => `pp${(photoKey += 1)}`;

function PolishingForm({ item, lang, onSubmit }) {
  const isAr = lang === 'ar';
  const [daily, setDaily] = useState(item.polish_daily || '');
  const [notes, setNotes] = useState(item.polish_notes || '');
  const [percent, setPercent] = useState(percentOf(item) === null ? '' : String(percentOf(item)));
  const [photos, setPhotos] = useState(() => photosOf(item).map(p => ({ key: nextKey(), kind: 'existing', path: p.path, preview: p.thumb || p.url })));
  const [processing, setProcessing] = useState(0);
  const [error, setError] = useState('');

  const cameraRef = useRef(null);
  const galleryRef = useRef(null);
  const photosRef = useRef(photos);
  useEffect(() => { photosRef.current = photos; });
  // Free the preview images when the sheet closes or moves to another downspout.
  useEffect(() => () => {
    photosRef.current.forEach(p => p.kind === 'new' && URL.revokeObjectURL(p.preview));
  }, []);

  const slots = MAX_PHOTOS - photos.length - processing;
  const stamp = stampOf(item, lang);

  const addFiles = async (fileList) => {
    const files = [...(fileList || [])].filter(f => f.type.startsWith('image/') || f.type === '');
    if (files.length === 0) return;
    if (slots <= 0) {
      toast.error(isAr ? `الحد الأقصى ${MAX_PHOTOS} صور للنزلة.` : `Up to ${MAX_PHOTOS} photos per downspout.`);
      return;
    }
    const take = files.slice(0, slots);
    if (files.length > take.length) {
      toast.info(isAr ? `أُخذت أول ${take.length} صور فقط، الحد ${MAX_PHOTOS} للنزلة.` : `Only the first ${take.length} were added (max ${MAX_PHOTOS}).`);
    }
    setProcessing(n => n + take.length);
    for (const file of take) {
      try {
        const { full, thumb } = await preparePhoto(file);
        setPhotos(prev => [...prev, { key: nextKey(), kind: 'new', full, thumb, preview: URL.createObjectURL(thumb) }]);
      } catch {
        toast.error(isAr ? 'تعذر قراءة إحدى الصور. جرّب صورة أخرى أو التقطها من جديد.' : 'Could not read one photo. Try another one.');
      } finally {
        setProcessing(n => n - 1);
      }
    }
  };

  const onPick = (event) => {
    addFiles(event.target.files);
    event.target.value = '';
  };

  const removePhoto = (key) => setPhotos(prev => {
    const target = prev.find(p => p.key === key);
    if (target?.kind === 'new') URL.revokeObjectURL(target.preview);
    return prev.filter(p => p.key !== key);
  });

  const submit = async (event) => {
    event.preventDefault();
    const goNext = event.nativeEvent.submitter?.dataset?.next === '1';
    if (processing > 0) {
      toast.info(isAr ? 'انتظر حتى تجهز الصور ثم احفظ.' : 'Wait for the photos to finish, then save.');
      return;
    }
    const trimmed = percent.trim();
    if (trimmed !== '' && !(/^\d{1,3}$/.test(trimmed) && Number(trimmed) <= 100)) {
      setError(isAr ? 'اكتب نسبة صحيحة من 0 إلى 100.' : 'Enter a whole number from 0 to 100.');
      return;
    }
    setError('');
    const added = photos.filter(p => p.kind === 'new');
    await onSubmit({
      polish_daily: daily,
      polish_notes: notes,
      polish_percent: trimmed === '' ? null : Number(trimmed),
      keep: photos.filter(p => p.kind === 'existing').map(p => p.path),
      photos: await Promise.all(added.map(async p => ({ full: await blobToDataUrl(p.full), thumb: await blobToDataUrl(p.thumb) }))),
    }, goNext);
  };

  return (
    <form id="polishing-form" onSubmit={submit} className="stack-sm" noValidate>
      <Field
        label={isAr ? 'نسبة الانجاز %' : 'Progress %'}
        htmlFor="pol-percent"
        error={error}
        hint={isAr ? 'اتركها فارغة إذا لا تريد تسجيل نسبة.' : 'Leave empty to record no percentage.'}
      >
        <input
          id="pol-percent"
          className="input input--num"
          type="number"
          inputMode="numeric"
          min="0"
          max="100"
          step="1"
          value={percent}
          onChange={(e) => { setPercent(e.target.value); setError(''); }}
          aria-invalid={Boolean(error)}
        />
      </Field>
      <Chips
        label={isAr ? 'قيم سريعة' : 'Quick values'}
        value={percent.trim() === '' ? null : Number(percent)}
        onChange={(v) => { setPercent(String(v)); setError(''); }}
        options={QUICK_PERCENT.map(v => ({ value: v, label: `${v}%` }))}
      />

      <Field
        label={isAr ? 'الانجاز اليومي' : 'Daily achievement'}
        htmlFor="pol-daily"
        hint={isAr ? 'ما تم تنفيذه على النزلة اليوم وما أُنجز منه.' : 'What was done on this downspout today and how much was achieved.'}
      >
        <textarea id="pol-daily" className="textarea" rows={4} maxLength={MAX_TEXT} value={daily} onChange={(e) => setDaily(e.target.value)} />
      </Field>
      <Field label={isAr ? 'ملاحظات' : 'Notes'} htmlFor="pol-notes">
        <textarea id="pol-notes" className="textarea" rows={3} maxLength={MAX_TEXT} value={notes} onChange={(e) => setNotes(e.target.value)} />
      </Field>

      <fieldset className="form-section">
        <legend className="field-label">
          {isAr ? 'الصور' : 'Photos'} <span className="muted num">({photos.length + processing} / {MAX_PHOTOS})</span>
        </legend>
        <div className="ho-photo-actions">
          <button type="button" className="btn btn--secondary" onClick={() => cameraRef.current?.click()} disabled={slots <= 0}>
            <Camera size={18} aria-hidden="true" />
            {isAr ? 'التقاط صورة' : 'Take photo'}
          </button>
          <button type="button" className="btn btn--secondary" onClick={() => galleryRef.current?.click()} disabled={slots <= 0}>
            <ImagePlus size={18} aria-hidden="true" />
            {isAr ? 'من المعرض' : 'From gallery'}
          </button>
        </div>
        <input ref={cameraRef} type="file" accept="image/*" capture="environment" onChange={onPick} hidden />
        <input ref={galleryRef} type="file" accept="image/*" multiple onChange={onPick} hidden />

        {(photos.length > 0 || processing > 0) && (
          <ul className="ho-photos ho-photos--edit" aria-label={isAr ? 'الصور المختارة' : 'Selected photos'}>
            {photos.map((p, i) => (
              <li key={p.key} className="ho-photo">
                {p.preview ? <img src={p.preview} alt={`${isAr ? 'صورة' : 'Photo'} ${i + 1}`} /> : null}
                <button
                  type="button"
                  className="ho-photo-remove"
                  onClick={() => removePhoto(p.key)}
                  aria-label={`${isAr ? 'إزالة الصورة' : 'Remove photo'} ${i + 1}`}
                >
                  <X size={16} aria-hidden="true" />
                </button>
              </li>
            ))}
            {Array.from({ length: processing }, (_, i) => (
              <li key={`busy-${i}`} className="ho-photo ho-photo--busy" role="status">
                <Loader2 size={20} className="ho-spin" aria-hidden="true" />
                <span className="sr-only">{isAr ? 'جارٍ تجهيز الصورة' : 'Preparing photo'}</span>
              </li>
            ))}
          </ul>
        )}
      </fieldset>

      <div className="alert">
        <span className="fw-bold">{isAr ? 'آخر تحديث' : 'Last update'}:</span>
        {stamp
          ? <span><span className="num">{stamp.day} {stamp.time}</span>{item.polish_updated_by && <> · {item.polish_updated_by}</>}</span>
          : <span className="muted">{isAr ? 'لا يوجد تسجيل بعد' : 'No entry yet'}</span>}
      </div>
      <p className="muted text-xs">{isAr ? 'اترك كل الحقول فارغة وبدون صور لإلغاء تسجيل هذه النزلة.' : 'Leave every field empty and remove the photos to clear this downspout.'}</p>
    </form>
  );
}

// ── PDF ───────────────────────────────────────────────────────────────────

/** Text with its line breaks kept; esc() escapes everything else. */
const multiline = (value) => esc(value).replace(/\n/g, '<br>');

/** The daily text with the downspout's small photos under it. */
const dailyCell = (n) => {
  const photos = photosOf(n).filter(p => p.thumb || p.url);
  const text = (n.polish_daily || '').trim() ? multiline(n.polish_daily) : '-';
  if (!photos.length) return h.raw(text);
  const images = photos.map(p =>
    `<img src="${esc(p.thumb || p.url)}" alt="" style="width:16mm;height:16mm;object-fit:cover;border:1px solid #d4d4d8;margin:1.2mm 1.2mm 0 0;vertical-align:top">`).join('');
  return h.raw(`${text}<div>${images}</div>`);
};

function buildPolishingReport({ list, zoneFilter, lang }) {
  const isAr = lang === 'ar';
  const zones = ZONES.map(z => ({ zone: z, items: list.filter(n => n.zone === z) })).filter(g => g.items.length);
  const entered = list.filter(hasEntry).length;

  const columns = [
    { label: isAr ? 'النزلة' : 'Code', align: 'center', width: '13mm' },
    { label: isAr ? 'النسبة' : 'Progress', align: 'center', width: '13mm' },
    { label: isAr ? 'الانجاز اليومي' : 'Daily achievement' },
    { label: isAr ? 'ملاحظات' : 'Notes', width: '40mm' },
    { label: isAr ? 'آخر تحديث' : 'Last update', align: 'center', width: '24mm' },
  ];

  const sections = zones.map((g, i) => h.section(
    zoneLabel(g.zone, isAr),
    h.table({
      columns,
      compact: true,
      rows: g.items.map(n => {
        const s = stampOf(n, lang);
        const p = percentOf(n);
        return {
          cls: isToday(n) ? 'done' : '',
          cells: [
            { v: n.code, strong: true },
            { v: p === null ? '-' : `${p}%`, strong: true },
            dailyCell(n),
            (n.polish_notes || '').trim() ? h.raw(multiline(n.polish_notes)) : '-',
            { v: s ? `${s.day} ${s.time}` : '-', tone: 'muted' },
          ],
        };
      }),
    }),
    {
      index: i + 1,
      note: `${g.items.length} ${isAr ? 'نزلة' : 'downspouts'} · ${num(countToday(g.items))} ${isAr ? 'محدّثة اليوم' : 'updated today'} · ${isAr ? 'الانجاز' : 'progress'} ${average(g.items)}%`,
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
      { label: isAr ? 'متوسط الانجاز' : 'Average progress', value: `${average(list)}%` },
    ],
    body: sections,
  });
}
