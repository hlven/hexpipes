// Accessible Obsidian dropdown reading standard <option> children so callers keep
// familiar JSX while every browser renders a single Lucide chevron and dark menu.
import { Children, isValidElement, useEffect, useId, useMemo, useRef, useState } from 'react';
import type { ChangeEvent, FocusEvent, KeyboardEvent, ReactNode, SelectHTMLAttributes } from 'react';
import { Check, ChevronDown } from 'lucide-react';

type OptionItem = {
  value: string;
  label: string;
  disabled: boolean;
};

type Props = SelectHTMLAttributes<HTMLSelectElement> & {
  /** Extra classes for the wrapper (width, grid placement). */
  wrapClassName?: string;
  compact?: boolean;
};

function collectOptions(children: ReactNode): OptionItem[] {
  const items: OptionItem[] = [];
  Children.forEach(children, (child) => {
    if (!isValidElement<{ value?: string | number; disabled?: boolean; children?: ReactNode }>(child)) return;
    if (child.type === 'option') {
      const label =
        typeof child.props.children === 'string' || typeof child.props.children === 'number'
          ? String(child.props.children)
          : Children.toArray(child.props.children).map(String).join('');
      const value = child.props.value !== undefined ? String(child.props.value) : label;
      items.push({ value, label, disabled: Boolean(child.props.disabled) });
    } else if (child.props.children) {
      items.push(...collectOptions(child.props.children));
    }
  });
  return items;
}

export function SelectField(props: Props) {
  const {
    wrapClassName,
    compact,
    className,
    children,
    value,
    defaultValue,
    onChange,
    id,
    disabled,
    'aria-label': ariaLabel,
    'aria-labelledby': ariaLabelledBy,
    'aria-invalid': ariaInvalid,
    title,
    name,
  } = props;

  const options = useMemo(() => collectOptions(children), [children]);
  const isControlled = value !== undefined;
  const [internal, setInternal] = useState(() => (defaultValue !== undefined ? String(defaultValue) : options[0]?.value ?? ''));
  const current = isControlled ? String(value) : internal;

  const [open, setOpen] = useState(false);
  const [activeIndex, setActiveIndex] = useState(0);
  const wrapRef = useRef<HTMLDivElement>(null);
  const btnRef = useRef<HTMLButtonElement>(null);
  const listRef = useRef<HTMLUListElement>(null);
  const listId = useId();

  const selectedIndex = Math.max(
    0,
    options.findIndex((o) => o.value === current),
  );
  const selected = options[selectedIndex] ?? options[0];
  const activeOptionId = open && options[activeIndex] ? listId + '-opt-' + activeIndex : undefined;

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (wrapRef.current && !wrapRef.current.contains(e.target as Node)) setOpen(false);
    };
    document.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [open]);

  useEffect(() => {
    if (!open || !listRef.current) return;
    const el = listRef.current.children[activeIndex] as HTMLElement | undefined;
    if (el && typeof el.scrollIntoView === 'function') {
      el.scrollIntoView({ block: 'nearest' });
    }
  }, [open, activeIndex]);

  const choose = (nextValue: string) => {
    if (!isControlled) setInternal(nextValue);
    setOpen(false);
    if (nextValue !== current && onChange) {
      const synthetic = {
        target: { value: nextValue, name: name ?? '' },
        currentTarget: { value: nextValue, name: name ?? '' },
      } as unknown as ChangeEvent<HTMLSelectElement>;
      onChange(synthetic);
    }
    btnRef.current?.focus();
  };

  const openMenu = () => {
    if (disabled || options.length === 0) return;
    setActiveIndex(selectedIndex);
    setOpen(true);
  };

  const onWrapBlur = (e: FocusEvent<HTMLDivElement>) => {
    if (open && !wrapRef.current?.contains(e.relatedTarget as Node | null)) {
      setOpen(false);
    }
  };

  const onButtonKeyDown = (e: KeyboardEvent<HTMLButtonElement>) => {
    if (disabled || options.length === 0) return;
    if (e.key === 'Escape' && open) {
      e.preventDefault();
      e.stopPropagation();
      setOpen(false);
      return;
    }
    if (e.key === 'Tab' && open) {
      setOpen(false);
      return;
    }
    if (e.key === 'ArrowDown' || e.key === 'ArrowUp') {
      e.preventDefault();
      if (!open) {
        openMenu();
      } else {
        const delta = e.key === 'ArrowDown' ? 1 : -1;
        setActiveIndex((idx) => (idx + delta + options.length) % options.length);
      }
    } else if (e.key === 'Enter' || e.key === ' ') {
      e.preventDefault();
      if (!open) openMenu();
      else {
        const opt = options[activeIndex];
        if (opt && !opt.disabled) choose(opt.value);
      }
    } else if (e.key === 'Home' && open) {
      e.preventDefault();
      setActiveIndex(0);
    } else if (e.key === 'End' && open) {
      e.preventDefault();
      setActiveIndex(options.length - 1);
    }
  };

  const wrap =
    'select-wrap' +
    (compact ? ' select-wrap--compact' : '') +
    (open ? ' is-open' : '') +
    (wrapClassName ? ' ' + wrapClassName : '');

  return (
    <div ref={wrapRef} className={wrap} onBlur={onWrapBlur}>
      <button
        ref={btnRef}
        id={id}
        type="button"
        role="combobox"
        aria-haspopup="listbox"
        aria-expanded={open}
        aria-controls={open ? listId : undefined}
        aria-activedescendant={activeOptionId}
        aria-label={ariaLabel}
        aria-labelledby={ariaLabelledBy}
        aria-invalid={ariaInvalid}
        data-value={current}
        title={title ?? selected?.label}
        disabled={disabled}
        className={'field select-wrap__el select-wrap__btn' + (className ? ' ' + className : '')}
        onClick={() => (open ? setOpen(false) : openMenu())}
        onKeyDown={onButtonKeyDown}
      >
        <span className="select-wrap__text">{selected?.label ?? current}</span>
        <ChevronDown size={14} className="select-wrap__chevron" aria-hidden="true" />
      </button>
      {open ? (
        <ul ref={listRef} id={listId} role="listbox" aria-label={ariaLabel} className="select-menu">
          {options.map((opt, idx) => {
            const isSelected = opt.value === current;
            const isActive = idx === activeIndex;
            return (
              <li
                key={opt.value}
                id={listId + '-opt-' + idx}
                role="option"
                aria-selected={isSelected}
                aria-disabled={opt.disabled || undefined}
                className={'select-menu__item' + (isSelected ? ' is-selected' : '') + (isActive ? ' is-active' : '')}
                onMouseEnter={() => setActiveIndex(idx)}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  if (!opt.disabled) choose(opt.value);
                }}
              >
                <span className="select-menu__label">{opt.label}</span>
                {isSelected ? <Check size={12} className="select-menu__check" aria-hidden="true" /> : null}
              </li>
            );
          })}
        </ul>
      ) : null}
    </div>
  );
}
