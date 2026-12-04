// Native <select> with one Lucide chevron. The browser arrow is removed with
// `appearance: none`, so every engine draws exactly one indicator.
import { ChevronDown } from 'lucide-react';
import type { SelectHTMLAttributes } from 'react';

type Props = SelectHTMLAttributes<HTMLSelectElement> & {
  /** Extra classes for the wrapper (width, grid placement). */
  wrapClassName?: string;
  compact?: boolean;
};

export function SelectField(props: Props) {
  const { wrapClassName, compact, className, children, ...rest } = props;
  const wrap = 'select-wrap' + (compact ? ' select-wrap--compact' : '') + (wrapClassName ? ' ' + wrapClassName : '');
  return (
    <div className={wrap}>
      <select {...rest} className={'field select-wrap__el' + (className ? ' ' + className : '')}>
        {children}
      </select>
      <ChevronDown size={14} className="select-wrap__chevron" aria-hidden="true" />
    </div>
  );
}
