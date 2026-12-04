// One input per param node: select for enums, number field, toggle, or text field.
import { useEffect, useState } from 'react';
import type { ParamNode, ParamValue } from '@hexpipes/engine';
import { SelectField } from './SelectField';

type Props = {
  node: ParamNode;
  value: ParamValue;
  onChange(value: ParamValue): void;
  compact?: boolean;
  id?: string;
  invalid?: boolean;
  describedBy?: string;
};

export function ParamControl(props: Props) {
  const { node, value, onChange, compact, id, invalid, describedBy } = props;
  const c = node.config;
  const cls = 'field' + (compact ? ' field--compact' : '') + (invalid ? ' is-invalid' : '');
  // Number fields keep their raw text, so a half-typed or non-numeric value
  // reaches the engine and its PARAM_TYPE_MISMATCH shows beside the input.
  const [text, setText] = useState(String(value));
  useEffect(() => {
    setText((prev) => (Number(prev) === value && prev.trim() !== '' ? prev : String(value)));
  }, [value]);

  if (Array.isArray(c.enum) && c.enum.length > 0) {
    const options = c.enum;
    const index = options.findIndex((o) => o === value);
    return (
      <SelectField
        id={id}
        compact={compact}
        className={cls.replace(/^field ?/, '')}
        value={index >= 0 ? String(index) : ''}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        aria-label={compact ? c.name : undefined}
        onChange={(e) => {
          const picked = options[Number(e.target.value)];
          if (picked !== undefined) onChange(picked);
        }}
      >
        {index < 0 ? <option value="">{String(value)} (not allowed)</option> : null}
        {options.map((o, i) => (
          <option key={i} value={String(i)}>
            {String(o)}
          </option>
        ))}
      </SelectField>
    );
  }
  if (c.type === 'boolean') {
    const on = value === true;
    return (
      <button
        id={id}
        type="button"
        role="switch"
        aria-checked={on}
        aria-label={compact ? c.name : undefined}
        aria-describedby={describedBy}
        className={'switch' + (on ? ' is-on' : '')}
        onClick={() => onChange(!on)}
      >
        <span className="switch__knob" aria-hidden="true" />
        <span className="switch__text">{on ? 'true' : 'false'}</span>
      </button>
    );
  }
  if (c.type === 'number') {
    return (
      <input
        id={id}
        className={cls + ' field--mono'}
        type="text"
        inputMode="decimal"
        value={text}
        aria-invalid={invalid || undefined}
        aria-describedby={describedBy}
        aria-label={compact ? c.name : undefined}
        onChange={(e) => {
          const raw = e.target.value;
          setText(raw);
          const n = Number(raw);
          onChange(raw.trim() !== '' && Number.isFinite(n) ? n : raw);
        }}
      />
    );
  }
  return (
    <input
      id={id}
      className={cls}
      type="text"
      value={String(value)}
      aria-invalid={invalid || undefined}
      aria-describedby={describedBy}
      aria-label={compact ? c.name : undefined}
      onChange={(e) => onChange(e.target.value)}
    />
  );
}
