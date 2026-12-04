// Accessible Obsidian dropdown reading standard <option> children so callers keep
// familiar JSX while every browser renders a single Lucide chevron and dark menu.
// The listbox portals to document.body with fixed viewport positioning so no ancestor
// overflow:hidden (such as the top instrument strip or scroll dock) can clip it.
import { Children, isValidElement, useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { createPortal } from 'react-dom';
import type { ChangeEvent, CSSProperties, FocusEvent, KeyboardEvent, ReactNode, SelectHTMLAttributes } from 'react';
import { Check, ChevronDown } from 'lucide-react';

type OptionItem = {
  value: string;
  label: string;
  disabled: boolean;
};

type MenuPos = {
  top?: number;
  bottom?: number;
  left: number;
  minWidth: number;
  maxHeight: number;
};

function computeMenuPos(el: HTMLElement | null): MenuPos {
  if (!el || typeof window === 'undefined') {
    return { top: 0, left: 0, minWidth: 112, maxHeight: 224 };
  }
  const rect = el.getBoundingClientRect();
  const gap = 4;
  const margin = 8;
  const preferredMax = 224;
  const minWidth = Math.max(rect.width, 112);
  const vw = window.innerWidth || 1024;
  const vh = window.innerHeight || 768;
  const left = Math.max(margin, Math.min(rect.left, vw - minWidth - margin));
  const spaceBelow = vh - rect.bottom - gap - margin;
  const spaceAbove = rect.top - gap - margin;
  if (spaceBelow >= 140 || spaceBelow >= spaceAbove) {
    return {
      top: rect.bottom + gap,
      left,
      minWidth,
      maxHeight: Math.max(80, Math.min(preferredMax, spaceBelow)),
    };
  }
  return {
    bottom: vh - rect.top + gap,
    left,
    minWidth,
    maxHeight: Math.max(80, Math.min(preferredMax, spaceAbove)),
  };
}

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
  const [menuPos, setMenuPos] = useState<MenuPos>(() => ({ top: 0, left: 0, minWidth: 112, maxHeight: 224 }));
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

  const isAssociatedLabel = useCallback(
    (target: Node | null): boolean => {
      if (!id || !(target instanceof Element)) return false;
      const label = target.closest('label[for]');
      return Boolean(label && label.getAttribute('for') === id);
    },
    [id],
  );

  const isInside = useCallback(
    (target: Node | null): boolean => {
      if (!target) return false;
      if (wrapRef.current?.contains(target) || listRef.current?.contains(target)) return true;
      return isAssociatedLabel(target);
    },
    [isAssociatedLabel],
  );

  const syncMenuPos = useCallback(() => {
    const el = btnRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const vh = window.innerHeight || 768;
    if (rect.width > 0 && rect.height > 0 && (rect.bottom < 0 || rect.top > vh)) {
      setOpen(false);
      return;
    }
    setMenuPos(computeMenuPos(el));
  }, []);

  useLayoutEffect(() => {
    if (!open) return;
    syncMenuPos();
  }, [open, syncMenuPos]);

  useEffect(() => {
    if (!open) return;
    const onPointerDown = (e: PointerEvent) => {
      if (!isInside(e.target as Node | null)) setOpen(false);
    };
    const onMouseDown = (e: MouseEvent) => {
      // Prevent clicking an associated <label htmlFor> from blurring the combobox
      // before its forwarded click toggles the menu closed.
      if (isAssociatedLabel(e.target as Node | null)) e.preventDefault();
    };
    const onScroll = (e: Event) => {
      if (listRef.current && e.target instanceof Node && listRef.current.contains(e.target)) return;
      syncMenuPos();
    };
    const onResize = () => syncMenuPos();
    document.addEventListener('pointerdown', onPointerDown, true);
    document.addEventListener('mousedown', onMouseDown, true);
    window.addEventListener('scroll', onScroll, true);
    window.addEventListener('resize', onResize);
    return () => {
      document.removeEventListener('pointerdown', onPointerDown, true);
      document.removeEventListener('mousedown', onMouseDown, true);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onResize);
    };
  }, [open, isAssociatedLabel, isInside, syncMenuPos]);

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
    setMenuPos(computeMenuPos(btnRef.current));
    setActiveIndex(selectedIndex);
    setOpen(true);
  };

  const onWrapBlur = (e: FocusEvent<HTMLDivElement>) => {
    if (open && !isInside(e.relatedTarget as Node | null)) {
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

  const menuStyle: CSSProperties = {
    top: menuPos.top,
    bottom: menuPos.bottom,
    left: menuPos.left,
    minWidth: menuPos.minWidth,
    maxHeight: menuPos.maxHeight,
  };

  const menuNode = open ? (
    <ul ref={listRef} id={listId} role="listbox" aria-label={ariaLabel} className="select-menu" style={menuStyle}>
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
            onClick={(e) => {
              e.stopPropagation();
              if (!opt.disabled) choose(opt.value);
            }}
          >
            <span className="select-menu__label">{opt.label}</span>
            {isSelected ? <Check size={12} className="select-menu__check" aria-hidden="true" /> : null}
          </li>
        );
      })}
    </ul>
  ) : null;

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
      {menuNode && typeof document !== 'undefined' ? createPortal(menuNode, document.body) : menuNode}
    </div>
  );
}
