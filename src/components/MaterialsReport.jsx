import { useMemo, useState } from 'react';
import { Layers, CheckCircle2, AlertCircle, Save, Printer, Pencil } from 'lucide-react';
import { num } from '../utils/format';
import { buildReport, openReport, h, docCode } from '../utils/report';
import { canEdit } from '../navigation';
import { StatCard, Modal, Field, Chips } from './ui';
import useMediaQuery, { WIDE } from '../hooks/useMediaQuery';

const ZONES = ['Zone A', 'Zone B', 'Zone C'];
const PALLET = 198; // pieces per pallet (سكيبة)

const zoneLabel = (zone, isAr) => (isAr ? zone.replace('Zone', 'المنطقة') : zone);
const palletText = (total, isAr) => (isAr
  ? `${num(Math.floor(total / PALLET))} سكيبة · ${num(total % PALLET)} فرط`
  : `${num(Math.floor(total / PALLET))} pallets · ${num(total % PALLET)} loose`);
const isSettled = (s) => Boolean(s) && (s.includes('مكتمل') || s.includes('Completed') || s.includes('مستقر'));
const isSkylight = (name) => String(name || '').includes('السكاي لايت');
const isTriangleReplacement = (name) => String(name || '').includes('استبدال رؤوس المثلثات');
const isScattered = (name) => ['تطبيق المتفرقات', 'تطبيك النزلات'].includes(String(name || '').trim());

/** A zone total split over its downspouts: equal shares, the remainder one piece each from the first. */
const share = (total, count, index) => (count ? Math.floor(total / count) + (index < total % count ? 1 : 0) : 0);

const SOURCES = [
  { key: 'sky', ar: 'السكاي لايت', en: 'Skylight' },
  { key: 'tri', ar: 'رؤوس المثلثات', en: 'Triangle heads' },
  { key: 'sc', ar: 'تطبيق المتفرقات', en: 'Scattered application' },
];

/**
 * Per-downspout detail of each zone: skylight pieces stored on the downspout,
 * the zone's triangle-head replacement divided equally, and the scattered
 * application from the downspouts log.
 */
function buildDetail(list, nazalat) {
  return ZONES.map(zone => {
    const units = nazalat.filter(n => n.zone === zone)
      .sort((a, b) => (Number(a.serial_number) || 0) - (Number(b.serial_number) || 0));
    if (!units.length) return null;
    const row = (test) => list.find(i => i.zone === zone && test(i.task_name)) || {};
    const tri = row(isTriangleReplacement);
    const rows = units.map((n, i) => {
      const r = {
        id: n.id, code: n.code,
        skyW: Number(n.skylight_white) || 0, skyB: Number(n.skylight_brown) || 0,
        triW: share(tri.white_qty || 0, units.length, i), triB: share(tri.brown_qty || 0, units.length, i),
        scW: Number(n.white_applied) || 0, scB: Number(n.brown_applied) || 0,
      };
      r.total = r.skyW + r.skyB + r.triW + r.triB + r.scW + r.scB;
      return r;
    });
    const sum = (key) => rows.reduce((s, r) => s + r[key], 0);
    const totals = Object.fromEntries(['skyW', 'skyB', 'triW', 'triB', 'scW', 'scB', 'total'].map(k => [k, sum(k)]));
    const recorded = (test) => { const r = row(test); return (r.white_qty || 0) + (r.brown_qty || 0); };
    return {
      zone, rows, totals,
      perUnit: { w: (tri.white_qty || 0) / units.length, b: (tri.brown_qty || 0) / units.length },
      // Where the downspouts do not add up to what the distribution table holds.
      gaps: [
        { label: SOURCES[0], rows: totals.skyW + totals.skyB, recorded: recorded(isSkylight) },
        { label: SOURCES[2], rows: totals.scW + totals.scB, recorded: recorded(isScattered) },
      ].filter(g => g.rows !== g.recorded),
    };
  }).filter(Boolean);
}

const rowTotal = (i) => (i.white_qty !== null || i.brown_qty !== null ? (i.white_qty || 0) + (i.brown_qty || 0) : null);

export default function MaterialsReport({ marble, nazalat, user, onUpdateMarbleStatus, t, lang, translateText }) {
  const isAr = lang === 'ar';
  const editable = canEdit(user);
  const tr = (x) => translateText(x, lang);
  const list = useMemo(() => (Array.isArray(marble) ? marble : []), [marble]);
  const [editing, setEditing] = useState(null);

  const totals = useMemo(() => {
    const white = list.reduce((s, i) => s + (i.white_qty || 0), 0);
    const brown = list.reduce((s, i) => s + (i.brown_qty || 0), 0);
    return { white, brown, all: white + brown };
  }, [list]);

  const zones = useMemo(() => ZONES.map(z => {
    const items = list.filter(i => i.zone === z);
    const white = items.reduce((s, i) => s + (i.white_qty || 0), 0);
    const brown = items.reduce((s, i) => s + (i.brown_qty || 0), 0);
    return { zone: z, items, white, brown };
  }).filter(g => g.items.length), [list]);

  const statusSuggestions = useMemo(() => [...new Set(list.map(i => i.status).filter(Boolean))], [list]);

  const print = () => openReport(buildMarbleReport({ zones, totals, lang, tr }), {
    title: isAr ? 'تقرير توزيع المرمر' : 'Marble distribution report',
  });

  return (
    <div className="stack">
      <section className="stat-grid" aria-label={isAr ? 'ملخص المرمر' : 'Marble summary'}>
        <StatCard className="stat--span2" label={t('marbleTotalTitle')} value={num(totals.all)} unit={isAr ? 'قطعة' : 'pcs'} icon={Layers} tone="accent" meta={palletText(totals.all, isAr)} />
        <StatCard label={t('marbleWhiteTitle')} value={num(totals.white)} icon={Layers} meta={palletText(totals.white, isAr)} />
        <StatCard label={t('marbleBrownTitle')} value={num(totals.brown)} icon={Layers} tone="warn" meta={palletText(totals.brown, isAr)} />
      </section>

      <section className="card">
        <div className="card-header card-header--divided">
          <div>
            <h2 className="card-title">{t('tableMaterialsTitle')}</h2>
            <p className="card-subtitle">
              {editable
                ? (isAr ? 'اضغط "تعديل" لتحديث الكميات والموقف الميداني.' : 'Use "Edit" to update quantities and field status.')
                : (isAr ? `كل سكيبة ${PALLET} قطعة.` : `${PALLET} pieces per pallet.`)}
            </p>
          </div>
          <button type="button" className="btn btn--secondary" onClick={print}>
            <Printer size={18} aria-hidden="true" />
            {isAr ? 'تقرير PDF' : 'PDF report'}
          </button>
        </div>

        <div className="table-wrap">
          <table className="dt dt--stack dt--stack3">
            <thead>
              <tr>
                <th>{t('colTaskNature')}</th>
                <th className="c-num">{t('colWhiteQty')}</th>
                <th className="c-num">{t('colBrownQty')}</th>
                <th className="c-num">{t('colTotal')}</th>
                <th>{t('colFieldStatus')}</th>
                {editable && <th className="c-actions"><span className="sr-only">{isAr ? 'إجراءات' : 'Actions'}</span></th>}
              </tr>
            </thead>
            <tbody>
              {zones.map(g => (
                <ZoneBlock key={g.zone} group={g} isAr={isAr} t={t} tr={tr} editable={editable} onEdit={setEditing} />
              ))}
            </tbody>
            <tfoot>
              <tr>
                <td className="c-full">{t('grandTotalCumulative')}</td>
                <td className="c-num" data-label={isAr ? 'أبيض' : 'White'}><span className="num">{num(totals.white)}</span></td>
                <td className="c-num" data-label={isAr ? 'جوزي' : 'Walnut'}><span className="num">{num(totals.brown)}</span></td>
                <td className="c-num" data-label={isAr ? 'المجموع' : 'Total'}><span className="num text-accent">{num(totals.all)}</span></td>
                <td className="c-hide-sm" colSpan={editable ? 2 : 1} />
              </tr>
            </tfoot>
          </table>
        </div>
      </section>

      <MarbleEditSheet
        item={editing}
        lang={lang}
        t={t}
        tr={tr}
        suggestions={statusSuggestions}
        onClose={() => setEditing(null)}
        onSave={async (id, status, white, brown) => {
          await onUpdateMarbleStatus(id, status, white, brown);
          setEditing(null);
        }}
      />

      <DownspoutDetail list={list} nazalat={nazalat} isAr={isAr} lang={lang} />
    </div>
  );
}

const fmtShare = (v) => num(v, { decimals: Number.isInteger(v) ? 0 : 1 });

/** Colour of each source, used for its columns, chips and the mix bar. */
const TONE = { sky: 'sky', tri: 'tri', sc: 'sc' };

/** A count; zero reads as a faint dash so the real figures stand out. */
const Qty = ({ v }) => (v ? <span className="num">{num(v)}</span> : <span className="mr-zero" aria-label="0">–</span>);

/** White / walnut dot used instead of repeating the colour names. */
const Dot = ({ colour, label }) => (
  <span className={`mr-dot mr-dot--${colour}`} role="img" aria-label={label} title={label} />
);

/** Share of each source in a downspout's total, as one thin bar. */
function MixBar({ r }) {
  if (!r.total) return null;
  const parts = [['sky', r.skyW + r.skyB], ['tri', r.triW + r.triB], ['sc', r.scW + r.scB]];
  return (
    <span className="mr-mix" aria-hidden="true">
      {parts.map(([k, v]) => v > 0 && <span key={k} className={`mr-mix-${k}`} style={{ flexGrow: v }} />)}
    </span>
  );
}

function DownspoutDetail({ list, nazalat, isAr, lang }) {
  const wide = useMediaQuery(WIDE);
  const [zone, setZone] = useState('all');
  const detail = useMemo(() => buildDetail(list, Array.isArray(nazalat) ? nazalat : []), [list, nazalat]);
  if (!detail.length) return null;
  const shown = detail.filter(g => zone === 'all' || g.zone === zone);
  const print = () => openReport(buildDetailReport({ groups: shown, zone, lang }), {
    title: isAr ? 'التوزيع التفصيلي لكل نزلة' : 'Per-downspout distribution',
    orientation: 'portrait',
  });

  return (
    <section className="card mr-detail-card" aria-labelledby="mr-detail-title">
      <div className="card-header card-header--divided">
        <div>
          <h2 className="card-title" id="mr-detail-title">{isAr ? 'التوزيع التفصيلي لكل نزلة' : 'Per-downspout distribution'}</h2>
          <p className="card-subtitle">{isAr ? 'من أين جاءت قطع كل نزلة، بثلاثة ألوان.' : 'Where each downspout\'s pieces came from, in three colours.'}</p>
        </div>
        <button type="button" className="btn btn--secondary" onClick={print}>
          <Printer size={18} aria-hidden="true" />
          {isAr ? 'تقرير PDF' : 'PDF report'}
        </button>
      </div>
      <div className="card-body stack-sm">
        <ul className="mr-legend" aria-label={isAr ? 'دليل الألوان' : 'Colour key'}>
          {SOURCES.map(src => (
            <li key={src.key} className={`mr-legend-item mr-tone-${TONE[src.key]}`}>
              <span className="mr-legend-swatch" aria-hidden="true" />
              <span className="mr-legend-name">{isAr ? src.ar : src.en}</span>
              <span className="mr-legend-note">
                {src.key === 'sky' && (isAr ? 'مسجل لكل نزلة' : 'recorded per downspout')}
                {src.key === 'tri' && (isAr ? 'حصة متساوية من مجموع الزون' : 'equal share of the zone total')}
                {src.key === 'sc' && (isAr ? 'من سجل النزلات' : 'from the downspouts log')}
              </span>
            </li>
          ))}
          <li className="mr-legend-item mr-legend-colours">
            <Dot colour="white" label={isAr ? 'أبيض' : 'White'} /> {isAr ? 'أبيض' : 'White'}
            <Dot colour="brown" label={isAr ? 'جوزي' : 'Walnut'} /> {isAr ? 'جوزي' : 'Walnut'}
          </li>
        </ul>
        <Chips
          label={isAr ? 'تصفية حسب المنطقة' : 'Filter by zone'}
          value={zone}
          onChange={setZone}
          options={[
            { value: 'all', label: isAr ? 'كل المناطق' : 'All zones' },
            ...detail.map(g => ({ value: g.zone, label: zoneLabel(g.zone, isAr), count: g.rows.length })),
          ]}
        />
      </div>

      {shown.map(g => (
        <div key={g.zone} className="mr-zone">
          <ZoneSummary group={g} isAr={isAr} />
          {wide ? <DetailTable group={g} isAr={isAr} /> : <DetailCards group={g} isAr={isAr} />}
        </div>
      ))}
    </section>
  );
}

/** Zone heading with one coloured tile per source and the zone total. */
function ZoneSummary({ group, isAr }) {
  const t = group.totals;
  const tiles = [
    ['sky', t.skyW, t.skyB],
    ['tri', t.triW, t.triB],
    ['sc', t.scW, t.scB],
  ];
  return (
    <div className="mr-zone-head">
      <div className="mr-zone-title">
        <h3>{zoneLabel(group.zone, isAr)}</h3>
        <span className="muted text-sm"><span className="num">{group.rows.length}</span> {isAr ? 'نزلة' : 'downspouts'}</span>
        <span className="mr-zone-total"><span className="num">{num(t.total)}</span> {isAr ? 'قطعة' : 'pcs'}</span>
      </div>
      <div className="mr-tiles">
        {tiles.map(([k, w, b]) => {
          const src = SOURCES.find(s => s.key === k);
          return (
            <div key={k} className={`mr-tile mr-tone-${TONE[k]}`}>
              <span className="mr-tile-name">{isAr ? src.ar : src.en}</span>
              <span className="mr-tile-value num">{num(w + b)}</span>
              <span className="mr-tile-split">
                <Dot colour="white" label={isAr ? 'أبيض' : 'White'} /><span className="num">{num(w)}</span>
                <Dot colour="brown" label={isAr ? 'جوزي' : 'Walnut'} /><span className="num">{num(b)}</span>
              </span>
              {k === 'tri' && (
                <span className="mr-tile-note">
                  {isAr ? 'لكل نزلة' : 'per downspout'} <span className="num">{fmtShare(group.perUnit.w)}</span> / <span className="num">{fmtShare(group.perUnit.b)}</span>
                </span>
              )}
            </div>
          );
        })}
      </div>
      {group.gaps.map(gap => (
        <div key={gap.label.key} className="mr-gap" role="note">
          <AlertCircle size={14} aria-hidden="true" />
          {isAr
            ? `${gap.label.ar}: مجموع النزلات ${num(gap.rows)} والمسجل في جدول التوزيع ${num(gap.recorded)}`
            : `${gap.label.en}: downspouts add up to ${num(gap.rows)}, the distribution table holds ${num(gap.recorded)}`}
        </div>
      ))}
    </div>
  );
}

/** Wide screens: a table whose column groups carry the source colours. */
function DetailTable({ group, isAr }) {
  const t = group.totals;
  const white = isAr ? 'أبيض' : 'White';
  const brown = isAr ? 'جوزي' : 'Walnut';
  return (
    <div className="table-wrap">
      <table className="dt dt--dense mr-table">
        <thead>
          <tr>
            <th rowSpan={2} className="mr-col-code">{isAr ? 'النزلة' : 'Downspout'}</th>
            {SOURCES.map(src => <th key={src.key} colSpan={2} className={`mr-th-group mr-tone-${TONE[src.key]}`}>{isAr ? src.ar : src.en}</th>)}
            <th rowSpan={2} className="mr-col-total">{isAr ? 'المجموع' : 'Total'}</th>
          </tr>
          <tr>
            {SOURCES.flatMap(src => [
              <th key={`${src.key}w`} className={`mr-th-sub mr-tone-${TONE[src.key]}`}><Dot colour="white" label={white} /></th>,
              <th key={`${src.key}b`} className={`mr-th-sub mr-tone-${TONE[src.key]} mr-edge`}><Dot colour="brown" label={brown} /></th>,
            ])}
          </tr>
        </thead>
        <tbody>
          {group.rows.map(r => (
            <tr key={r.id}>
              <th scope="row" className="mr-col-code"><span className="num">{r.code}</span></th>
              <td className="mr-cell mr-tone-sky"><Qty v={r.skyW} /></td>
              <td className="mr-cell mr-tone-sky mr-edge"><Qty v={r.skyB} /></td>
              <td className="mr-cell mr-tone-tri"><Qty v={r.triW} /></td>
              <td className="mr-cell mr-tone-tri mr-edge"><Qty v={r.triB} /></td>
              <td className="mr-cell mr-tone-sc"><Qty v={r.scW} /></td>
              <td className="mr-cell mr-tone-sc mr-edge"><Qty v={r.scB} /></td>
              <td className="mr-col-total">
                <span className="num">{num(r.total)}</span>
                <MixBar r={r} />
              </td>
            </tr>
          ))}
        </tbody>
        <tfoot>
          <tr>
            <th scope="row" className="mr-col-code">{isAr ? 'المجموع' : 'Total'}</th>
            {['skyW', 'skyB', 'triW', 'triB', 'scW', 'scB'].map((k, i) => (
              <td key={k} className={`mr-cell mr-tone-${['sky', 'sky', 'tri', 'tri', 'sc', 'sc'][i]}${i % 2 ? ' mr-edge' : ''}`}><span className="num">{num(t[k])}</span></td>
            ))}
            <td className="mr-col-total"><span className="num">{num(t.total)}</span></td>
          </tr>
        </tfoot>
      </table>
    </div>
  );
}

/** Phones: one card per downspout, a coloured line per source. */
function DetailCards({ group, isAr }) {
  return (
    <ul className="mr-cards">
      {group.rows.map(r => (
        <li key={r.id} className="mr-card">
          <div className="mr-card-head">
            <span className="mr-card-code num">{r.code}</span>
            <span className="mr-card-total"><span className="num">{num(r.total)}</span> {isAr ? 'قطعة' : 'pcs'}</span>
          </div>
          <MixBar r={r} />
          <dl className="mr-card-lines">
            {[['sky', r.skyW, r.skyB], ['tri', r.triW, r.triB], ['sc', r.scW, r.scB]].map(([k, w, b]) => {
              const src = SOURCES.find(s => s.key === k);
              return (
                <div key={k} className={`mr-card-line mr-tone-${TONE[k]}`}>
                  <dt>{isAr ? src.ar : src.en}</dt>
                  <dd>
                    <Dot colour="white" label={isAr ? 'أبيض' : 'White'} /><Qty v={w} />
                    <Dot colour="brown" label={isAr ? 'جوزي' : 'Walnut'} /><Qty v={b} />
                  </dd>
                </div>
              );
            })}
          </dl>
        </li>
      ))}
    </ul>
  );
}

function ZoneBlock({ group, isAr, t, tr, editable, onEdit }) {
  return (
    <>
      <tr className="group-row">
        <td colSpan={editable ? 6 : 5}>
          <div className="group-row-inner">
            <span>{zoneLabel(group.zone, isAr)}</span>
            <span className="muted">
              {isAr ? 'أبيض' : 'White'} <span className="num">{num(group.white)}</span> · {isAr ? 'جوزي' : 'Walnut'} <span className="num">{num(group.brown)}</span> · {isAr ? 'المجموع' : 'Total'} <span className="num">{num(group.white + group.brown)}</span>
            </span>
          </div>
        </td>
      </tr>
      {group.items.map(item => {
        const total = rowTotal(item);
        const settled = isSettled(item.status);
        return (
          <tr key={item.id}>
            <td className="c-title">{tr(item.task_name)}</td>
            <td className="c-num" data-label={isAr ? 'أبيض' : 'White'}>{item.white_qty !== null ? num(item.white_qty) : '-'}</td>
            <td className="c-num" data-label={isAr ? 'جوزي' : 'Walnut'}>{item.brown_qty !== null ? num(item.brown_qty) : '-'}</td>
            <td className="c-num c-strong" data-label={isAr ? 'المجموع' : 'Total'}>{total !== null ? num(total) : '-'}</td>
            <td className="c-full" data-label={t('colFieldStatus')}>
              <span className={`status-line ${settled ? 'is-ok' : 'is-open'}`}>
                {settled ? <CheckCircle2 size={15} aria-hidden="true" /> : <AlertCircle size={15} aria-hidden="true" />}
                <span>{tr(item.status) || t('notSpecifiedYet')}</span>
              </span>
            </td>
            {editable && (
              <td className="c-actions">
                <button type="button" className="btn btn--ghost btn--sm" onClick={() => onEdit(item)} aria-label={`${isAr ? 'تعديل' : 'Edit'} ${tr(item.task_name)}`}>
                  <Pencil size={15} aria-hidden="true" />
                  {isAr ? 'تعديل' : 'Edit'}
                </button>
              </td>
            )}
          </tr>
        );
      })}
    </>
  );
}

function MarbleEditSheet({ item, lang, t, tr, suggestions, onClose, onSave }) {
  const isAr = lang === 'ar';
  const [white, setWhite] = useState('');
  const [brown, setBrown] = useState('');
  const [status, setStatus] = useState('');
  const [openedFor, setOpenedFor] = useState(null);
  const [saving, setSaving] = useState(false);

  if (item && openedFor !== item.id) {
    setOpenedFor(item.id);
    setWhite(item.white_qty !== null ? String(item.white_qty) : '');
    setBrown(item.brown_qty !== null ? String(item.brown_qty) : '');
    setStatus(item.status || '');
  }
  if (!item) {
    if (openedFor !== null) setOpenedFor(null);
    return null;
  }

  const submit = async (e) => {
    e.preventDefault();
    setSaving(true);
    try {
      await onSave(item.id, status, white === '' ? null : parseInt(white, 10), brown === '' ? null : parseInt(brown, 10));
    } catch {
      // App shows the error; keep the sheet open.
    } finally {
      setSaving(false);
    }
  };

  const total = (parseInt(white, 10) || 0) + (parseInt(brown, 10) || 0);

  return (
    <Modal
      open={Boolean(item)}
      onClose={saving ? undefined : onClose}
      title={tr(item.task_name)}
      description={zoneLabel(item.zone, isAr)}
      closeLabel={isAr ? 'إغلاق' : 'Close'}
      footer={
        <>
          <button type="button" className="btn btn--secondary" onClick={onClose} disabled={saving}>{isAr ? 'إلغاء' : 'Cancel'}</button>
          <button type="submit" form="marble-form" className="btn btn--primary" aria-busy={saving}>
            <Save size={18} aria-hidden="true" />
            {isAr ? 'حفظ' : 'Save'}
          </button>
        </>
      }
    >
      <form id="marble-form" className="stack-sm" onSubmit={submit}>
        <div className="form-grid form-grid--tight">
          <Field label={t('colWhiteQty')} htmlFor="mr-white" hint={isAr ? 'اتركه فارغاً إن لم يُحدد' : 'Leave empty if not set'}>
            <input id="mr-white" className="input input--num" type="number" inputMode="numeric" min="0" value={white} onChange={(e) => setWhite(e.target.value)} data-autofocus />
          </Field>
          <Field label={t('colBrownQty')} htmlFor="mr-brown">
            <input id="mr-brown" className="input input--num" type="number" inputMode="numeric" min="0" value={brown} onChange={(e) => setBrown(e.target.value)} />
          </Field>
        </div>
        <div className="alert">
          <span className="fw-bold">{isAr ? 'المجموع' : 'Total'}:</span>
          <span className="num fw-black">{num(total)}</span>
          <span className="muted">{palletText(total, isAr)}</span>
        </div>
        <Field label={t('colFieldStatus')} htmlFor="mr-status">
          <input id="mr-status" className="input" list="marble-status-options" value={status} onChange={(e) => setStatus(e.target.value)} placeholder={t('enterFieldStatus')} />
          <datalist id="marble-status-options">
            {suggestions.map(s => <option key={s} value={s} />)}
          </datalist>
        </Field>
      </form>
    </Modal>
  );
}

// ── PDF ───────────────────────────────────────────────────────────────────

function buildDetailReport({ groups, zone, lang }) {
  const isAr = lang === 'ar';
  const keys = ['skyW', 'skyB', 'triW', 'triB', 'scW', 'scB'];
  const columns = [
    { label: isAr ? 'النزلة' : 'Code', align: 'center', width: '14mm' },
    ...SOURCES.flatMap(() => [
      { label: isAr ? 'أبيض' : 'White', align: 'center' },
      { label: isAr ? 'جوزي' : 'Walnut', align: 'center' },
    ]),
    { label: isAr ? 'المجموع' : 'Total', align: 'center', width: '18mm' },
  ];
  const headGroups = [{ label: '', span: 1 }, ...SOURCES.map(src => ({ label: isAr ? src.ar : src.en, span: 2 })), { label: '', span: 1 }];
  const grand = Object.fromEntries([...keys, 'total'].map(k => [k, groups.reduce((s, g) => s + g.totals[k], 0)]));

  const dash = (v) => (v ? num(v) : { v: '–', tone: 'muted' });
  const w = isAr ? 'أبيض' : 'white';
  const bn = isAr ? 'جوزي' : 'walnut';
  const sections = groups.map((g, i) => h.section(zoneLabel(g.zone, isAr), h.raw(String(h.kpis([
    { label: isAr ? 'السكاي لايت' : 'Skylight', value: num(g.totals.skyW + g.totals.skyB), sub: `${w} ${num(g.totals.skyW)} · ${bn} ${num(g.totals.skyB)}` },
    { label: isAr ? 'رؤوس المثلثات' : 'Triangle heads', value: num(g.totals.triW + g.totals.triB), sub: `${w} ${num(g.totals.triW)} · ${bn} ${num(g.totals.triB)}` },
    { label: isAr ? 'تطبيق المتفرقات' : 'Scattered', value: num(g.totals.scW + g.totals.scB), sub: `${w} ${num(g.totals.scW)} · ${bn} ${num(g.totals.scB)}` },
    { label: isAr ? 'مجموع المنطقة' : 'Zone total', value: num(g.totals.total), tone: 'success' },
  ])) + String(h.table({
    columns,
    groups: headGroups,
    compact: true,
    rows: g.rows.map(r => [{ v: r.code, strong: true }, ...keys.map(k => dash(r[k])), { v: num(r.total), strong: true }]),
    foot: [{ v: isAr ? 'المجموع' : 'Total', strong: true }, ...keys.map(k => num(g.totals[k])), num(g.totals.total)],
  }))), {
    index: i + 1,
    note: `${g.rows.length} ${isAr ? 'نزلة' : 'downspouts'} · ${isAr ? 'حصة رؤوس المثلثات لكل نزلة' : 'triangle share'} ${fmtShare(g.perUnit.w)} / ${fmtShare(g.perUnit.b)}`,
  })).map(String).join('');

  return buildReport({
    lang,
    title: isAr ? 'التوزيع التفصيلي للمرمر لكل نزلة' : 'Marble Distribution per Downspout',
    subtitle: zone === 'all' ? (isAr ? 'جميع المناطق' : 'All zones') : zoneLabel(zone, isAr),
    code: docCode('MRD'),
    meta: [
      { label: isAr ? 'السكاي لايت' : 'Skylight', value: num(grand.skyW + grand.skyB) },
      { label: isAr ? 'رؤوس المثلثات' : 'Triangle heads', value: num(grand.triW + grand.triB) },
      { label: isAr ? 'تطبيق المتفرقات' : 'Scattered application', value: num(grand.scW + grand.scB) },
      { label: isAr ? 'المجموع' : 'Total', value: num(grand.total) },
    ],
    body: sections,
  });
}

function buildMarbleReport({ zones, totals, lang, tr }) {
  const isAr = lang === 'ar';
  const rows = [];
  zones.forEach(g => {
    rows.push({ group: zoneLabel(g.zone, isAr), note: `${isAr ? 'أبيض' : 'White'} ${num(g.white)} · ${isAr ? 'جوزي' : 'Walnut'} ${num(g.brown)} · ${isAr ? 'المجموع' : 'Total'} ${num(g.white + g.brown)}` });
    g.items.forEach(item => {
      const total = rowTotal(item);
      rows.push([
        { v: tr(item.task_name), strong: true },
        { v: item.white_qty !== null ? num(item.white_qty) : '-', align: 'center' },
        { v: item.brown_qty !== null ? num(item.brown_qty) : '-', align: 'center' },
        { v: total !== null ? num(total) : '-', align: 'center', strong: true },
        { v: tr(item.status) || '-', tone: isSettled(item.status) ? 'success' : undefined },
      ]);
    });
  });

  const body = [
    h.kpis([
      { label: isAr ? 'المرمر الأبيض' : 'White marble', value: `${num(totals.white)}`, sub: palletText(totals.white, isAr) },
      { label: isAr ? 'المرمر الجوزي' : 'Walnut marble', value: `${num(totals.brown)}`, sub: palletText(totals.brown, isAr) },
      { label: isAr ? 'المجموع الكلي' : 'Grand total', value: `${num(totals.all)}`, tone: 'success', sub: palletText(totals.all, isAr) },
    ]),
    h.section(isAr ? 'التوزيع حسب المنطقة وطبيعة العمل' : 'Distribution by zone and task', h.table({
      columns: [
        { label: isAr ? 'طبيعة العمل' : 'Task' },
        { label: isAr ? 'أبيض (قطعة)' : 'White (pcs)', align: 'center', width: '26mm' },
        { label: isAr ? 'جوزي (قطعة)' : 'Walnut (pcs)', align: 'center', width: '26mm' },
        { label: isAr ? 'الإجمالي' : 'Total', align: 'center', width: '24mm' },
        { label: isAr ? 'الموقف الميداني' : 'Field status', width: '50mm' },
      ],
      rows,
      foot: [
        { v: isAr ? 'الإجمالي التراكمي لكل المناطق' : 'Grand total, all zones', strong: true },
        num(totals.white), num(totals.brown), num(totals.all), '',
      ],
    }), { index: 1 }),
  ].map(String).join('');

  return buildReport({
    lang,
    title: isAr ? 'تقرير توزيع قطع المرمر حسب المناطق والألوان' : 'Marble Distribution by Zone and Colour',
    code: docCode('MRB'),
    meta: [
      { label: isAr ? 'المناطق' : 'Zones', value: String(zones.length) },
      { label: isAr ? 'فقرات العمل' : 'Tasks', value: String(zones.reduce((s, g) => s + g.items.length, 0)) },
      { label: isAr ? 'قطع في السكيبة' : 'Pieces per pallet', value: String(PALLET) },
    ],
    body,
  });
}
