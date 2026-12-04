// Table / JSON preview of a record stream.
import { useMemo, useState } from 'react';
import type { Json, Record } from '@hexpipes/engine';
import { CodeBlock } from './CodeBlock';

const MAX_COLUMNS = 8;
const MAX_ROWS = 200;
const MAX_JSON_RECORDS = 100;

export type RecordsViewMode = 'table' | 'json';

function columnsOf(records: Record[]): string[] {
  const seen: string[] = [];
  for (const record of records.slice(0, 50)) {
    for (const key of Object.keys(record)) {
      if (!seen.includes(key)) seen.push(key);
      if (seen.length >= MAX_COLUMNS) return seen;
    }
  }
  return seen;
}

function formatCell(value: Json | undefined): { text: string; cls: string } {
  if (value === undefined) return { text: '', cls: 'cell--missing' };
  if (value === null) return { text: 'null', cls: 'cell--null' };
  if (typeof value === 'number') return { text: String(value), cls: 'cell--num' };
  if (typeof value === 'boolean') return { text: String(value), cls: 'cell--bool' };
  if (typeof value === 'string') return { text: value.length > 90 ? value.slice(0, 89) + '…' : value, cls: 'cell--str' };
  if (Array.isArray(value)) {
    const inner = value.map((v) => (typeof v === 'object' && v !== null ? '{…}' : String(v))).join(', ');
    return { text: '[' + (inner.length > 60 ? inner.slice(0, 59) + '…' : inner) + ']', cls: 'cell--arr' };
  }
  const json = JSON.stringify(value);
  return { text: json.length > 60 ? json.slice(0, 59) + '…' : json, cls: 'cell--obj' };
}

export function RecordsView(props: { records: Record[]; label: string; mode?: RecordsViewMode; onModeChange?(mode: RecordsViewMode): void }) {
  const [localMode, setLocalMode] = useState<RecordsViewMode>('table');
  const mode = props.mode ?? localMode;
  const setMode = props.onModeChange ?? setLocalMode;
  const { records } = props;
  const columns = useMemo(() => columnsOf(records), [records]);
  const json = useMemo(
    () => (mode === 'json' ? JSON.stringify(records.slice(0, MAX_JSON_RECORDS), null, 2) : ''),
    [records, mode],
  );

  return (
    <div className="records">
      <div className="records__bar">
        <span className="records__label">
          {props.label} <span className="records__count">{records.length}</span>
        </span>
        <div className="seg" role="tablist" aria-label="Record view">
          <button type="button" role="tab" aria-selected={mode === 'table'} className={'seg__btn' + (mode === 'table' ? ' is-active' : '')} onClick={() => setMode('table')}>
            Table
          </button>
          <button type="button" role="tab" aria-selected={mode === 'json'} className={'seg__btn' + (mode === 'json' ? ' is-active' : '')} onClick={() => setMode('json')}>
            JSON
          </button>
        </div>
      </div>
      {records.length === 0 ? (
        <p className="records__empty">No records on this stream.</p>
      ) : mode === 'table' ? (
        <div className="records__table-wrap" tabIndex={0} role="region" aria-label={props.label + ' table'}>
          <table className="records__table">
            <thead>
              <tr>
                <th scope="col" className="records__idx">#</th>
                {columns.map((c) => (
                  <th key={c} scope="col">
                    {c}
                  </th>
                ))}
              </tr>
            </thead>
            <tbody>
              {records.slice(0, MAX_ROWS).map((record, i) => (
                <tr key={i}>
                  <td className="records__idx">{i + 1}</td>
                  {columns.map((c) => {
                    const cell = formatCell(record[c]);
                    return (
                      <td key={c} className={cell.cls} title={cell.text}>
                        {cell.text}
                      </td>
                    );
                  })}
                </tr>
              ))}
            </tbody>
          </table>
          {records.length > MAX_ROWS ? <p className="records__more">Showing the first {MAX_ROWS} of {records.length} records.</p> : null}
        </div>
      ) : (
        <>
          <CodeBlock source={json} lang="json" title={records.length > MAX_JSON_RECORDS ? 'First ' + MAX_JSON_RECORDS + ' records' : 'records'} maxHeight={360} copyLabel="Copy JSON" />
        </>
      )}
    </div>
  );
}
